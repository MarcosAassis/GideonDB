import pg from "pg";
import type { Catalog, CatalogSchema, QueryColumn, QueryPage } from "@gideondb/contracts";
import { stripSecret } from "../safety/redact.js";
import { leadingKeyword, singleStatement } from "../safety/sql.js";
import { parsePostgresConfig, type PostgresConfig } from "./parse.js";
import { DriverError, type SessionAdapter, type TestResult } from "./types.js";

export const READ_ONLY_SQL = "SET default_transaction_read_only = on";
export const VERSION_SQL = "SELECT current_setting('server_version') AS version";
/** A consulta pesada segue até o fim. Só o cancelamento ou a queda da conexão a interrompem. */
export const DISABLE_STATEMENT_TIMEOUT_SQL = "SET statement_timeout = 0";
export const TABLE_COLUMNS_SQL = `
SELECT column_name FROM information_schema.columns
WHERE table_schema = $1 AND table_name = $2
ORDER BY ordinal_position
`;

export interface QueryResult {
  rows: Array<Record<string, unknown>>;
  fields?: Array<{ name: string; dataTypeID?: number }>;
  command?: string;
  rowCount?: number | null;
}

export interface QueryClient {
  connect(): Promise<void>;
  query(sql: string, values?: string[]): Promise<QueryResult>;
  cancel(pid: number | null): Promise<void>;
  end(): Promise<void>;
  watchConnection?(onLost: () => void): void;
}

export type PgFactory = (config: PostgresConfig) => QueryClient;

function sslOption(mode: PostgresConfig["sslMode"]): false | { rejectUnauthorized: boolean } {
  if (mode === "disable") {
    return false;
  }
  if (mode === "require") {
    return { rejectUnauthorized: false };
  }
  return { rejectUnauthorized: true };
}

export function postgresClientConfig(config: PostgresConfig) {
  return {
    host: config.host,
    port: config.port,
    database: config.database,
    user: config.username,
    password: config.password,
    connectionTimeoutMillis: config.connectTimeoutMs,
    statement_timeout: 0,
    ssl: sslOption(config.sslMode),
    application_name: "GideonDB",
    keepAlive: true,
  };
}

function defaultFactory(config: PostgresConfig): QueryClient {
  const client = new pg.Client(postgresClientConfig(config));
  // Sem ouvinte, um erro no socket derruba o processo e fecha todas as sessões.
  let onLost = () => {};
  client.on("error", () => {
    onLost();
  });
  return {
    watchConnection(listener) {
      onLost = listener;
    },
    connect: async () => {
      await client.connect();
    },
    query: async (sql, values) => {
      const result = await client.query(sql, values);
      return {
        rows: result.rows as Array<Record<string, unknown>>,
        fields: result.fields.map((field) => ({ name: field.name, dataTypeID: field.dataTypeID })),
        command: result.command,
        rowCount: result.rowCount,
      };
    },
    cancel: async (pid) => {
      if (pid === null || !Number.isInteger(pid) || pid <= 0) {
        return;
      }
      const killer = new pg.Client({
        host: config.host,
        port: config.port,
        database: config.database,
        user: config.username,
        password: config.password,
        connectionTimeoutMillis: config.connectTimeoutMs,
        ssl: sslOption(config.sslMode),
        application_name: "GideonDB cancel",
      });
      try {
        await killer.connect();
        await killer.query("SELECT pg_cancel_backend($1)", [pid]);
      } finally {
        await killer.end().catch(() => undefined);
      }
    },
    end: () => client.end(),
  };
}

async function closeQuietly(client: QueryClient): Promise<void> {
  try {
    await client.end();
  } catch {
    // A sessão já pode ter caído. O erro original é o que interessa.
  }
}

function translatePgError(error: unknown, password: string, fallback = "Falha ao conectar no PostgreSQL."): DriverError {
  if (error instanceof DriverError) {
    return error;
  }
  const code = typeof error === "object" && error && "code" in error ? String(error.code) : "";
  const rawMessage = error instanceof Error ? error.message : fallback;
  const message = stripSecret(rawMessage, password);

  if (code === "28P01" || code === "28000") {
    return new DriverError("AUTH", "Usuário ou senha recusados pelo PostgreSQL.");
  }
  if (code === "3D000") {
    return new DriverError("INVALID_CONFIG", "O database informado não existe.");
  }
  if (code === "25006") {
    return new DriverError("INVALID_CONFIG", "A sessão está somente leitura.");
  }
  if (connectionLost(error)) {
    return new DriverError("UNREACHABLE", "A conexão caiu. Conecte novamente.");
  }
  if (code === "57014") {
    if (/user request/i.test(message)) {
      return new DriverError("CANCELLED", "Consulta cancelada.");
    }
    return new DriverError("TIMEOUT", "A consulta excedeu o tempo limite.");
  }
  if (code === "ECONNREFUSED") {
    return new DriverError("UNREACHABLE", "Não foi possível abrir a porta. Verifique host e porta.");
  }
  if (code === "ENOTFOUND") {
    return new DriverError("UNREACHABLE", "Host não encontrado.");
  }
  if (code === "ETIMEDOUT" || /timeout/i.test(message)) {
    return new DriverError("TIMEOUT", "A conexão excedeu o tempo limite.");
  }
  if (code === "DEPTH_ZERO_SELF_SIGNED_CERT" || code === "UNABLE_TO_VERIFY_LEAF_SIGNATURE") {
    return new DriverError("INVALID_CONFIG", "Falha ao validar o certificado SSL.");
  }
  return new DriverError("DRIVER", `${fallback} ${message}`.trim().slice(0, 400));
}

function connectionLost(error: unknown): boolean {
  const code = typeof error === "object" && error && "code" in error ? String(error.code) : "";
  const message = error instanceof Error ? error.message : "";
  return ["ECONNRESET", "EPIPE", "ENOTCONN", "ECONNABORTED", "08000", "08003", "08006", "57P01", "57P02", "57P03"].includes(code)
    || /connection terminated|server closed the connection|Connection ended/i.test(message);
}

async function openSession(client: QueryClient, config: PostgresConfig): Promise<TestResult> {
  const started = Date.now();
  await client.connect();
  await client.query(DISABLE_STATEMENT_TIMEOUT_SQL);
  if (config.readOnly) {
    await client.query(READ_ONLY_SQL);
  }
  const result = await client.query(VERSION_SQL);
  const serverVersion = String(result.rows[0]?.version ?? "").trim();
  if (!serverVersion) {
    throw new DriverError("DRIVER", "O PostgreSQL não informou a versão.");
  }
  return { serverVersion, latencyMs: Date.now() - started };
}

const CELL_CAP = 2000;
const ROW_SQL = new Set(["select", "with", "table", "values", "show", "explain"]);

interface ActiveQuery {
  id: string;
  command: string;
  columns: QueryColumn[];
  rows: Array<Array<string | null>>;
  pageSize: number;
  done: boolean;
  truncated: boolean;
  inTransaction: boolean;
  closed: boolean;
  cancelRequested: boolean;
}

interface Session {
  client: QueryClient;
  password: string;
  backendPid: number | null;
  busy: boolean;
  active: ActiveQuery | null;
}

function dataTypeName(oid: number): string {
  const names: Record<number, string> = {
    16: "bool",
    17: "bytea",
    20: "int8",
    21: "int2",
    23: "int4",
    25: "text",
    114: "json",
    700: "float4",
    701: "float8",
    1042: "char",
    1043: "varchar",
    1082: "date",
    1083: "time",
    1114: "timestamp",
    1184: "timestamptz",
    1186: "interval",
    1700: "numeric",
    2950: "uuid",
    3802: "jsonb",
  };
  return names[oid] ?? "text";
}

function formatCell(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  let text: string;
  if (value instanceof Date) {
    text = value.toISOString();
  } else if (typeof value === "bigint") {
    text = value.toString();
  } else if (Buffer.isBuffer(value)) {
    text = `\\x${value.toString("hex")}`;
  } else if (typeof value === "object") {
    text = JSON.stringify(value);
  } else {
    text = String(value);
  }
  return text.length > CELL_CAP ? `${text.slice(0, CELL_CAP)}…` : text;
}

function columnsFrom(result: QueryResult): QueryColumn[] {
  if (result.fields && result.fields.length > 0) {
    return result.fields.map((field) => ({
      name: field.name,
      dataType: dataTypeName(field.dataTypeID ?? 0),
    }));
  }
  const first = result.rows[0];
  if (!first) {
    return [];
  }
  return Object.keys(first).map((name) => ({ name, dataType: "text" }));
}

function matrix(result: QueryResult, columns: QueryColumn[]): Array<Array<string | null>> {
  return result.rows.map((row) => columns.map((column) => formatCell(row[column.name])));
}

function pageOf(active: ActiveQuery, offset: number, durationMs: number): QueryPage {
  return {
    queryId: active.id,
    columns: active.columns,
    rows: active.rows.slice(offset, offset + active.pageSize),
    rowCount: active.done ? active.rows.length : null,
    fetched: active.rows.length,
    pageSize: active.pageSize,
    offset,
    truncated: active.truncated,
    done: active.done,
    durationMs,
    command: active.command,
  };
}

async function finishCursor(session: Session, how: "commit" | "rollback"): Promise<void> {
  const active = session.active;
  if (!active?.inTransaction || active.closed) {
    return;
  }
  active.closed = true;
  try {
    await session.client.query(how === "commit" ? "COMMIT" : "ROLLBACK");
  } catch {
    // A sessão pode ter sido cancelada junto com a transação.
  }
}

async function pull(session: Session, active: ActiveQuery): Promise<void> {
  if (active.done) {
    return;
  }
  const result = await session.client.query(`FETCH FORWARD ${active.pageSize} FROM gideon_cur`);
  if (active.columns.length === 0) {
    active.columns = columnsFrom(result);
  }
  active.rows.push(...matrix(result, active.columns));
  if (result.rows.length < active.pageSize) {
    active.done = true;
    await finishCursor(session, "commit");
  }
}

const CATALOG_LIMIT = 4000;
const CATALOG_SQL = `
SELECT n.nspname AS schema_name, c.relname AS table_name
FROM pg_namespace n
LEFT JOIN pg_class c
  ON c.relnamespace = n.oid
 AND c.relkind IN ('r', 'p', 'f')
 AND NOT c.relispartition
ORDER BY n.nspname, c.relname
LIMIT ${CATALOG_LIMIT + 1}
`;

function hiddenSchema(name: string): boolean {
  return name.startsWith("pg_toast") || name.startsWith("pg_temp");
}

function systemSchema(name: string): boolean {
  return name === "information_schema" || name === "pg_catalog" || name.startsWith("pg_");
}

export function groupCatalog(rows: Array<Record<string, unknown>>): Catalog {
  const truncated = rows.length > CATALOG_LIMIT;
  const source = truncated ? rows.slice(0, CATALOG_LIMIT) : rows;
  const grouped = new Map<string, CatalogSchema>();
  for (const row of source) {
    const name = typeof row.schema_name === "string" ? row.schema_name : "";
    if (!name || hiddenSchema(name)) {
      continue;
    }
    let schema = grouped.get(name);
    if (!schema) {
      schema = { name, system: systemSchema(name), tables: [] };
      grouped.set(name, schema);
    }
    if (typeof row.table_name === "string" && row.table_name !== "") {
      schema.tables.push(row.table_name);
    }
  }
  const schemas = [...grouped.values()].sort((left, right) => left.name.localeCompare(right.name));
  for (const schema of schemas) {
    schema.tables.sort((left, right) => left.localeCompare(right));
  }
  return { schemas, truncated };
}

export function createPostgresAdapter(factory: PgFactory = defaultFactory): SessionAdapter {
  const sessions = new Map<string, Session>();

  function requireSession(connectionId: string): Session {
    const session = sessions.get(connectionId);
    if (!session) {
      throw new DriverError("INVALID_CONFIG", "Abra a sessão antes de executar.");
    }
    return session;
  }

  function forgetIfLost(connectionId: string, session: Session, error: unknown) {
    if (!connectionLost(error) || sessions.get(connectionId) !== session) {
      return;
    }
    sessions.delete(connectionId);
    void closeQuietly(session.client);
  }

  return {
    engine: "postgres",
    async testConnection(config) {
      const parsed = parsePostgresConfig(config);
      const client = factory(parsed);
      try {
        return await openSession(client, parsed);
      } catch (error) {
        throw translatePgError(error, parsed.password);
      } finally {
        await closeQuietly(client);
      }
    },
    async connect(connectionId, config) {
      const parsed = parsePostgresConfig(config);
      const previous = sessions.get(connectionId);
      if (previous) {
        sessions.delete(connectionId);
        await closeQuietly(previous.client);
      }
      const client = factory(parsed);
      client.watchConnection?.(() => {
        const current = sessions.get(connectionId);
        if (current?.client === client) {
          sessions.delete(connectionId);
          void closeQuietly(client);
        }
      });
      try {
        const result = await openSession(client, parsed);
        sessions.set(connectionId, {
          client,
          password: parsed.password,
          backendPid: null,
          busy: false,
          active: null,
        });
        return result;
      } catch (error) {
        await closeQuietly(client);
        throw translatePgError(error, parsed.password);
      }
    },
    async disconnect(connectionId) {
      const session = sessions.get(connectionId);
      if (!session) {
        return;
      }
      sessions.delete(connectionId);
      await closeQuietly(session.client);
    },
    listSessions() {
      return [...sessions.keys()];
    },
    async executeQuery(connectionId, queryId, sql, pageSize) {
      const session = requireSession(connectionId);
      const statement = singleStatement(sql);
      const keyword = leadingKeyword(statement);
      await finishCursor(session, "rollback");
      const active: ActiveQuery = {
        id: queryId,
        command: keyword.toUpperCase() || "EXEC",
        columns: [],
        rows: [],
        pageSize,
        done: false,
        truncated: false,
        inTransaction: false,
        closed: true,
        cancelRequested: false,
      };
      session.active = active;
      const started = Date.now();
      session.busy = true;
      try {
        await session.client.query(DISABLE_STATEMENT_TIMEOUT_SQL);
        if (session.backendPid === null) {
          const pidResult = await session.client.query("SELECT pg_backend_pid() AS pid");
          const pid = Number(pidResult.rows[0]?.pid ?? 0);
          session.backendPid = Number.isInteger(pid) && pid > 0 ? pid : null;
        }
        if (active.cancelRequested) {
          throw new DriverError("CANCELLED", "Consulta cancelada.");
        }
        if (ROW_SQL.has(keyword)) {
          await session.client.query("BEGIN");
          active.inTransaction = true;
          active.closed = false;
          try {
            await session.client.query(`DECLARE gideon_cur NO SCROLL CURSOR FOR ${statement}`);
            await pull(session, active);
          } catch (error) {
            const cancelled = active.cancelRequested;
            await finishCursor(session, "rollback");
            session.active = null;
            if (cancelled) {
              throw new DriverError("CANCELLED", "Consulta cancelada.");
            }
            throw error;
          }
          return pageOf(active, 0, Date.now() - started);
        }

        const result = await session.client.query(statement);
        if (active.cancelRequested) {
          throw new DriverError("CANCELLED", "Consulta cancelada.");
        }
        const columns = columnsFrom(result);
        const all = matrix(result, columns);
        active.command = (result.command || keyword || "EXEC").toUpperCase();
        active.columns = columns;
        active.rows = all;
        active.truncated = false;
        active.done = true;
        return pageOf(active, 0, Date.now() - started);
      } catch (error) {
        forgetIfLost(connectionId, session, error);
        if (error instanceof DriverError) {
          throw error;
        }
        throw translatePgError(error, session.password, "Falha ao executar.");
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
      if (active.cancelRequested) {
        throw new DriverError("CANCELLED", "Consulta cancelada.");
      }
      if (offset < 0 || offset > active.rows.length || offset % active.pageSize !== 0) {
        throw new DriverError("INVALID_CONFIG", "Página inválida.");
      }
      const started = Date.now();
      session.busy = true;
      try {
        if (offset === active.rows.length && !active.done) {
          await pull(session, active);
        }
        if (offset > active.rows.length) {
          throw new DriverError("INVALID_CONFIG", "Página inválida.");
        }
        return pageOf(active, offset, Date.now() - started);
      } catch (error) {
        if (active.cancelRequested) {
          await finishCursor(session, "rollback");
          session.active = null;
          throw new DriverError("CANCELLED", "Consulta cancelada.");
        }
        forgetIfLost(connectionId, session, error);
        if (error instanceof DriverError) {
          throw error;
        }
        throw translatePgError(error, session.password, "Falha ao executar.");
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
      await session.client.cancel(session.backendPid);
      if (!session.busy) {
        await finishCursor(session, "rollback");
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
        const result = await session.client.query(CATALOG_SQL);
        return groupCatalog(result.rows);
      } catch (error) {
        forgetIfLost(connectionId, session, error);
        if (error instanceof DriverError) {
          throw error;
        }
        throw translatePgError(error, session.password, "Falha ao ler os schemas.");
      } finally {
        session.busy = false;
      }
    },
    async listTableColumns(connectionId, schema, table) {
      const session = requireSession(connectionId);
      if (session.busy || session.active?.inTransaction) {
        throw new DriverError("INVALID_CONFIG", "Espere a consulta atual terminar para carregar as colunas.");
      }
      session.busy = true;
      try {
        const { rows } = await session.client.query(TABLE_COLUMNS_SQL, [schema, table]);
        return rows.flatMap(({ column_name }) => typeof column_name === "string" ? [column_name] : []);
      } catch (error) {
        forgetIfLost(connectionId, session, error);
        throw translatePgError(error, session.password, "Falha ao ler as colunas.");
      } finally {
        session.busy = false;
      }
    },
  };
}
