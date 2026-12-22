import assert from "node:assert/strict";
import test from "node:test";
import { buildClaudeArgs, claudeEnvironment, readClaudeEvent } from "./claude.js";
import { validateRequest } from "./codex.js";
import { claudeLoggedIn, claudeModels, codexModels } from "./providers.js";

test("isola o Claude e libera somente as ferramentas do GideonDB", () => {
  const mcp = { name: "gideondb" as const, command: "node", args: ["mcp.js"], env: { GIDEONDB_DATA_DIR: "dados" } };
  const args = buildClaudeArgs({ model: "opus", effort: "high" }, "regras", mcp);
  assert.equal(args[args.indexOf("--tools") + 1], "");
  assert.equal(args[args.indexOf("--setting-sources") + 1], "");
  assert.equal(args[args.indexOf("--permission-mode") + 1], "dontAsk");
  assert.ok(args.includes("--strict-mcp-config"));
  assert.equal(args[args.indexOf("--model") + 1], "opus");
  assert.equal(args[args.indexOf("--effort") + 1], "high");
  assert.deepEqual(Object.keys(JSON.parse(args[args.indexOf("--mcp-config") + 1] ?? "").mcpServers), ["gideondb"]);
  assert.ok((args[args.indexOf("--allowedTools") + 1] ?? "").split(",").every((name) => name.startsWith("mcp__gideondb__")));
  assert.ok(!buildClaudeArgs({ model: "auto", effort: "low" }, "regras", null).includes("--model"));
});

test("remove chaves de API e endpoints alternativos do ambiente do Claude", () => {
  const env = claudeEnvironment({ ANTHROPIC_API_KEY: "a", ANTHROPIC_BASE_URL: "b", PATH: "x" });
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
  assert.equal(env.ANTHROPIC_BASE_URL, undefined);
  assert.equal(env.PATH, "x");
});

test("lê texto, ferramentas e resultado do fluxo do Claude", () => {
  const started = readClaudeEvent({ type: "assistant", message: { content: [
    { type: "text", text: "Vou verificar." },
    { type: "tool_use", id: "t1", name: "mcp__gideondb__list_tables", input: { schema: "public" } },
    { type: "tool_use", id: "t2", name: "Bash", input: {} },
  ] } });
  assert.deepEqual(started.texts, ["Vou verificar."]);
  assert.deepEqual(started.calls, [{ id: "t1", name: "list_tables", arguments: { schema: "public" } }]);
  const finished = readClaudeEvent({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: "ok" }] }] } });
  assert.deepEqual(finished.results, [{ callId: "t1", text: "ok", isError: false }]);
  assert.deepEqual(readClaudeEvent({ type: "result", subtype: "success", result: "fim" }).final, { text: "fim", isError: false });
  assert.equal(readClaudeEvent({ type: "result", subtype: "success", is_error: true, result: "falha" }).final?.isError, true);
});

test("descobre os modelos informados por cada serviço", () => {
  const claude = claudeModels(JSON.stringify({ type: "control_response", response: { response: { models: [
    { value: "default", displayName: "Default" },
    { value: "opus", displayName: "Opus", supportedEffortLevels: ["low", "max"] },
    { value: "antigo", displayName: "Antigo" },
  ] } } }));
  assert.deepEqual(claude.map(({ id, efforts }) => ({ id, efforts })), [{ id: "opus", efforts: ["low", "max"] }, { id: "antigo", efforts: [] }]);
  const codex = codexModels(JSON.stringify({ id: 2, result: { data: [
    { model: "gpt-a", displayName: "GPT A", supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "ultra" }] },
    { model: "gpt-b", hidden: true },
  ] } }));
  assert.deepEqual(codex, [{ id: "gpt-a", label: "GPT A", description: "", efforts: ["low"] }]);
  assert.deepEqual(claudeModels("inválido"), []);
});

test("aceita somente login por conta Claude", () => {
  assert.equal(claudeLoggedIn('{"loggedIn":true,"authMethod":"claude.ai"}'), true);
  assert.equal(claudeLoggedIn('{"loggedIn":true,"authMethod":"api_key"}'), false);
  assert.equal(claudeLoggedIn("erro"), false);
});

test("valida o provedor do pedido", () => {
  const request = { requestId: "request-01", messages: [{ role: "user", content: "sql" }], model: "auto", effort: "low" };
  assert.doesNotThrow(() => validateRequest({ ...request, provider: "claude" }));
  assert.doesNotThrow(() => validateRequest(request));
  assert.throws(() => validateRequest({ ...request, provider: "outro" }), /Serviço/);
});
