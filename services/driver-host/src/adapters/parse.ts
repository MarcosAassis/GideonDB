import type { Engine, SslMode } from "@gideondb/contracts";
import { DriverError } from "./types.js";

export interface PostgresConfig {
  host: string;
  port: number;
  database: string;
  username: string;
  password: string;
  sslMode: SslMode;
  connectTimeoutMs: number;
  statementTimeoutMs: number;
  readOnly: boolean;
}

function asRecord(value: unknown, message: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new DriverError("INVALID_CONFIG", message);
  }
  return value as Record<string, unknown>;
}

function requiredString(value: unknown, message: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new DriverError("INVALID_CONFIG", message);
  }
  return value.trim();
}

function requiredPort(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 65535) {
    throw new DriverError("INVALID_CONFIG", "A porta precisa estar entre 1 e 65535.");
  }
  return value;
}

function requiredTimeout(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new DriverError("INVALID_CONFIG", `${label} inválido.`);
  }
  return value;
}

function parseSslMode(value: unknown): SslMode {
  if (value === "disable" || value === "require" || value === "verify-full") {
    return value;
  }
  throw new DriverError("INVALID_CONFIG", "Modo SSL desconhecido.");
}

export function parsePostgresConfig(value: unknown): PostgresConfig {
  const raw = asRecord(value, "Configuração do PostgreSQL ausente.");
  const password = typeof raw.password === "string" ? raw.password : "";
  return {
    host: requiredString(raw.host, "Informe o host."),
    port: requiredPort(raw.port),
    database: requiredString(raw.database, "Informe o database do PostgreSQL."),
    username: requiredString(raw.username, "Informe o usuário."),
    password,
    sslMode: parseSslMode(raw.sslMode),
    connectTimeoutMs: requiredTimeout(raw.connectTimeoutMs, "Timeout de conexão"),
    statementTimeoutMs: requiredTimeout(raw.statementTimeoutMs, "Timeout de comando"),
    readOnly: raw.readOnly === true,
  };
}

export type MysqlConfig = PostgresConfig;

export function parseMysqlConfig(value: unknown): MysqlConfig {
  const raw = asRecord(value, "Configuração do MySQL ausente.");
  return {
    host: requiredString(raw.host, "Informe o host."),
    port: requiredPort(raw.port),
    database: typeof raw.database === "string" ? raw.database.trim() : "",
    username: requiredString(raw.username, "Informe o usuário."),
    password: typeof raw.password === "string" ? raw.password : "",
    sslMode: parseSslMode(raw.sslMode),
    connectTimeoutMs: requiredTimeout(raw.connectTimeoutMs, "Timeout de conexão"),
    statementTimeoutMs: requiredTimeout(raw.statementTimeoutMs, "Timeout de comando"),
    readOnly: raw.readOnly === true,
  };
}

export function readEngine(params: unknown): Engine {
  const raw = asRecord(params, "Parâmetros ausentes.");
  if (raw.engine === "postgres" || raw.engine === "oracle" || raw.engine === "sqlserver" || raw.engine === "mysql") {
    return raw.engine;
  }
  throw new DriverError("INVALID_CONFIG", "Banco desconhecido.");
}

export function readConfig(params: unknown): unknown {
  const raw = asRecord(params, "Parâmetros ausentes.");
  return raw.config;
}

export function readConnectionId(params: unknown): string {
  const raw = asRecord(params, "Parâmetros ausentes.");
  return requiredString(raw.connectionId, "Identificador da conexão ausente.");
}

export function readDatabase(params: unknown): string {
  const raw = asRecord(params, "Parâmetros ausentes.");
  return catalogName(raw.database, "Nome de banco inválido.");
}

function catalogName(value: unknown, message: string): string {
  // Identificadores delimitados podem ter espaços no início ou no fim.
  if (typeof value !== "string" || value.length === 0 || value.length > 128 || /[\u0000\r\n]/.test(value)) {
    throw new DriverError("INVALID_CONFIG", message);
  }
  return value;
}

export function readTableColumns(params: unknown) {
  const raw = asRecord(params, "Parâmetros ausentes.");
  return {
    database: raw.database == null ? undefined : readDatabase(raw),
    schema: catalogName(raw.schema, "Nome de schema inválido."),
    table: catalogName(raw.table, "Nome de tabela inválido."),
  };
}

export function readOptionalDatabase(params: unknown): string | undefined {
  const raw = asRecord(params, "Parâmetros ausentes.");
  if (raw.database === undefined || raw.database === null) {
    return undefined;
  }
  if (typeof raw.database !== "string") {
    throw new DriverError("INVALID_CONFIG", "Nome de banco inválido.");
  }
  const value = raw.database.trim();
  return value === "" ? undefined : value;
}

export function readSql(params: unknown): string {
  const raw = asRecord(params, "Parâmetros ausentes.");
  if (typeof raw.sql !== "string" || raw.sql.trim() === "") {
    throw new DriverError("INVALID_CONFIG", "Escreva uma instrução SQL.");
  }
  if (raw.sql.length > 100_000) {
    throw new DriverError("INVALID_CONFIG", "A instrução passa de 100 mil caracteres.");
  }
  return raw.sql;
}

export function readPageSize(params: unknown): number {
  const raw = asRecord(params, "Parâmetros ausentes.");
  if (raw.pageSize === undefined || raw.pageSize === null) {
    return 200;
  }
  if (
    typeof raw.pageSize !== "number" ||
    !Number.isInteger(raw.pageSize) ||
    raw.pageSize < 1 ||
    raw.pageSize > 1000
  ) {
    throw new DriverError("INVALID_CONFIG", "A página precisa ter entre 1 e 1000 linhas.");
  }
  return raw.pageSize;
}

export function readOffset(params: unknown): number {
  const raw = asRecord(params, "Parâmetros ausentes.");
  if (typeof raw.offset !== "number" || !Number.isInteger(raw.offset) || raw.offset < 0) {
    throw new DriverError("INVALID_CONFIG", "Página inválida.");
  }
  return raw.offset;
}

export interface SqlServerConfig {
  host: string;
  port: number;
  database: string;
  username: string;
  password: string;
  authMode: "sql" | "windows";
  encrypt: boolean;
  trustServerCertificate: boolean;
  connectTimeoutMs: number;
  statementTimeoutMs: number;
  readOnly: boolean;
}

export interface OracleConfig {
  host: string;
  port: number;
  username: string;
  password: string;
  connectionMode: "service" | "sid";
  serviceName: string;
  sid: string;
  schema: string;
  connectTimeoutMs: number;
  statementTimeoutMs: number;
  readOnly: boolean;
}

function windowsAccountOk(username: string): boolean {
  const value = username.trim();
  const slash = value.includes("\\") ? value.indexOf("\\") : value.indexOf("/");
  if (slash >= 0) {
    const domain = value.slice(0, slash).trim();
    const user = value.slice(slash + 1).trim();
    return domain !== "" && user !== "" && !user.includes("\\") && !user.includes("/") && !user.includes("@");
  }
  const at = value.lastIndexOf("@");
  if (at <= 0 || at >= value.length - 1) {
    return false;
  }
  const user = value.slice(0, at).trim();
  const domain = value.slice(at + 1).trim();
  return user !== "" && domain !== "" && !user.includes("@");
}

function rejectMarkup(value: string, label: string): string {
  if (/[()\r\n]/.test(value)) {
    throw new DriverError("INVALID_CONFIG", `${label} não pode conter parênteses.`);
  }
  return value;
}

export function parseSqlServerConfig(value: unknown): SqlServerConfig {
  const raw = asRecord(value, "Configuração do SQL Server ausente.");
  const authMode = raw.authMode === "windows" ? "windows" : "sql";
  const username = typeof raw.username === "string" ? raw.username.trim() : "";
  if (authMode === "sql" && username === "") {
    throw new DriverError("INVALID_CONFIG", "Informe o usuário.");
  }
  if (authMode === "windows" && !windowsAccountOk(username)) {
    throw new DriverError(
      "INVALID_CONFIG",
      "Na autenticação Windows, informe a conta como DOMINIO\\usuario. Ela pode ser diferente da conta logada neste computador.",
    );
  }
  const password = typeof raw.password === "string" ? raw.password : "";
  if (authMode === "windows" && password === "") {
    throw new DriverError("AUTH", "Informe a senha dessa conta do Windows.");
  }
  const database = typeof raw.database === "string" ? raw.database.trim() : "";
  return {
    host: requiredString(raw.host, "Informe o host."),
    port: requiredPort(raw.port),
    database,
    username,
    password,
    authMode,
    encrypt: raw.encrypt !== false,
    trustServerCertificate: raw.trustServerCertificate === true,
    connectTimeoutMs: requiredTimeout(raw.connectTimeoutMs, "Timeout de conexão"),
    statementTimeoutMs: requiredTimeout(raw.statementTimeoutMs, "Timeout de comando"),
    readOnly: raw.readOnly === true,
  };
}

export function parseOracleConfig(value: unknown): OracleConfig {
  const raw = asRecord(value, "Configuração do Oracle ausente.");
  const connectionMode = raw.connectionMode === "sid" ? "sid" : "service";
  const serviceName = typeof raw.serviceName === "string" ? raw.serviceName.trim() : "";
  const sid = typeof raw.sid === "string" ? raw.sid.trim() : "";
  if (connectionMode === "sid" && sid === "") {
    throw new DriverError("INVALID_CONFIG", "Informe o SID.");
  }
  if (connectionMode === "service" && serviceName === "") {
    throw new DriverError("INVALID_CONFIG", "Informe o service name.");
  }
  return {
    host: rejectMarkup(requiredString(raw.host, "Informe o host."), "O host"),
    port: requiredPort(raw.port),
    username: requiredString(raw.username, "Informe o usuário."),
    password: typeof raw.password === "string" ? raw.password : "",
    connectionMode,
    serviceName: serviceName === "" ? "" : rejectMarkup(serviceName, "O service name"),
    sid: sid === "" ? "" : rejectMarkup(sid, "O SID"),
    schema: typeof raw.schema === "string" ? raw.schema.trim() : "",
    connectTimeoutMs: requiredTimeout(raw.connectTimeoutMs, "Timeout de conexão"),
    statementTimeoutMs: requiredTimeout(raw.statementTimeoutMs, "Timeout de comando"),
    readOnly: raw.readOnly === true,
  };
}

export function readQueryId(params: unknown): string {
  const raw = asRecord(params, "Parâmetros ausentes.");
  return requiredString(raw.queryId, "Identificador da consulta ausente.");
}
