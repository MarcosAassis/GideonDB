import { randomUUID } from "node:crypto";
import type { Catalog, Engine, QueryPage, SslMode } from "@gideondb/contracts";
import type { HostRegistry } from "../adapters/registry.js";
import { explainReadOnlyStatement, readOnlyStatement } from "../safety/sql.js";
import type { StoredConnection } from "./store.js";

export interface SecretReader {
  read(connectionId: string): Promise<string> | string;
}

export interface PublicConnection {
  id: string;
  name: string;
  engine: Engine;
  database: string | null;
}

const OUTPUT_LIMIT = 120_000;
const PAGE_SIZE = 1000;
const MAX_RESULT_ROWS = 10_000;

export function publicConnection(row: StoredConnection): PublicConnection {
  return {
    id: row.id,
    name: row.name,
    engine: row.engine,
    database: row.databaseName ?? row.serviceName ?? row.sid,
  };
}

export function formatSchemas(catalog: Catalog): string {
  if (catalog.schemas.length === 0 && catalog.databases?.length) {
    const lines = catalog.databases.map((database) => `- ${database.name}${database.system ? " (sistema)" : ""}`);
    return ["Bancos nesta instância. Informe o campo database para ver os schemas.", ...lines].join("\n");
  }
  const names = catalog.schemas.map((schema) => `- ${schema.name}${schema.system ? " (sistema)" : ""}`);
  return names.join("\n") || "Nenhum schema encontrado.";
}

export function formatTables(catalog: Catalog, schema?: string): string {
  let schemas = catalog.schemas;
  if (schema) {
    schemas = schemas.filter((item) => item.name.toLowerCase() === schema.toLowerCase());
    if (schemas.length === 0) {
      return `Não há o schema ${schema} nesta conexão.`;
    }
  }
  if (schemas.length === 0 && catalog.databases?.length) {
    return formatSchemas(catalog);
  }
  const lines: string[] = [];
  for (const item of schemas) {
    lines.push(item.name);
    for (const table of item.tables) {
      lines.push(`- ${table}`);
    }
  }
  if (catalog.truncated) {
    lines.push("A lista de tabelas foi limitada.");
  }
  return cap(lines.join("\n") || "Nenhuma tabela encontrada.");
}

export function formatColumns(schema: string, table: string, columns: string[]): string {
  return cap([`${schema}.${table}`, ...columns.map((column) => `- ${column}`)].join("\n"));
}

export function formatQueryResult(
  page: Pick<QueryPage, "columns" | "rows" | "durationMs" | "truncated">,
  options: { limitedByRows?: boolean } = {},
): string {
  const header = page.columns.map((column) => column.name).join(" | ");
  const lines = page.rows.map((row) => row.map((cell) => flattenCell(cell)).join(" | "));
  const shown = page.rows.length;
  const summary = `Leitura · ${shown} ${shown === 1 ? "linha" : "linhas"} · ${page.durationMs} ms`;
  const notes = [
    page.truncated ? "O resultado foi limitado pelo motor, como no aplicativo." : "",
    options.limitedByRows ? `O resultado foi limitado a ${MAX_RESULT_ROWS} linhas pela assistente; existem mais linhas.` : "",
  ].filter((line) => line !== "");
  return cap([summary, ...notes, header, ...lines].filter((line) => line !== "").join("\n"), shown);
}

function flattenCell(value: string | null): string {
  if (value === null) {
    return "";
  }
  return value.replace(/[\r\n\u0000]/g, " ");
}

function asPage(value: unknown): QueryPage {
  if (!value || typeof value !== "object" || !("columns" in value) || !("rows" in value)) {
    throw new Error("O host não devolveu o resultado.");
  }
  return value as QueryPage;
}

function cap(text: string, shownRows?: number): string {
  if (text.length <= OUTPUT_LIMIT) {
    return text;
  }
  const detail = shownRows === undefined
    ? "a lista excedeu o limite de texto"
    : `após ${shownRows} linhas`;
  return `${text.slice(0, OUTPUT_LIMIT)}\n[Saída truncada ${detail}; o texto completo não foi enviado à assistente.]`;
}

function hideSecret(error: unknown, secret: string): Error {
  const message = error instanceof Error ? error.message : "Falha ao consultar os metadados.";
  if (secret && message.includes(secret)) {
    return new Error(message.split(secret).join("••••"));
  }
  return error instanceof Error ? error : new Error(message);
}

function buildConfig(row: StoredConnection, password: string): Record<string, unknown> {
  const shared = {
    host: row.host,
    port: row.port,
    username: row.username,
    password,
    connectTimeoutMs: Math.max(1, row.connectTimeoutSecs) * 1000,
    statementTimeoutMs: Math.max(1, row.statementTimeoutSecs) * 1000,
    readOnly: true,
  };
  if (row.engine === "oracle") {
    return {
      ...shared,
      connectionMode: row.connectionMode === "sid" ? "sid" : "service",
      serviceName: row.serviceName ?? "",
      sid: row.sid ?? "",
      schema: row.schemaName ?? "",
    };
  }
  if (row.engine === "sqlserver") {
    return {
      ...shared,
      database: row.databaseName ?? "",
      authMode: row.authMode === "windows" ? "windows" : "sql",
      encrypt: row.encrypt,
      trustServerCertificate: row.trustServerCertificate,
    };
  }
  const sslMode: SslMode = row.sslMode === "require" || row.sslMode === "verify-full" ? row.sslMode : "disable";
  return { ...shared, database: row.databaseName ?? "", sslMode };
}

export class AgentCatalog {
  private readonly sessions = new Set<string>();

  constructor(
    private readonly store: { grantedConnections(): StoredConnection[]; requireGranted(id: string): StoredConnection },
    private readonly secrets: SecretReader,
    private readonly registry: HostRegistry,
  ) {}

  connections(): string {
    const rows = this.store.grantedConnections().map(publicConnection);
    if (rows.length === 0) {
      return "Nenhuma conexão foi liberada. No GideonDB, abra Configurações e marque as conexões na seção Agente.";
    }
    return JSON.stringify(rows, null, 2);
  }

  async schemas(connectionId: string): Promise<string> {
    const row = this.store.requireGranted(connectionId);
    return formatSchemas(await this.catalog(row));
  }

  async tables(connectionId: string, schema?: string, database?: string): Promise<string> {
    const row = this.store.requireGranted(connectionId);
    return formatTables(await this.catalog(row, database), schema);
  }

  async columns(connectionId: string, schema: string, table: string, database?: string): Promise<string> {
    const row = this.store.requireGranted(connectionId);
    await this.ensure(row);
    const params: Record<string, unknown> = { engine: row.engine, connectionId: row.id, schema, table };
    if (row.engine === "sqlserver") {
      const name = database ?? row.databaseName ?? "";
      if (name === "") {
        throw new Error("Informe o banco do SQL Server.");
      }
      params.database = name;
    } else if (database) {
      throw new Error("O campo database só vale para o SQL Server.");
    }
    const columns = await this.registry.call("listTableColumns", params);
    if (!Array.isArray(columns) || columns.some((column) => typeof column !== "string")) {
      throw new Error("O host não devolveu as colunas.");
    }
    return formatColumns(schema, table, columns);
  }

  async query(connectionId: string, sql: string, database?: string): Promise<string> {
    const row = this.store.requireGranted(connectionId);
    const statement = readOnlyStatement(sql, row.engine === "mysql" ? "mysql" : undefined);
    return this.executeReadOnly(row, statement, database);
  }

  async explain(connectionId: string, sql: string, database?: string): Promise<string> {
    const row = this.store.requireGranted(connectionId);
    if (row.engine !== "postgres" && row.engine !== "mysql") {
      throw new Error("O plano seguro da assistente está disponível somente para PostgreSQL e MySQL nesta versão.");
    }
    const statement = explainReadOnlyStatement(sql, row.engine === "mysql" ? "mysql" : undefined);
    return this.executeReadOnly(row, statement, database);
  }

  private async executeReadOnly(row: StoredConnection, statement: string, database?: string): Promise<string> {
    await this.ensure(row);
    const queryId = `agent-${randomUUID()}`;
    const params: Record<string, unknown> = {
      engine: row.engine,
      connectionId: row.id,
      queryId,
      sql: statement,
      pageSize: PAGE_SIZE,
    };
    if (row.engine === "sqlserver") {
      const name = database ?? row.databaseName ?? "";
      if (name !== "") {
        params.database = name;
      }
    } else if (database) {
      throw new Error("O campo database só vale para o SQL Server.");
    }
    try {
      let page = asPage(await this.registry.call("executeQuery", params));
      const rows = page.rows.slice(0, MAX_RESULT_ROWS);
      let columns = page.columns;
      let limitedByRows = rows.length >= MAX_RESULT_ROWS && !page.done;
      while (!page.done && rows.length < MAX_RESULT_ROWS) {
        const offset = page.fetched;
        page = asPage(await this.registry.call("fetchPage", {
          engine: row.engine,
          connectionId: row.id,
          queryId,
          offset,
        }));
        if (columns.length === 0) {
          columns = page.columns;
        }
        rows.push(...page.rows.slice(0, Math.max(0, MAX_RESULT_ROWS - rows.length)));
        if (page.fetched === offset && page.rows.length === 0) {
          break;
        }
      }
      limitedByRows ||= rows.length >= MAX_RESULT_ROWS && (!page.done || (page.rowCount !== null && page.rowCount > rows.length));
      if (limitedByRows && !page.done) {
        await this.registry.call("cancelQuery", {
          engine: row.engine,
          connectionId: row.id,
          queryId,
        }).catch(() => undefined);
      }
      return formatQueryResult({ ...page, columns, rows }, { limitedByRows });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Falha ao consultar.";
      throw new Error(message);
    }
  }

  private async catalog(row: StoredConnection, database?: string): Promise<Catalog> {
    await this.ensure(row);
    if (row.engine === "sqlserver") {
      const name = database ?? row.databaseName ?? "";
      if (name === "") {
        return this.readCatalog("listCatalog", { engine: row.engine, connectionId: row.id });
      }
      return this.readCatalog("listDatabaseCatalog", { engine: row.engine, connectionId: row.id, database: name });
    }
    if (database) {
      throw new Error("O campo database só vale para o SQL Server.");
    }
    return this.readCatalog("listCatalog", { engine: row.engine, connectionId: row.id });
  }

  private async readCatalog(method: string, params: Record<string, unknown>): Promise<Catalog> {
    const result = await this.registry.call(method, params);
    if (!result || typeof result !== "object" || !("schemas" in result)) {
      throw new Error("O host não devolveu o catálogo.");
    }
    return result as Catalog;
  }

  private async ensure(row: StoredConnection): Promise<void> {
    if (this.sessions.has(row.id)) {
      return;
    }
    if (!row.passwordStored) {
      throw new Error("Salve a senha desta conexão no GideonDB antes de liberá-la para o agente.");
    }
    const password = await this.secrets.read(row.id);
    try {
      await this.registry.call("connect", {
        engine: row.engine,
        connectionId: row.id,
        config: buildConfig(row, password),
      });
      this.sessions.add(row.id);
    } catch (error) {
      throw hideSecret(error, password);
    }
  }
}
