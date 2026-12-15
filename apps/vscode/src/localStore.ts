import { randomUUID } from "node:crypto";
import type * as vscode from "vscode";
import type { SavedConnection } from "./sql";

export type Engine = SavedConnection["engine"];
export type ConnectionOrigin = "app" | "local";

export interface LocalConnection {
  id: string;
  name: string;
  engine: Engine;
  host: string;
  port: number;
  database: string | null;
  username: string;
  readOnly: boolean;
  authMode: "sql" | "windows" | null;
  sslMode: "disable" | "require" | "verify-full";
  encrypt: boolean;
  trustServerCertificate: boolean;
  connectionMode: "service" | "sid" | null;
  schemaName: string | null;
  connectTimeoutSecs: number;
  statementTimeoutSecs: number;
}

const CONNECTIONS = "gideondb.localConnections";
const ORIGIN = "gideondb.connectionOrigin";

export class LocalStore {
  constructor(private readonly context: vscode.ExtensionContext) {}

  origin(appAvailable: boolean): ConnectionOrigin {
    const saved = this.context.globalState.get<string>(ORIGIN);
    if (saved === "app" || saved === "local") return saved;
    return appAvailable ? "app" : "local";
  }

  async setOrigin(origin: ConnectionOrigin): Promise<void> {
    await this.context.globalState.update(ORIGIN, origin);
  }

  list(): LocalConnection[] {
    const value = this.context.globalState.get<unknown>(CONNECTIONS, []);
    if (!Array.isArray(value)) return [];
    return value.filter(isConnection).sort((left, right) => left.name.localeCompare(right.name, "pt-BR"));
  }

  get(id: string): LocalConnection | undefined {
    return this.list().find((item) => item.id === id);
  }

  async save(connection: LocalConnection, password?: string): Promise<void> {
    const rows = this.list().filter((item) => item.id !== connection.id);
    rows.push(connection);
    await this.context.globalState.update(CONNECTIONS, rows);
    if (password !== undefined && password !== "") await this.context.secrets.store(secret(connection.id), password);
  }

  async remove(id: string): Promise<void> {
    await this.context.globalState.update(CONNECTIONS, this.list().filter((item) => item.id !== id));
    await this.context.secrets.delete(secret(id));
  }

  async password(id: string): Promise<string> {
    return (await this.context.secrets.get(secret(id))) ?? "";
  }

  async listSaved(): Promise<SavedConnection[]> {
    const rows: SavedConnection[] = [];
    for (const connection of this.list()) {
      const stored = (await this.password(connection.id)) !== "";
      rows.push(toSaved(connection, stored || connection.authMode === "windows"));
    }
    return rows;
  }
}

export function newId(): string {
  return `ext-${randomUUID()}`;
}

export function hostRow(connection: LocalConnection): Record<string, unknown> {
  const sid = connection.engine === "oracle" && connection.connectionMode === "sid";
  return {
    id: connection.id,
    name: connection.name,
    engine: connection.engine,
    host: connection.host,
    port: connection.port,
    databaseName: connection.engine === "oracle" ? null : connection.database,
    schemaName: connection.schemaName,
    serviceName: connection.engine === "oracle" && !sid ? connection.database : null,
    sid: sid ? connection.database : null,
    connectionMode: connection.connectionMode,
    username: connection.username,
    sslMode: connection.sslMode,
    authMode: connection.authMode,
    encrypt: connection.encrypt,
    trustServerCertificate: connection.trustServerCertificate,
    readOnly: connection.readOnly,
    connectTimeoutSecs: connection.connectTimeoutSecs,
    statementTimeoutSecs: connection.statementTimeoutSecs,
    passwordStored: false,
  };
}

export function toSaved(connection: LocalConnection, passwordStored: boolean): SavedConnection {
  return {
    id: connection.id,
    name: connection.name,
    engine: connection.engine,
    host: connection.host,
    port: connection.port,
    database: connection.database,
    username: connection.username,
    readOnly: connection.readOnly,
    passwordStored,
    authMode: connection.authMode,
  };
}

function secret(id: string): string {
  return `gideondb.password.${id}`;
}

function isConnection(value: unknown): value is LocalConnection {
  if (!value || typeof value !== "object") return false;
  const row = value as Partial<LocalConnection>;
  return typeof row.id === "string" && typeof row.name === "string" && typeof row.engine === "string" && typeof row.host === "string";
}
