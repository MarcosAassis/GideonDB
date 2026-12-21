import type { AgentCatalog } from "./session.js";

const VERSIONS = new Set(["2024-11-05", "2025-03-26", "2025-06-18"]);
const TOOL_KEYS: Record<string, Set<string>> = {
  list_connections: new Set(),
  list_schemas: new Set(["connectionId"]),
  list_tables: new Set(["connectionId", "schema", "database"]),
  list_columns: new Set(["connectionId", "schema", "table", "database"]),
  read_query: new Set(["connectionId", "sql", "database"]),
  explain_query: new Set(["connectionId", "sql", "database"]),
};

const TOOLS = [
  {
    name: "list_connections",
    description: "Lista as conexões que o usuário liberou no GideonDB. Devolve id, nome, motor e banco. Não devolve host, usuário nem senha.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
  },
  {
    name: "list_schemas",
    description: "Lista os schemas da conexão liberada. Não executa SQL.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["connectionId"],
      properties: { connectionId: { type: "string" } },
    },
  },
  {
    name: "list_tables",
    description: "Lista as tabelas da conexão liberada. No SQL Server, informe database quando quiser outro banco. Não executa SQL.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["connectionId"],
      properties: {
        connectionId: { type: "string" },
        schema: { type: "string" },
        database: { type: "string" },
      },
    },
  },
  {
    name: "read_query",
    description: "Executa uma consulta somente leitura na conexão liberada e devolve todas as linhas, como o aplicativo. Aceita SELECT, WITH, SHOW, EXPLAIN e DESCRIBE. Recusa INSERT, UPDATE, DELETE e qualquer gravação. No SQL Server, informe database para outro banco. Não devolve senha nem host.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["connectionId", "sql"],
      properties: {
        connectionId: { type: "string" },
        sql: { type: "string" },
        database: { type: "string" },
      },
    },
  },
  {
    name: "list_columns",
    description: "Lista as colunas de uma tabela da conexão liberada. Não executa SQL.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["connectionId", "schema", "table"],
      properties: {
        connectionId: { type: "string" },
        schema: { type: "string" },
        table: { type: "string" },
        database: { type: "string" },
      },
    },
  },
  {
    name: "explain_query",
    description: "Gera um plano somente leitura para uma consulta liberada. Aceita EXPLAIN SELECT/WITH/SHOW/DESCRIBE/TABLE/VALUES, sem ANALYZE. PostgreSQL e MySQL são suportados nesta primeira versão.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["connectionId", "sql"],
      properties: {
        connectionId: { type: "string" },
        sql: { type: "string" },
        database: { type: "string" },
      },
    },
  },
];

interface RpcMessage {
  jsonrpc?: string;
  id?: unknown;
  method?: string;
  params?: unknown;
}

export class McpServer {
  private opened = false;

  constructor(private readonly catalog: Pick<AgentCatalog, "connections" | "schemas" | "tables" | "columns" | "query" | "explain">) {}

  async handleLine(line: string): Promise<string | null> {
    const trimmed = line.trim();
    if (trimmed === "") {
      return null;
    }
    let message: RpcMessage;
    try {
      message = JSON.parse(trimmed) as RpcMessage;
    } catch {
      return JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "JSON inválido." } });
    }
    const response = await this.handle(message);
    return response === undefined ? null : JSON.stringify(response);
  }

  private async handle(message: RpcMessage): Promise<unknown | undefined> {
    if (!message || typeof message !== "object" || typeof message.method !== "string") {
      return { jsonrpc: "2.0", id: message?.id ?? null, error: { code: -32600, message: "Pedido inválido." } };
    }
    if (message.id === undefined) {
      return undefined;
    }
    try {
      const result = await this.dispatch(message.method, message.params);
      return { jsonrpc: "2.0", id: message.id, result };
    } catch (error) {
      const text = error instanceof Error ? error.message : "Falha ao consultar os metadados.";
      if (message.method === "tools/call") {
        return { jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text }], isError: true } };
      }
      return { jsonrpc: "2.0", id: message.id, error: { code: -32603, message: text } };
    }
  }

  private async dispatch(method: string, params: unknown): Promise<unknown> {
    if (method === "initialize") {
      this.opened = true;
      const requested = params && typeof params === "object" && "protocolVersion" in params ? String((params as { protocolVersion?: unknown }).protocolVersion) : "";
      return {
        protocolVersion: VERSIONS.has(requested) ? requested : "2024-11-05",
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "gideondb", version: "0.1.4" },
      };
    }
    if (method === "ping") {
      return {};
    }
    if (!this.opened) {
      throw new Error("Inicialize o servidor antes de pedir ferramentas.");
    }
    if (method === "tools/list") {
      return { tools: TOOLS };
    }
    if (method === "tools/call") {
      return { content: [{ type: "text", text: await this.callTool(params) }] };
    }
    throw new Error(`Método desconhecido: ${method}`);
  }

  private async callTool(params: unknown): Promise<string> {
    const body = asRecord(params);
    const name = body.name;
    if (typeof name !== "string") {
      throw new Error("Ferramenta ausente.");
    }
    const args = asArgs(body.arguments, name);
    if (name === "list_connections") {
      return this.catalog.connections();
    }
    const connectionId = requireId(args.connectionId);
    if (name === "list_schemas") {
      return this.catalog.schemas(connectionId);
    }
    if (name === "list_tables") {
      return this.catalog.tables(connectionId, optionalName(args.schema, "Schema"), optionalName(args.database, "Banco"));
    }
    if (name === "list_columns") {
      return this.catalog.columns(
        connectionId,
        requiredName(args.schema, "Schema"),
        requiredName(args.table, "Tabela"),
        optionalName(args.database, "Banco"),
      );
    }
    if (name === "read_query") {
      return this.catalog.query(connectionId, requireSql(args.sql), optionalName(args.database, "Banco"));
    }
    if (name === "explain_query") {
      return this.catalog.explain(connectionId, requireSql(args.sql), optionalName(args.database, "Banco"));
    }
    throw new Error("O GideonDB lista metadados e executa consulta de leitura. Gravação não é aceita.");
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Argumentos inválidos.");
  }
  return value as Record<string, unknown>;
}

function asArgs(value: unknown, tool: string): Record<string, unknown> {
  if (value == null) {
    return {};
  }
  const record = asRecord(value);
  const allowed = TOOL_KEYS[tool] ?? new Set<string>();
  for (const key of Object.keys(record)) {
    if ((key === "sql" || key === "query" || key === "statement") && tool !== "read_query" && tool !== "explain_query") {
      throw new Error("O GideonDB não executa SQL por esta ferramenta.");
    }
    if (!allowed.has(key)) {
      throw new Error("Argumento não aceito.");
    }
  }
  return record;
}

function requireSql(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error("Informe o SQL da consulta.");
  }
  if (value.length > 100_000) {
    throw new Error("A instrução passa de 100 mil caracteres.");
  }
  return value;
}

function requireId(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(value)) {
    throw new Error("Informe o connectionId devolvido por list_connections.");
  }
  return value;
}

function optionalName(value: unknown, label: string): string | undefined {
  if (value == null || value === "") {
    return undefined;
  }
  return requiredName(value, label);
}

function requiredName(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 128 || /[\u0000\r\n]/.test(value)) {
    throw new Error(`${label} inválido.`);
  }
  return value;
}
