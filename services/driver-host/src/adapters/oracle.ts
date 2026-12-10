import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { stripSecret } from "../safety/redact.js";
import { assertReadOnly, leadingKeyword, singleStatement } from "../safety/sql.js";
import { parseOracleConfig, type OracleConfig } from "./parse.js";
import {
  columnsFrom,
  groupCatalog,
  matrix,
  pageOf,
  takeRows,
  versionOf,
  type ActiveQuery,
  type QueryResult,
} from "./rows.js";
import { DriverError, type SessionAdapter, type TestResult } from "./types.js";

export const VERSION_SQL = "SELECT banner AS version FROM v$version WHERE ROWNUM = 1";
export const TABLE_COLUMNS_SQL = `
SELECT column_name AS "column_name" FROM all_tab_columns
WHERE owner = :1 AND table_name = :2
ORDER BY column_id
`;

const SYSTEM_OWNERS = [
  "SYS", "SYSTEM", "OUTLN", "DBSNMP", "APPQOSSYS", "AUDSYS", "CTXSYS", "DVSYS",
  "GSMADMIN_INTERNAL", "LBACSYS", "MDSYS", "OJVMSYS", "OLAPSYS", "ORDDATA",
  "ORDSYS", "WMSYS", "XDB",
];

export const CATALOG_SQL = `
SELECT owner AS schema_name, table_name
FROM all_tables
WHERE owner NOT IN (${SYSTEM_OWNERS.map((owner) => `'${owner}'`).join(", ")})
  AND owner NOT LIKE 'APEX\\_%' ESCAPE '\\'
ORDER BY owner, table_name
FETCH FIRST 4001 ROWS ONLY
`;

export const SYSTEM_CATALOG_SQL = `
SELECT owner AS schema_name, table_name
FROM all_tables
WHERE owner IN ('SYS', 'SYSTEM')
ORDER BY owner, table_name
FETCH FIRST 400 ROWS ONLY
`;

const ROW_SQL = new Set(["select", "with"]);

interface RowReader {
  getRows(count: number): Promise<QueryResult>;
  close(): Promise<void>;
}

export interface OracleClient {
  connect(): Promise<void>;
  query(sql: string, values?: string[]): Promise<QueryResult>;
  openRows(sql: string): Promise<RowReader>;
  cancel(): Promise<void>;
  end(): Promise<void>;
}

export type OracleFactory = (config: OracleConfig) => OracleClient;

interface Session {
  client: OracleClient;
  password: string;
  readOnly: boolean;
  busy: boolean;
  active: ActiveQuery | null;
  reader: RowReader | null;
}

interface OracleResult {
  rows?: Array<Record<string, unknown>>;
  metaData?: Array<{ name: string }>;
  rowsAffected?: number;
  resultSet?: {
    metaData?: Array<{ name: string }>;
    getRows(count: number): Promise<Array<Record<string, unknown>>>;
    close(): Promise<void>;
  };
}

interface OracleConnection {
  callTimeout: number;
  execute(sql: string, binds: unknown[], options: Record<string, unknown>): Promise<OracleResult>;
  break(): Promise<void>;
  close(): Promise<void>;
}

interface OracleModule {
  OUT_FORMAT_OBJECT: number;
  initOracleClient(options?: { libDir?: string }): void;
  getConnection(config: Record<string, unknown>): Promise<OracleConnection>;
}

let thickReady = false;

/** Pasta do Instant Client, se a oci.dll estiver no ambiente. */
export function oracleClientDir(): string | null {
  const candidates = [
    process.env.GIDEON_ORACLE_CLIENT,
    process.env.ORACLE_HOME,
    process.env.ORACLE_HOME ? join(process.env.ORACLE_HOME, "bin") : undefined,
    join(homedir(), ".gideondb", "instantclient"),
  ];
  for (const entry of (process.env.PATH ?? "").split(delimiter)) {
    candidates.push(entry);
  }
  for (const candidate of candidates) {
    const dir = candidate?.trim();
    if (dir && existsSync(join(dir, "oci.dll"))) return dir;
  }
  return null;
}

function enableThick(oracledb: OracleModule): void {
  if (thickReady) return;
  const libDir = oracleClientDir();
  if (!libDir) return;
  try {
    oracledb.initOracleClient({ libDir });
    thickReady = true;
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (/already been initialized/i.test(message)) {
      thickReady = true;
      return;
    }
    throw error;
  }
}

export function oracleConnectString(config: Pick<OracleConfig, "host" | "port" | "connectionMode" | "serviceName" | "sid">): string {
  const address = `(ADDRESS=(PROTOCOL=TCP)(HOST=${config.host})(PORT=${config.port}))`;
  const data = config.connectionMode === "sid"
    ? `(CONNECT_DATA=(SID=${config.sid}))`
    : `(CONNECT_DATA=(SERVICE_NAME=${config.serviceName}))`;
  return `(DESCRIPTION=${address}${data})`;
}

function systemSchema(name: string): boolean {
  const upper = name.toUpperCase();
  return SYSTEM_OWNERS.includes(upper) || upper.startsWith("APEX_");
}

function oracleCode(error: unknown): string {
  if (typeof error === "object" && error && "code" in error && typeof error.code === "string") {
    return error.code;
  }
  const message = error instanceof Error ? error.message : "";
  return /ORA-\d+|NJS-\d+/.exec(message)?.[0] ?? "";
}

function translate(error: unknown, password: string, fallback: string, cancelled: boolean): DriverError {
  if (error instanceof DriverError) {
    return error;
  }
  const code = oracleCode(error);
  const raw = error instanceof Error ? error.message : fallback;
  const message = stripSecret(raw, password);
  if (cancelled || code === "ORA-01013" || /user requested cancel/i.test(message)) {
    return new DriverError("CANCELLED", "Consulta cancelada.");
  }
  if (code === "ORA-01017" || code === "ORA-28000") {
    return new DriverError("AUTH", "Usuário ou senha recusados pelo Oracle.");
  }
  if (code === "ORA-12541" || code === "ORA-12170" || code === "NJS-510" || code === "NJS-511") {
    return new DriverError(code.startsWith("NJS-51") ? "TIMEOUT" : "UNREACHABLE", code.startsWith("NJS-51")
      ? "A conexão excedeu o tempo limite."
      : "Não foi possível abrir a porta. Verifique host e porta.");
  }
  if (code === "ORA-12514" || code === "ORA-12505" || code === "NJS-503") {
    return new DriverError("INVALID_CONFIG", "Service name ou SID não encontrado.");
  }
  if (code === "ORA-01435") {
    return new DriverError("INVALID_CONFIG", "O schema informado não existe neste Oracle. O usuário de login foi aceito.");
  }
  if (code === "ENOTFOUND") {
    return new DriverError("UNREACHABLE", "Host não encontrado.");
  }
  if (["ORA-03113", "ORA-03114", "ORA-03135", "ORA-02396", "NJS-500", "NJS-501", "NJS-521"].includes(code)) {
    return new DriverError("UNREACHABLE", "A conexão caiu. Conecte novamente.");
  }
  if (code === "NJS-533" || code === "ORA-12660" || /native network encryption/i.test(message)) {
    return new DriverError(
      "DRIVER",
      "Este Oracle exige criptografia nativa (ORA-12660). Instale o Oracle Instant Client de 64 bits, aponte a pasta da oci.dll em GIDEON_ORACLE_CLIENT e abra o GideonDB de novo.",
    );
  }
  return new DriverError("DRIVER", `${fallback} ${message}`.trim().slice(0, 400));
}

function fieldsOf(meta: Array<{ name: string }> | undefined): QueryResult["fields"] {
  return (meta ?? []).map((column) => ({ name: column.name, dataType: "text" }));
}

async function loadOracle(): Promise<OracleModule> {
  const loaded = await import("oracledb");
  return (loaded.default ?? loaded) as unknown as OracleModule;
}

function defaultFactory(config: OracleConfig): OracleClient {
  let connection: OracleConnection | null = null;
  let format = 0;
  return {
    async connect() {
      const oracledb = await loadOracle();
      enableThick(oracledb);
      format = oracledb.OUT_FORMAT_OBJECT;
      connection = await oracledb.getConnection({
        user: config.username,
        password: config.password,
        connectString: oracleConnectString(config),
        connectTimeout: Math.max(1, Math.ceil(config.connectTimeoutMs / 1000)),
      });
      connection.callTimeout = 0;
    },
    async query(sql, values = []) {
      if (!connection) {
        throw new DriverError("DRIVER", "A sessão Oracle não está aberta.");
      }
      const result = await connection.execute(sql, values, { outFormat: format, autoCommit: true, maxRows: 0 });
      return {
        rows: result.rows ?? [],
        fields: fieldsOf(result.metaData),
        rowCount: result.rowsAffected ?? result.rows?.length ?? 0,
      };
    },
    async openRows(sql) {
      if (!connection) {
        throw new DriverError("DRIVER", "A sessão Oracle não está aberta.");
      }
      const result = await connection.execute(sql, [], { resultSet: true, outFormat: format });
      const resultSet = result.resultSet;
      if (!resultSet) {
        throw new DriverError("DRIVER", "O Oracle não abriu o resultado.");
      }
      const fields = fieldsOf(resultSet.metaData ?? result.metaData);
      return {
        async getRows(count) {
          return { rows: await resultSet.getRows(count), fields };
        },
        close: () => resultSet.close(),
      };
    },
    async cancel() {
      await connection?.break();
    },
    async end() {
      await connection?.close();
      connection = null;
    },
  };
}

async function closeQuietly(client: OracleClient): Promise<void> {
  try {
    await client.end();
  } catch {
    // A sessão já pode ter caído.
  }
}

async function closeReader(session: Session): Promise<void> {
  const reader = session.reader;
  session.reader = null;
  if (!reader) {
    return;
  }
  try {
    await reader.close();
  } catch {
    // O resultado pode ter sido cancelado.
  }
}

async function openSession(client: OracleClient, config: OracleConfig): Promise<TestResult> {
  const started = Date.now();
  await client.connect();
  if (config.schema) {
    if (!/^[A-Za-z][A-Za-z0-9_$#]*$/.test(config.schema)) {
      throw new DriverError("INVALID_CONFIG", "O schema do Oracle só pode ter letras, números e _.");
    }
    await client.query(`ALTER SESSION SET CURRENT_SCHEMA = "${config.schema}"`);
  }
  const result = await client.query(VERSION_SQL);
  const serverVersion = versionOf(result.rows[0]);
  if (!serverVersion) {
    throw new DriverError("DRIVER", "O Oracle não informou a versão.");
  }
  return { serverVersion, latencyMs: Date.now() - started };
}

export function createOracleAdapter(factory: OracleFactory = defaultFactory): SessionAdapter {
  const sessions = new Map<string, Session>();

  function requireSession(connectionId: string): Session {
    const session = sessions.get(connectionId);
    if (!session) {
      throw new DriverError("INVALID_CONFIG", "Abra a sessão antes de executar.");
    }
    return session;
  }

  return {
    engine: "oracle",
    async testConnection(config) {
      const parsed = parseOracleConfig(config);
      const client = factory(parsed);
      try {
        return await openSession(client, parsed);
      } catch (error) {
        throw translate(error, parsed.password, "Falha ao conectar no Oracle.", false);
      } finally {
        await closeQuietly(client);
      }
    },
    async connect(connectionId, config) {
      const parsed = parseOracleConfig(config);
      const previous = sessions.get(connectionId);
      if (previous) {
        sessions.delete(connectionId);
        await closeQuietly(previous.client);
      }
      const client = factory(parsed);
      try {
        const result = await openSession(client, parsed);
        sessions.set(connectionId, {
          client,
          password: parsed.password,
          readOnly: parsed.readOnly,
          busy: false,
          active: null,
          reader: null,
        });
        return result;
      } catch (error) {
        await closeQuietly(client);
        throw translate(error, parsed.password, "Falha ao conectar no Oracle.", false);
      }
    },
    async disconnect(connectionId) {
      const session = sessions.get(connectionId);
      if (!session) {
        return;
      }
      sessions.delete(connectionId);
      await closeReader(session);
      await closeQuietly(session.client);
    },
    listSessions() {
      return [...sessions.keys()];
    },
    async executeQuery(connectionId, queryId, sql, pageSize) {
      const session = requireSession(connectionId);
      const statement = singleStatement(sql);
      const keyword = leadingKeyword(statement);
      assertReadOnly(keyword, session.readOnly);
      await closeReader(session);
      const active: ActiveQuery = {
        id: queryId,
        command: keyword.toUpperCase() || "EXEC",
        columns: [],
        rows: [],
        pageSize,
        done: false,
        truncated: false,
        closed: false,
        cancelRequested: false,
      };
      session.active = active;
      const started = Date.now();
      session.busy = true;
      try {
        if (active.cancelRequested) {
          throw new DriverError("CANCELLED", "Consulta cancelada.");
        }
        if (ROW_SQL.has(keyword)) {
          const reader = await session.client.openRows(statement);
          session.reader = reader;
          await takeRows(active, (count) => reader.getRows(count));
          if (active.done) {
            await closeReader(session);
          }
          return pageOf(active, 0, Date.now() - started);
        }
        const result = await session.client.query(statement);
        const columns = columnsFrom(result);
        const all = matrix(result, columns);
        active.columns = columns;
        active.rows = all;
        active.truncated = false;
        active.done = true;
        return pageOf(active, 0, Date.now() - started);
      } catch (error) {
        await closeReader(session);
        session.active = null;
        throw translate(error, session.password, "Falha ao executar.", active.cancelRequested);
      } finally {
        session.busy = false;
      }
    },
    async fetchPage(connectionId, queryId, offset) {
      const session = requireSession(connectionId);
      const active = session.active;
      if (!active || active.id !== queryId) {
        throw new DriverError("INVALID_CONFIG", "A consulta não está mais aberta.");
      }
      if (offset < 0 || offset > active.rows.length || offset % active.pageSize !== 0) {
        throw new DriverError("INVALID_CONFIG", "Página inválida.");
      }
      const started = Date.now();
      session.busy = true;
      try {
        if (offset === active.rows.length && !active.done && session.reader) {
          const reader = session.reader;
          await takeRows(active, (count) => reader.getRows(count));
          if (active.done) {
            await closeReader(session);
          }
        }
        return pageOf(active, offset, Date.now() - started);
      } catch (error) {
        await closeReader(session);
        session.active = null;
        throw translate(error, session.password, "Falha ao executar.", active.cancelRequested);
      } finally {
        session.busy = false;
      }
    },
    async cancelQuery(connectionId, queryId) {
      const session = sessions.get(connectionId);
      const active = session?.active;
      if (!session || !active || active.id !== queryId || active.done) {
        return;
      }
      active.cancelRequested = true;
      await session.client.cancel();
      if (!session.busy) {
        await closeReader(session);
        session.active = null;
      }
    },
    async listCatalog(connectionId) {
      const session = requireSession(connectionId);
      if (session.busy) {
        throw new DriverError("INVALID_CONFIG", "Espere a consulta atual terminar para carregar os schemas.");
      }
      session.busy = true;
      try {
        const user = await session.client.query(CATALOG_SQL);
        let systemRows: Array<Record<string, unknown>> = [];
        try {
          systemRows = (await session.client.query(SYSTEM_CATALOG_SQL)).rows;
        } catch {
          systemRows = [];
        }
        return groupCatalog([...user.rows, ...systemRows], systemSchema);
      } catch (error) {
        throw translate(error, session.password, "Falha ao ler os schemas.", false);
      } finally {
        session.busy = false;
      }
    },
    async listTableColumns(connectionId, schema, table) {
      const session = requireSession(connectionId);
      if (session.busy || session.reader) {
        throw new DriverError("INVALID_CONFIG", "Espere a consulta atual terminar para carregar as colunas.");
      }
      session.busy = true;
      try {
        const { rows } = await session.client.query(TABLE_COLUMNS_SQL, [schema, table]);
        return rows.flatMap(({ column_name }) => typeof column_name === "string" ? [column_name] : []);
      } catch (error) {
        throw translate(error, session.password, "Falha ao ler as colunas.", false);
      } finally {
        session.busy = false;
      }
    },
  };
}
