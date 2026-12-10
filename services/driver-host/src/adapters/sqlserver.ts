import type { CatalogDatabase, QueryPage } from "@gideondb/contracts";
import { Connection, Request, TYPES, type ConnectionConfiguration } from "tedious";
import { stripSecret } from "../safety/redact.js";
import { assertReadOnly, leadingKeyword, singleStatement } from "../safety/sql.js";
import { parseSqlServerConfig, type SqlServerConfig } from "./parse.js";
import {
  cellAt,
  formatCell,
  groupCatalog,
  pageOf,
  versionOf,
  type ActiveQuery,
  type QueryResult,
} from "./rows.js";
import { WindowsAuth } from "./sspi.js";
import { DriverError, type SessionAdapter, type TestResult } from "./types.js";
import { withWindowsAuth } from "./windows-auth.js";

export const VERSION_SQL = "SELECT CAST(SERVERPROPERTY('ProductVersion') AS nvarchar(128)) AS version";
export const CATALOG_SQL = `
SELECT TOP (4001) s.name AS schema_name, t.name AS table_name
FROM sys.tables AS t
INNER JOIN sys.schemas AS s ON s.schema_id = t.schema_id
WHERE t.is_ms_shipped = 0
ORDER BY s.name, t.name
`;
export const DATABASES_SQL = `
SELECT d.name AS database_name, DB_NAME() AS current_database
FROM sys.databases AS d
WHERE d.state = 0 AND HAS_DBACCESS(d.name) = 1
ORDER BY d.name
`;

const SYSTEM_DATABASES = new Set(["master", "model", "msdb", "tempdb"]);

export function bracketIdent(value: string): string {
  if (value.length === 0 || value.length > 128 || /[\u0000\r\n]/.test(value)) {
    throw new DriverError("INVALID_CONFIG", "Nome de banco inválido.");
  }
  return `[${value.replaceAll("]", "]]")}]`;
}

export function databaseCatalogSql(database: string): string {
  const name = bracketIdent(database);
  return `
SELECT TOP (4001) s.name AS schema_name, t.name AS table_name
FROM ${name}.sys.tables AS t
INNER JOIN ${name}.sys.schemas AS s ON s.schema_id = t.schema_id
WHERE t.is_ms_shipped = 0
ORDER BY s.name, t.name
`;
}

export function tableColumnsSql(database: string): string {
  const name = bracketIdent(database);
  return `
SELECT c.name AS column_name
FROM ${name}.sys.columns AS c
INNER JOIN ${name}.sys.tables AS t ON t.object_id = c.object_id
INNER JOIN ${name}.sys.schemas AS s ON s.schema_id = t.schema_id
WHERE s.name = @schema AND t.name = @table
ORDER BY c.column_id
`;
}

const ROW_SQL = new Set(["select", "with"]);

export interface SqlClient {
  connect(): Promise<void>;
  execute(request: Request): void;
  executeMetadata(request: Request): void;
  cancel(): Promise<void>;
  end(): Promise<void>;
}

export type SqlFactory = (config: SqlServerConfig) => SqlClient;

interface Session {
  client: SqlClient;
  password: string;
  readOnly: boolean;
  catalogBusy: boolean;
  active: SqlServerQuery | null;
}

interface PageRead {
  offset: number;
  started: number;
  rows: ActiveQuery["rows"];
  resolve: (page: QueryPage) => void;
  reject: (error: DriverError) => void;
}

interface SqlServerQuery extends ActiveQuery {
  request: Request | null;
  read: PageRead | null;
  failure: DriverError | null;
}

interface SqlColumn {
  metadata: { colName: string };
  value: unknown;
}

function systemSchema(name: string): boolean {
  const lower = name.toLowerCase();
  return lower === "sys" || lower === "information_schema" || lower === "guest" || lower.startsWith("db_");
}

function translate(error: unknown, password: string, fallback: string, cancelled: boolean): DriverError {
  if (error instanceof DriverError) {
    return error;
  }
  const code = typeof error === "object" && error && "code" in error ? String(error.code) : "";
  const number = typeof error === "object" && error && "number" in error ? Number(error.number) : 0;
  const raw = error instanceof Error ? error.message : fallback;
  const message = stripSecret(raw, password);
  if (cancelled || code === "ECANCEL" || /canceled|cancelled/i.test(message)) {
    return new DriverError("CANCELLED", "Consulta cancelada.");
  }
  if (code === "ELOGIN" || number === 18456) {
    if (/cannot open database|não é possível abrir o banco/i.test(message)) {
      return new DriverError(
        "AUTH",
        "A conta entrou, mas não pode abrir esse banco. Deixe Database em branco para usar o banco padrão da conta.",
      );
    }
    return new DriverError("AUTH", "Usuário ou senha recusados pelo SQL Server.");
  }
  if (/socket hang up|econnreset|connection lost|connection closed|connection terminated/i.test(message)) {
    return new DriverError("UNREACHABLE", "A conexão caiu. Conecte novamente.");
  }
  if (code === "ESOCKET" || code === "ECONNREFUSED" || code === "ENOTFOUND") {
    return new DriverError("UNREACHABLE", code === "ENOTFOUND" ? "Host não encontrado." : "Não foi possível abrir a porta. Verifique host e porta.");
  }
  if (code === "ETIMEOUT" || /timeout/i.test(message)) {
    return new DriverError("TIMEOUT", "A conexão excedeu o tempo limite.");
  }
  return new DriverError("DRIVER", `${fallback} ${message}`.trim().slice(0, 400));
}

export function windowsAccount(username: string): { domain: string; userName: string } {
  const value = username.trim();
  const slash = value.includes("\\") ? value.indexOf("\\") : value.indexOf("/");
  if (slash >= 0) {
    return { domain: value.slice(0, slash).trim(), userName: value.slice(slash + 1).trim() };
  }
  const at = value.lastIndexOf("@");
  return { domain: value.slice(at + 1).trim(), userName: value.slice(0, at).trim() };
}

function tediousConfig(config: SqlServerConfig): ConnectionConfiguration {
  const authentication = config.authMode === "windows"
    ? { type: "ntlm" as const, options: { ...windowsAccount(config.username), password: config.password } }
    : { type: "default" as const, options: { userName: config.username, password: config.password } };
  return {
    server: config.host,
    authentication,
    options: {
      port: config.port,
      database: config.database,
      encrypt: config.encrypt,
      trustServerCertificate: config.trustServerCertificate,
      connectTimeout: config.connectTimeoutMs,
      requestTimeout: 0,
      rowCollectionOnDone: false,
      rowCollectionOnRequestCompletion: false,
      useColumnNames: false,
      appName: "GideonDB",
      readOnlyIntent: config.readOnly,
    },
  };
}

function runRequest(client: SqlClient, sql: string, names?: { schema: string; table: string }): Promise<QueryResult> {
  return new Promise((resolve, reject) => {
    const rows: QueryResult["rows"] = [];
    const request = new Request(sql, (error) => {
      if (error) {
        reject(error);
      } else {
        resolve({ rows });
      }
    });
    request.on("row", (columns: SqlColumn[]) => {
      rows.push(Object.fromEntries(columns.map(({ metadata, value }) => [metadata.colName, value])));
    });
    if (names) {
      request.addParameter("schema", TYPES.NVarChar, names.schema, { length: 128 });
      request.addParameter("table", TYPES.NVarChar, names.table, { length: 128 });
      client.executeMetadata(request);
    } else {
      client.execute(request);
    }
  });
}

function defaultFactory(config: SqlServerConfig): SqlClient {
  const connection = new Connection(tediousConfig(config));
  let opened = false;
  connection.once("end", () => { opened = false; });
  // Tedious também entrega erros do socket no callback do request ativo.
  connection.on("error", () => {});
  return {
    connect: () => new Promise((resolve, reject) => {
      connection.connect((error) => {
        if (error) {
          reject(error);
          return;
        }
        opened = true;
        resolve();
      });
    }),
    // O lote direto mantém o USE na sessão; sp_executesql tem escopo próprio.
    execute: (request) => connection.execSqlBatch(request),
    executeMetadata: (request) => connection.execSql(request),
    cancel: async () => {
      connection.cancel();
    },
    end: () => new Promise((resolve) => {
      if (!opened) {
        resolve();
        return;
      }
      connection.once("end", () => resolve());
      connection.close();
    }),
  };
}

async function closeQuietly(client: SqlClient): Promise<void> {
  try {
    await client.end();
  } catch {
    // A sessão já pode ter caído.
  }
}

async function connectClient(client: SqlClient, config: SqlServerConfig): Promise<void> {
  if (config.authMode !== "windows" || process.platform !== "win32") {
    await client.connect();
    return;
  }
  const account = windowsAccount(config.username);
  const auth = new WindowsAuth(account.domain, account.userName, config.password, config.host);
  await withWindowsAuth(auth, () => client.connect());
}

async function openSession(client: SqlClient, config: SqlServerConfig): Promise<TestResult> {
  const started = Date.now();
  await connectClient(client, config);
  const result = await runRequest(client, VERSION_SQL);
  const serverVersion = versionOf(result.rows[0]);
  if (!serverVersion) {
    throw new DriverError("DRIVER", "O SQL Server não informou a versão.");
  }
  return { serverVersion, latencyMs: Date.now() - started };
}

function assertIdle(session: Session, message: string): void {
  if (session.catalogBusy || (session.active && !session.active.closed)) {
    throw new DriverError("INVALID_CONFIG", message);
  }
}

function cancelled(): DriverError {
  return new DriverError("CANCELLED", "Consulta cancelada.");
}

function finishPage(active: SqlServerQuery): void {
  const read = active.read;
  if (!read) {
    return;
  }
  active.read = null;
  active.rows.push(...read.rows);
  read.resolve(pageOf(active, read.offset, Date.now() - read.started));
}

function failQuery(active: SqlServerQuery, error: DriverError): void {
  active.closed = true;
  active.request = null;
  active.failure = error;
  const read = active.read;
  active.read = null;
  read?.reject(error);
}

async function closeSession(session: Session): Promise<void> {
  if (session.active && !session.active.closed) {
    failQuery(session.active, cancelled());
  }
  await closeQuietly(session.client);
}

function readPage(
  active: SqlServerQuery,
  offset: number,
  started: number,
  advance: () => void,
): Promise<QueryPage> {
  return new Promise((resolve, reject) => {
    active.read = { offset, started, rows: [], resolve, reject };
    advance();
  });
}

function setColumns(active: SqlServerQuery, columns: Array<{ colName: string }>): void {
  if (active.columns.length === 0) {
    active.columns = columns.map(({ colName }) => ({ name: colName, dataType: "text" }));
  }
}

function streamQuery(session: Session, active: SqlServerQuery, sql: string, keyword: string): Request {
  const request = new Request(sql, (error, rowCount) => {
    if (active.closed) {
      return;
    }
    if (active.failure || active.cancelRequested || error) {
      failQuery(active, active.failure ?? (active.cancelRequested
        ? cancelled()
        : translate(error, session.password, "Falha ao executar.", false)));
      return;
    }
    active.closed = true;
    active.request = null;
    active.done = true;
    if (!ROW_SQL.has(keyword) && typeof rowCount === "number"
      && active.rows.length === 0 && !active.read?.rows.length) {
      active.command = `${active.command} ${rowCount}`;
    }
    finishPage(active);
  });
  request.on("columnMetadata", (columns) => {
    if (!active.closed && !active.cancelRequested && Array.isArray(columns) && columns.length > 0) {
      setColumns(active, columns);
    }
  });
  request.on("row", (columns: SqlColumn[]) => {
    const read = active.read;
    if (!read || active.closed || active.cancelRequested || active.failure) {
      return;
    }
    try {
      if (active.columns.length === 0) {
        setColumns(active, columns.map(({ metadata }) => metadata));
      }
      read.rows.push(active.columns.map(({ name }, index) => {
        const column = columns[index];
        // Preserva colunas homônimas por posição e projeta outros conjuntos no mesmo esquema.
        return formatCell((column?.metadata.colName === name
          ? column : columns.find(({ metadata }) => metadata.colName === name))?.value);
      }));
      if (read.rows.length === active.pageSize) {
        // A conclusão do request pode ficar atrás da pausa, inclusive no múltiplo exato.
        request.pause();
        finishPage(active);
      }
    } catch (error) {
      active.failure = translate(error, session.password, "Falha ao executar.", false);
      request.cancel();
    }
  });
  return request;
}

export function createSqlServerAdapter(factory: SqlFactory = defaultFactory): SessionAdapter {
  const sessions = new Map<string, Session>();

  function requireSession(connectionId: string): Session {
    const session = sessions.get(connectionId);
    if (!session) {
      throw new DriverError("INVALID_CONFIG", "Abra a sessão antes de executar.");
    }
    return session;
  }

  return {
    engine: "sqlserver",
    async testConnection(config) {
      const parsed = parseSqlServerConfig(config);
      const client = factory(parsed);
      try {
        return await openSession(client, parsed);
      } catch (error) {
        throw translate(error, parsed.password, "Falha ao conectar no SQL Server.", false);
      } finally {
        await closeQuietly(client);
      }
    },
    async connect(connectionId, config) {
      const parsed = parseSqlServerConfig(config);
      const previous = sessions.get(connectionId);
      if (previous) {
        sessions.delete(connectionId);
        await closeSession(previous);
      }
      const client = factory(parsed);
      try {
        const result = await openSession(client, parsed);
        sessions.set(connectionId, {
          client,
          password: parsed.password,
          readOnly: parsed.readOnly,
          catalogBusy: false,
          active: null,
        });
        return result;
      } catch (error) {
        await closeQuietly(client);
        throw translate(error, parsed.password, "Falha ao conectar no SQL Server.", false);
      }
    },
    async disconnect(connectionId) {
      const session = sessions.get(connectionId);
      if (!session) {
        return;
      }
      sessions.delete(connectionId);
      await closeSession(session);
    },
    listSessions() {
      return [...sessions.keys()];
    },
    async executeQuery(connectionId, queryId, sql, pageSize, database) {
      const session = requireSession(connectionId);
      assertIdle(session, "Espere a consulta atual terminar antes de executar outra.");
      const statement = singleStatement(sql);
      const keyword = leadingKeyword(statement);
      assertReadOnly(keyword, session.readOnly);
      const active: SqlServerQuery = {
        id: queryId,
        command: keyword.toUpperCase() || "EXEC",
        columns: [],
        rows: [],
        pageSize,
        done: false,
        truncated: false,
        closed: false,
        cancelRequested: false,
        request: null,
        read: null,
        failure: null,
      };
      session.active = active;
      const started = Date.now();
      try {
        if (database) {
          await runRequest(session.client, `USE ${bracketIdent(database)}`);
        }
        if (active.cancelRequested || active.closed) {
          throw cancelled();
        }
        const request = streamQuery(session, active, statement, keyword);
        active.request = request;
        return await readPage(active, 0, started, () => session.client.execute(request));
      } catch (error) {
        const failure = active.failure ?? (active.cancelRequested
          ? cancelled()
          : translate(error, session.password, "Falha ao executar.", false));
        if (!active.closed) {
          failQuery(active, failure);
        }
        throw failure;
      }
    },
    async fetchPage(connectionId, queryId, offset) {
      const session = requireSession(connectionId);
      const active = session.active;
      if (!active || active.id !== queryId) {
        throw new DriverError("INVALID_CONFIG", "A consulta não está mais aberta.");
      }
      if (active.cancelRequested) {
        throw cancelled();
      }
      if (active.failure) {
        throw active.failure;
      }
      if (offset < 0 || offset > active.rows.length || offset % active.pageSize !== 0) {
        throw new DriverError("INVALID_CONFIG", "Página inválida.");
      }
      const started = Date.now();
      if (offset < active.rows.length || active.done) {
        return pageOf(active, offset, Date.now() - started);
      }
      const request = active.request;
      if (!request || active.read) {
        throw new DriverError("INVALID_CONFIG", "Espere a página atual terminar.");
      }
      return readPage(active, offset, started, () => request.resume());
    },
    async cancelQuery(connectionId, queryId) {
      const session = sessions.get(connectionId);
      const active = session?.active;
      if (!session || !active || active.id !== queryId || active.closed || active.cancelRequested) {
        return;
      }
      active.cancelRequested = true;
      // O callback do Tedious confirma que a conexão pode receber outro request.
      if (active.request) {
        active.request.cancel();
      } else {
        await session.client.cancel();
      }
    },
    async listCatalog(connectionId) {
      const session = requireSession(connectionId);
      assertIdle(session, "Espere a consulta atual terminar para carregar os schemas.");
      session.catalogBusy = true;
      try {
        let listed: QueryResult;
        try {
          listed = await runRequest(session.client, DATABASES_SQL);
        } catch {
          const result = await runRequest(session.client, CATALOG_SQL);
          return groupCatalog(result.rows, systemSchema);
        }
        const currentRaw = listed.rows[0] ? cellAt(listed.rows[0], "current_database") : null;
        const currentDatabase = typeof currentRaw === "string" ? currentRaw : "";
        const databases: CatalogDatabase[] = [];
        for (const row of listed.rows) {
          const name = cellAt(row, "database_name");
          if (typeof name !== "string" || name === "") {
            continue;
          }
          databases.push({
            name,
            system: SYSTEM_DATABASES.has(name.toLowerCase()),
            schemas: [],
            loaded: false,
            truncated: false,
          });
        }
        let schemas: ReturnType<typeof groupCatalog>["schemas"] = [];
        let truncated = false;
        if (currentDatabase !== "") {
          try {
            const tables = await runRequest(session.client, databaseCatalogSql(currentDatabase));
            const grouped = groupCatalog(tables.rows, systemSchema);
            schemas = grouped.schemas;
            truncated = grouped.truncated;
            const current = databases.find((item) => item.name === currentDatabase);
            if (current) {
              current.schemas = schemas;
              current.loaded = true;
              current.truncated = truncated;
            }
          } catch {
            // A lista de bancos continua visível. As tabelas carregam ao expandir.
          }
        }
        return { schemas, truncated, databases, currentDatabase: currentDatabase || null };
      } catch (error) {
        throw translate(error, session.password, "Falha ao ler os schemas.", false);
      } finally {
        session.catalogBusy = false;
      }
    },
    async listDatabaseCatalog(connectionId, database) {
      const session = requireSession(connectionId);
      assertIdle(session, "Espere a consulta atual terminar para carregar os schemas.");
      session.catalogBusy = true;
      try {
        const result = await runRequest(session.client, databaseCatalogSql(database));
        return { ...groupCatalog(result.rows, systemSchema), currentDatabase: database };
      } catch (error) {
        throw translate(error, session.password, "Falha ao ler os schemas.", false);
      } finally {
        session.catalogBusy = false;
      }
    },
    async listTableColumns(connectionId, schema, table, database) {
      if (database === undefined) {
        throw new DriverError("INVALID_CONFIG", "Informe o banco para carregar as colunas.");
      }
      const session = requireSession(connectionId);
      assertIdle(session, "Espere a consulta atual terminar para carregar as colunas.");
      session.catalogBusy = true;
      try {
        const { rows } = await runRequest(session.client, tableColumnsSql(database), { schema, table });
        return rows.flatMap((row) => {
          const name = cellAt(row, "column_name");
          return typeof name === "string" ? [name] : [];
        });
      } catch (error) {
        throw translate(error, session.password, "Falha ao ler as colunas.", false);
      } finally {
        session.catalogBusy = false;
      }
    },
  };
}
