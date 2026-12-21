import assert from "node:assert/strict";
import test from "node:test";
import { McpServer } from "./protocol.js";

function server() {
  return new McpServer({
    connections: () => "[{}]",
    schemas: async () => "public",
    tables: async () => "pedidos",
    columns: async () => "id",
    query: async (_id: string, sql: string) => `resultado ${sql}`,
    explain: async (_id: string, sql: string) => `plano ${sql}`,
  });
}

test("anuncia ferramentas somente leitura, incluindo plano seguro", async () => {
  const mcp = server();
  const opened = JSON.parse((await mcp.handleLine(JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2024-11-05" },
  }))) ?? "{}");
  assert.equal(opened.result.serverInfo.name, "gideondb");
  assert.equal(await mcp.handleLine(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })), null);
  const listed = JSON.parse((await mcp.handleLine(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }))) ?? "{}");
  const names = listed.result.tools.map((tool: { name: string }) => tool.name);
  assert.deepEqual(names, ["list_connections", "list_schemas", "list_tables", "read_query", "list_columns", "explain_query"]);
});

test("recusa SQL e devolve o erro da ferramenta", async () => {
  const mcp = server();
  await mcp.handleLine(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }));
  const refused = JSON.parse((await mcp.handleLine(JSON.stringify({
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: { name: "list_tables", arguments: { connectionId: "c1", sql: "select 1" } },
  }))) ?? "{}");
  assert.equal(refused.result.isError, true);
  assert.match(refused.result.content[0].text, /não executa SQL/);
  const called = JSON.parse((await mcp.handleLine(JSON.stringify({
    jsonrpc: "2.0",
    id: 4,
    method: "tools/call",
    params: { name: "list_connections" },
  }))) ?? "{}");
  assert.equal(called.result.content[0].text, "[{}]");
  const query = JSON.parse((await mcp.handleLine(JSON.stringify({
    jsonrpc: "2.0",
    id: 5,
    method: "tools/call",
    params: { name: "read_query", arguments: { connectionId: "c1", sql: "select 1" } },
  }))) ?? "{}");
  assert.equal(query.result.content[0].text, "resultado select 1");
  const plan = JSON.parse((await mcp.handleLine(JSON.stringify({
    jsonrpc: "2.0",
    id: 6,
    method: "tools/call",
    params: { name: "explain_query", arguments: { connectionId: "c1", sql: "EXPLAIN SELECT 1" } },
  }))) ?? "{}");
  assert.equal(plan.result.content[0].text, "plano EXPLAIN SELECT 1");
});
