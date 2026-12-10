import { existsSync } from "node:fs";
import path from "node:path";
import type { Engine } from "@gideondb/contracts";

const ENGINES = new Set<Engine>(["postgres", "oracle", "sqlserver", "mysql"]);

export interface StoredConnection {
  id: string;
  name: string;
  engine: Engine;
  host: string;
  port: number;
  databaseName: string | null;
  schemaName: string | null;
  serviceName: string | null;
  sid: string | null;
  connectionMode: string | null;
  username: string;
  sslMode: string | null;
  authMode: string | null;
  encrypt: boolean;
  trustServerCertificate: boolean;
  connectTimeoutSecs: number;
  statementTimeoutSecs: number;
  passwordStored: boolean;
}

interface Statement {
  all(): unknown[];
  get(): unknown;
}

interface LocalDatabase {
  prepare(sql: string): Statement;
  close(): void;
}

export function resolveDataDir(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.GIDEONDB_DATA_DIR?.trim();
  if (configured) {
    return configured;
  }
  const appData = env.APPDATA?.trim();
  if (!appData) {
    throw new Error("Abra o GideonDB no Windows ou defina GIDEONDB_DATA_DIR.");
  }
  return path.join(appData, "com.gideondb.desktop");
}

export class SqliteStore {
  constructor(private readonly directory: string) {}

  grantedConnections(): StoredConnection[] {
    return withDatabase(path.join(this.directory, "gideondb.sqlite"), (db) => {
      const grants = readGrants(db);
      return readConnections(db).filter((row) => grants.has(row.id));
    });
  }

  requireGranted(id: string): StoredConnection {
    const row = this.grantedConnections().find((item) => item.id === id);
    if (!row) {
      throw new Error("Esta conexão não está liberada para o agente. Marque-a em Configurações, na seção Agente.");
    }
    return row;
  }
}

function withDatabase<T>(file: string, read: (db: LocalDatabase) => T): T {
  if (!existsSync(file)) {
    throw new Error("Abra o GideonDB ao menos uma vez para criar as conexões locais.");
  }
  let db: LocalDatabase;
  try {
    const sqlite = loadSqlite();
    db = new sqlite.DatabaseSync(file, { readOnly: true, timeout: 3000 });
  } catch (error) {
    if (error instanceof Error && /GideonDB|node:sqlite/.test(error.message)) {
      throw error;
    }
    const message = error instanceof Error ? error.message : "";
    if (/busy|locked/i.test(message)) {
      throw new Error("O arquivo local do GideonDB está ocupado. Tente de novo em alguns segundos.");
    }
    throw new Error("Não foi possível ler as conexões salvas do GideonDB.");
  }
  try {
    return read(db);
  } finally {
    db.close();
  }
}

function loadSqlite(): {
  DatabaseSync: new (file: string, options?: { readOnly?: boolean; timeout?: number }) => LocalDatabase;
} {
  const getter = (process as NodeJS.Process & { getBuiltinModule?: (id: string) => unknown }).getBuiltinModule;
  const sqlite = getter?.("node:sqlite") as { DatabaseSync?: new (file: string, options?: { readOnly?: boolean; timeout?: number }) => LocalDatabase } | undefined;
  if (!sqlite?.DatabaseSync) {
    throw new Error("Esta versão do Node não inclui node:sqlite.");
  }
  return { DatabaseSync: sqlite.DatabaseSync };
}

function readGrants(db: LocalDatabase): Set<string> {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'mcp_connection_ids'").get() as { value?: unknown } | undefined;
  if (!row || typeof row.value !== "string") {
    return new Set();
  }
  try {
    const parsed = JSON.parse(row.value) as unknown;
    if (!Array.isArray(parsed)) {
      return new Set();
    }
    return new Set(parsed.filter((id): id is string => typeof id === "string"));
  } catch {
    return new Set();
  }
}

function readConnections(db: LocalDatabase): StoredConnection[] {
  const rows = db.prepare(`
    SELECT id, name, engine, host, port, database_name, schema_name, service_name, sid,
           connection_mode, username, ssl_mode, auth_mode, encrypt, trust_server_certificate,
           connect_timeout_secs, statement_timeout_secs, password_stored
    FROM connections
    ORDER BY name COLLATE NOCASE
  `).all();
  return rows.flatMap((row) => {
    const record = row as Record<string, unknown>;
    const engine = record.engine;
    if (typeof record.id !== "string" || typeof record.name !== "string" || typeof engine !== "string" || !ENGINES.has(engine as Engine)) {
      return [];
    }
    return [{
      id: record.id,
      name: record.name,
      engine: engine as Engine,
      host: typeof record.host === "string" ? record.host : "",
      port: asNumber(record.port, 0),
      databaseName: asText(record.database_name),
      schemaName: asText(record.schema_name),
      serviceName: asText(record.service_name),
      sid: asText(record.sid),
      connectionMode: asText(record.connection_mode),
      username: typeof record.username === "string" ? record.username : "",
      sslMode: asText(record.ssl_mode),
      authMode: asText(record.auth_mode),
      encrypt: asFlag(record.encrypt),
      trustServerCertificate: asFlag(record.trust_server_certificate),
      connectTimeoutSecs: asNumber(record.connect_timeout_secs, 15),
      statementTimeoutSecs: asNumber(record.statement_timeout_secs, 30),
      passwordStored: asFlag(record.password_stored),
    }];
  });
}

function asText(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function asNumber(value: unknown, fallback: number): number {
  if (typeof value === "bigint") {
    return Number(value);
  }
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function asFlag(value: unknown): boolean {
  return value === true || value === 1 || value === 1n;
}
