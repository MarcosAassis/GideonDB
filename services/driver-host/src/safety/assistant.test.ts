import assert from "node:assert/strict";
import test from "node:test";
import { DriverError } from "../adapters/types.js";
import { assistantTool, redactAssistantText, redactAssistantValue, safeAssistantExplain } from "./assistant.js";

test("a política da assistente aceita apenas ferramentas previstas", () => {
  assert.equal(assistantTool("read_query"), "read_query");
  assert.equal(assistantTool("explain_query"), "explain_query");
  assert.throws(() => assistantTool("execute_sql"), (error: unknown) => {
    assert.ok(error instanceof DriverError);
    assert.match(error.message, /ferramentas de leitura/);
    return true;
  });
});

test("remove campos de conexão e credencial do contexto do modelo", () => {
  const safe = redactAssistantValue({
    connectionId: "c1",
    connectionName: "DW",
    host: "servidor.interno",
    port: 5432,
    username: "analista",
    nested: { password: "senha", token: "token" },
    sql: "select 1",
  }) as Record<string, unknown>;
  assert.deepEqual(safe, {
    connectionId: "c1",
    connectionName: "DW",
    nested: {},
    sql: "select 1",
  });
});

test("remove segredos conhecidos de mensagens e valida o plano seguro", () => {
  assert.equal(redactAssistantText("falha senha=abc e token=xyz", ["abc", "xyz"]), "falha senha=*** e token=***");
  assert.equal(safeAssistantExplain("explain select 1"), "explain select 1");
  assert.throws(() => safeAssistantExplain("explain analyze select 1"), /ANALYZE/);
});
