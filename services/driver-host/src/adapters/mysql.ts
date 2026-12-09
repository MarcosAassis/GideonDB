import mysql, { type Connection, type ConnectionOptions, type FieldPacket, type RowDataPacket } from "mysql2";
import type { QueryColumn, QueryPage } from "@gideondb/contracts";
import { stripSecret } from "../safety/redact.js";
import { leadingKeyword, singleStatement } from "../safety/sql.js";
import { parseMysqlConfig, type MysqlConfig } from "./parse.js";
import { CATALOG_LIMIT, formatCell, groupCatalog } from "./rows.js";
import { DriverError, type SessionAdapter } from "./types.js";

const ROW_LIMIT = 10_000;
// O mysql2 exporta também o mapa código → nome em runtime, ausente da tipagem.
const TYPE_NAMES = mysql.Types as unknown as Readonly<Partial<Record<number, string>>>;
const SYSTEM_SCHEMAS = new Set(["information_schema", "mysql", "performance_schema", "sys"]);
const READ_ONLY_COMMANDS = new Set(["select", "with", "show", "describe", "desc", "explain", "use"]);
const CATALOG_SQL = `
SELECT s.SCHEMA_NAME AS schema_name, t.TABLE_NAME AS table_name
FROM information_schema.SCHEMATA s
LEFT JOIN information_schema.TABLES t ON t.TABLE_SCHEMA = s.SCHEMA_NAME
ORDER BY LOWER(s.SCHEMA_NAME) IN ('information_schema', 'mysql', 'performance_schema', 'sys'),
         s.SCHEMA_NAME, t.TABLE_NAME
LIMIT ${CATALOG_LIMIT + 1}`;
const COLUMNS_SQL = `
SELECT COLUMN_NAME AS column_name FROM information_schema.COLUMNS
WHERE BINARY TABLE_SCHEMA = ? AND BINARY TABLE_NAME = ?
ORDER BY ORDINAL_POSITION`;

function options(config: MysqlConfig): ConnectionOptions {
  return {
    host: config.host,
    port: config.port,
    database: config.database || undefined,
    user: config.username,
    password: config.password,
    connectTimeout: config.connectTimeoutMs,
    ssl: config.sslMode === "disable" ? undefined : {
      rejectUnauthorized: config.sslMode === "verify-full",
      verifyIdentity: config.sslMode === "verify-full",
    },
    multipleStatements: false,
    flags: ["-LOCAL_FILES"],
    supportBigNumbers: true,
    bigNumberStrings: true,
    dateStrings: true,
    jsonStrings: true,
  };
}

function errorCode(error: unknown): string {
  return error && typeof error === "object" && "code" in error ? String(error.code) : "";
}

function terminal(error: unknown): boolean {
  return errorCode(error) === "PROTOCOL_SEQUENCE_TIMEOUT" ||
    (error !== null && typeof error === "object" && "fatal" in error && error.fatal === true);
}

function translate(error: unknown, password: string): DriverError {
  if (error instanceof DriverError) return error;
  const code = errorCode(error);
  if (["ER_ACCESS_DENIED_ERROR", "ER_DBACCESS_DENIED_ERROR", "ER_HOST_NOT_PRIVILEGED"].includes(code)) {
    return new DriverError("AUTH", "Acesso recusado pelo MySQL. Verifique o usuário, a senha e as permissões.");
  }
  if (code === "PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED" ||
      (code === "AUTH_SWITCH_PLUGIN_ERROR" && error instanceof Error && error.message.includes("RSA public key"))) {
    return new DriverError("AUTH", "A autenticação deste usuário MySQL precisa de TLS. Ative SSL na conexão.");
  }
  if (code === "ER_BAD_DB_ERROR") return new DriverError("INVALID_CONFIG", "O database informado não existe.");
  if (code === "ER_CANT_EXECUTE_IN_READ_ONLY_TRANSACTION") return new DriverError("INVALID_CONFIG", "A sessão está somente leitura.");
  if (code === "ER_QUERY_INTERRUPTED") return new DriverError("CANCELLED", "Consulta cancelada.");
  if (["ETIMEDOUT", "ER_QUERY_TIMEOUT", "PROTOCOL_SEQUENCE_TIMEOUT"].includes(code)) {
    return new DriverError("TIMEOUT", "O MySQL excedeu o tempo limite.");
  }
  if (["ENOTFOUND", "ECONNREFUSED", "EHOSTUNREACH", "PROTOCOL_CONNECTION_LOST"].includes(code)) {
    return new DriverError("UNREACHABLE", "Não foi possível acessar o MySQL. Verifique host, porta e conexão.");
  }
  return new DriverError("DRIVER", stripSecret(error instanceof Error ? error.message : "Falha no MySQL.", password).slice(0, 400));
}

interface Result {
  columns: QueryColumn[];
  rows: QueryPage["rows"];
  truncated: boolean;
  affectedRows: number | null;
}

interface QueryState {
  id: string;
  command: string;
  pageSize: number;
  result?: Result;
  running: boolean;
  completion?: Promise<QueryPage>;
  cancellation?: Promise<void>;
  abort?: (error: DriverError) => void;
}

interface Session {
  client: Connection;
  config: MysqlConfig;
  metadata: Set<Promise<unknown>>;
  active?: QueryState;
}

async function open(client: Connection, config: MysqlConfig) {
  const started = Date.now();
  await client.promise().connect();
  if (config.readOnly) {
    await client.promise().query({ sql: "SET SESSION TRANSACTION READ ONLY", timeout: config.statementTimeoutMs });
  }
  const [rows] = await client.promise().query<RowDataPacket[]>({
    sql: "SELECT VERSION() AS version", timeout: config.statementTimeoutMs,
  });
  const serverVersion = String(rows[0]?.version ?? "").trim();
  if (!serverVersion) throw new DriverError("DRIVER", "O MySQL não informou a versão.");
  return { serverVersion, latencyMs: Date.now() - started };
}

function collect(session: Session, active: QueryState, sql: string): Promise<Result> {
  const result: Result = { columns: [], rows: [], truncated: false, affectedRows: null };
  // Sem callback, o mysql2 entrega linhas individuais sem guardar o resultado inteiro.
  return new Promise((resolve, reject) => {
    active.abort = reject;
    let set = -1;
    session.client.query({ sql, rowsAsArray: true, timeout: session.config.statementTimeoutMs })
      .on("fields", (fields: FieldPacket[] | undefined) => {
        set++;
        if (set === 0 && fields) {
          result.columns = fields.map((field) => ({
            name: field.name,
            dataType: (TYPE_NAMES[field.columnType ?? field.type ?? -1] ?? "text").toLowerCase(),
          }));
        } else if (set > 0 && fields) {
          result.truncated = true;
        }
      })
      .on("result", (row: unknown) => {
        if (set !== 0) return;
        if (Array.isArray(row)) {
          if (result.rows.length < ROW_LIMIT) result.rows.push(row.map(formatCell));
          else result.truncated = true;
        } else if (row && typeof row === "object" && "affectedRows" in row && typeof row.affectedRows === "number") {
          result.affectedRows = row.affectedRows;
        }
      })
      .on("error", reject)
      .on("end", () => resolve(result));
  });
}

function page(active: QueryState, result: Result, offset: number, durationMs: number): QueryPage {
  const rows = result.rows.slice(offset, offset + active.pageSize);
  const fetched = offset + rows.length;
  return {
    queryId: active.id, columns: result.columns, rows, fetched, offset,
    pageSize: active.pageSize, command: active.command, durationMs,
    rowCount: result.affectedRows ?? result.rows.length,
    truncated: result.truncated, done: fetched >= result.rows.length,
  };
}

export function createMysqlAdapter(): SessionAdapter {
  const sessions = new Map<string, Session>();

  function discard(id: string, session: Session) {
    if (sessions.get(id) === session) sessions.delete(id);
    session.active?.abort?.(new DriverError("UNREACHABLE", "A sessão MySQL foi encerrada."));
    session.client.destroy();
  }

  function requireSession(id: string): Session {
    const session = sessions.get(id);
    if (!session) throw new DriverError("INVALID_CONFIG", "Abra a sessão antes de executar.");
    return session;
  }

  function makeClient(config: MysqlConfig, onError = () => {}) {
    const client = mysql.createConnection(options(config));
    client.on("error", onError);
    return client;
  }

  async function metadata<T extends RowDataPacket[]>(id: string, sql: string, values?: string[]): Promise<T> {
    const session = requireSession(id);
    // O catálogo não pode ser executado enquanto um KILL QUERY estiver a caminho.
    while (session.active?.completion) await session.active.completion.catch(() => {});
    if (sessions.get(id) !== session) throw new DriverError("UNREACHABLE", "A sessão MySQL foi encerrada.");
    const pending = values
      ? session.client.promise().execute<T>({ sql, timeout: session.config.statementTimeoutMs }, values)
      : session.client.promise().query<T>({ sql, timeout: session.config.statementTimeoutMs });
    session.metadata.add(pending);
    try {
      const [rows] = await pending;
      return rows;
    } catch (error) {
      if (terminal(error)) discard(id, session);
      throw translate(error, session.config.password);
    } finally {
      session.metadata.delete(pending);
    }
  }

  async function run(id: string, session: Session, active: QueryState, statement: string): Promise<QueryPage> {
    const started = Date.now();
    try {
      // Aguarde os comandos de metadados já enviados antes de autorizar o cancelamento no servidor.
      await Promise.allSettled(session.metadata);
      if (active.cancellation) throw new DriverError("CANCELLED", "Consulta cancelada.");
      if (sessions.get(id) !== session) throw new DriverError("UNREACHABLE", "A sessão MySQL foi encerrada.");
      active.running = true;
      const result = await collect(session, active, statement);
      if (active.cancellation) throw new DriverError("CANCELLED", "Consulta cancelada.");
      active.result = result;
      return page(active, result, 0, Date.now() - started);
    } catch (error) {
      if (terminal(error)) discard(id, session);
      if (active.cancellation) throw new DriverError("CANCELLED", "Consulta cancelada.");
      throw translate(error, session.config.password);
    } finally {
      active.running = false;
      active.abort = undefined;
      await active.cancellation;
      active.completion = undefined;
    }
  }

  return {
    engine: "mysql",
    async testConnection(config) {
      const parsed = parseMysqlConfig(config);
      const client = makeClient(parsed);
      try {
        return await open(client, parsed);
      } catch (error) {
        throw translate(error, parsed.password);
      } finally {
        client.destroy();
      }
    },
    async connect(id, config) {
      const parsed = parseMysqlConfig(config);
      const previous = sessions.get(id);
      if (previous) discard(id, previous);
      const session: Session = {
        client: makeClient(parsed, () => discard(id, session)), config: parsed, metadata: new Set(),
      };
      try {
        const result = await open(session.client, parsed);
        sessions.set(id, session);
        return result;
      } catch (error) {
        discard(id, session);
        throw translate(error, parsed.password);
      }
    },
    async disconnect(id) {
      const session = sessions.get(id);
      if (session) discard(id, session);
    },
    listSessions: () => [...sessions.keys()],
    async executeQuery(id, queryId, sql, pageSize) {
      const session = requireSession(id);
      if (session.active?.completion) throw new DriverError("INVALID_CONFIG", "Aguarde a consulta atual terminar.");
      const statement = singleStatement(sql, "mysql");
      const keyword = leadingKeyword(statement, "mysql");
      if (session.config.readOnly && !READ_ONLY_COMMANDS.has(keyword)) {
        throw new DriverError("INVALID_CONFIG", "A sessão está somente leitura.");
      }
      const active: QueryState = { id: queryId, command: keyword.toUpperCase() || "EXEC", pageSize, running: false };
      session.active = active;
      active.completion = run(id, session, active, statement);
      return active.completion;
    },
    async fetchPage(id, queryId, offset) {
      const active = requireSession(id).active;
      if (active?.id !== queryId || !active.result) throw new DriverError("INVALID_CONFIG", "A consulta não está mais aberta.");
      if (!Number.isInteger(offset) || offset < 0 || offset > active.result.rows.length || offset % active.pageSize !== 0) {
        throw new DriverError("INVALID_CONFIG", "Página inválida.");
      }
      return page(active, active.result, offset, 0);
    },
    async cancelQuery(id, queryId) {
      const session = sessions.get(id);
      const active = session?.active;
      if (!session || active?.id !== queryId || !active.completion) return;
      active.cancellation ??= (async () => {
        if (!active.running) return;
        const thread = session.client.threadId;
        const killer = makeClient({ ...session.config, database: "" });
        try {
          await killer.promise().connect();
          if (active.running && sessions.get(id) === session && Number.isSafeInteger(thread) && thread > 0) {
            await killer.promise().query({ sql: `KILL QUERY ${thread}`, timeout: session.config.connectTimeoutMs });
          }
        } catch {
          if (active.running) discard(id, session);
        } finally {
          killer.destroy();
        }
      })();
      await active.cancellation;
    },
    async listCatalog(id) {
      return groupCatalog(await metadata(id, CATALOG_SQL), (name) => SYSTEM_SCHEMAS.has(name.toLowerCase()));
    },
    async listTableColumns(id, schema, table) {
      return (await metadata(id, COLUMNS_SQL, [schema, table])).flatMap(
        ({ column_name }) => typeof column_name === "string" ? [column_name] : [],
      );
    },
  };
}
