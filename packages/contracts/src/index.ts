/**
 * Contrato JSON entre a interface, os comandos Tauri e o host de drivers.
 * Os nomes em camelCase espelham os structs Rust. Senha nunca volta neste tipo.
 */

export type Engine = "postgres" | "oracle" | "sqlserver" | "mysql";

export type SslMode = "disable" | "require" | "verify-full";

export type OracleConnectionMode = "service" | "sid";

export type SqlServerAuthMode = "sql" | "windows";

export type ThemePreference = "system" | "dark" | "light";

export interface ConnectionGroup {
  id: string;
  name: string;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface Connection {
  id: string;
  groupId: string | null;
  name: string;
  engine: Engine;
  host: string;
  port: number;
  databaseName: string | null;
  schemaName: string | null;
  serviceName: string | null;
  sid: string | null;
  connectionMode: OracleConnectionMode | null;
  username: string;
  sslMode: SslMode | null;
  authMode: SqlServerAuthMode | null;
  encrypt: boolean;
  trustServerCertificate: boolean;
  readOnly: boolean;
  connectTimeoutSecs: number;
  statementTimeoutSecs: number;
  passwordStored: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface SaveConnectionInput {
  id?: string | null;
  groupId?: string | null;
  name: string;
  engine: Engine;
  host: string;
  port: number;
  databaseName?: string | null;
  schemaName?: string | null;
  serviceName?: string | null;
  sid?: string | null;
  connectionMode?: OracleConnectionMode | null;
  username?: string;
  sslMode?: SslMode | null;
  authMode?: SqlServerAuthMode | null;
  encrypt?: boolean;
  trustServerCertificate?: boolean;
  readOnly?: boolean;
  connectTimeoutSecs?: number;
  statementTimeoutSecs?: number;
  password?: string | null;
  clearPassword?: boolean;
}

export interface TestConnectionInput extends SaveConnectionInput {
  useStoredPassword?: boolean;
}

export interface TestConnectionResult {
  serverVersion: string;
  latencyMs: number;
}

export interface ConnectInput {
  id: string;
  password?: string | null;
}

export interface QueryColumn {
  name: string;
  dataType: string;
}

export interface CatalogSchema {
  name: string;
  system: boolean;
  tables: string[];
}

export interface CatalogDatabase {
  name: string;
  system: boolean;
  schemas: CatalogSchema[];
  loaded: boolean;
  truncated?: boolean;
}

export interface Catalog {
  schemas: CatalogSchema[];
  truncated: boolean;
  databases?: CatalogDatabase[];
  currentDatabase?: string | null;
}

export interface TableColumnsInput {
  id: string;
  database: string | null;
  schema: string;
  table: string;
}

export interface QueryPage {
  queryId: string;
  columns: QueryColumn[];
  rows: Array<Array<string | null>>;
  rowCount: number | null;
  fetched: number;
  pageSize: number;
  offset: number;
  truncated: boolean;
  done: boolean;
  durationMs: number;
  command: string;
}

export interface ExecuteSqlInput {
  connectionId: string;
  queryId: string;
  sql: string;
  pageSize?: number;
  database?: string | null;
}

export interface FetchPageInput {
  connectionId: string;
  queryId: string;
  offset: number;
}

export interface CancelSqlInput {
  connectionId: string;
  queryId: string;
}

export type QueryStatus = "ok" | "error" | "cancelled";

export interface SavedScript {
  id: string;
  name: string;
  engine: Engine;
  connectionId: string | null;
  database: string | null;
  sql: string;
  favorite: boolean;
  filePath: string | null;
  groupId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ScriptGroup {
  id: string;
  name: string;
  sortOrder: number;
  createdAt: string;
}

export interface SaveScriptInput {
  id?: string | null;
  name: string;
  engine: Engine;
  connectionId?: string | null;
  database?: string | null;
  sql: string;
  filePath?: string | null;
  groupId?: string | null;
  /** Marca como favorito no mesmo salvamento; false ou ausente não desfavorita. */
  favoriteOnSave?: boolean;
}

export interface QueryHistoryEntry {
  id: string;
  connectionId: string | null;
  connectionName: string;
  engine: Engine;
  database: string | null;
  sql: string;
  status: QueryStatus;
  rowCount: number | null;
  durationMs: number | null;
  errorMessage: string | null;
  createdAt: string;
}

export interface AppSettings {
  theme: ThemePreference;
  connectTimeoutSecs: number;
  statementTimeoutSecs: number;
  sidebarWidth: number;
  /** Versão cujo aviso de novidades o usuário pediu para não ver de novo. */
  newsSeenVersion: string | null;
  /** Conexões que o agente pode consultar. A senha continua no cofre. */
  mcpConnectionIds: string[];
}

export interface UpdateSettingsInput {
  theme?: ThemePreference;
  connectTimeoutSecs?: number;
  statementTimeoutSecs?: number;
  sidebarWidth?: number;
  newsSeenVersion?: string | null;
  mcpConnectionIds?: string[];
}

export type McpClient = "cursor" | "vscode" | "claude" | "windsurf";

export interface InstallMcpResult {
  path: string;
}

export interface McpClientStatus {
  client: McpClient;
  installed: boolean;
  path: string;
}

export interface AppPaths {
  dataDir: string;
  logDir: string;
}

export interface HostRequest {
  id: string;
  method: string;
  params?: unknown;
}

export interface HostErrorBody {
  code: string;
  message: string;
}

export interface HostResponse {
  id: string;
  ok: boolean;
  result?: unknown;
  error?: HostErrorBody;
}

export * from "./assistant.js";
