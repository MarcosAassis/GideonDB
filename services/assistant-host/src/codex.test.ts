import assert from "node:assert/strict";
import test from "node:test";
import { ASSISTANT_LIMITS, type AssistantRequest } from "@gideondb/contracts";
import { buildCodexArgs, buildPrompt, codexEnvironment, mcpConfigFromEnvironment, validateRequest } from "./codex.js";

function request(patch: Partial<AssistantRequest> = {}): AssistantRequest {
  return {
    requestId: "request-01",
    messages: [{ role: "user", content: "Ajude com esta consulta." }],
    model: "auto",
    effort: "low",
    ...patch,
  };
}

test("monta o Codex em sandbox read-only e bloqueia shell e plugins remotos", () => {
  const args = buildCodexArgs(request());
  assert.deepEqual(args.slice(0, 7), ["exec", "--json", "--ephemeral", "--sandbox", "read-only", "--skip-git-repo-check", "--ignore-user-config"]);
  assert.ok(args.includes("features.shell_tool=false"));
  assert.ok(args.includes("features.remote_plugin=false"));
  assert.equal(args.at(-1), "-");
});

test("passa o modelo escolhido para o Codex", () => {
  const args = buildCodexArgs(request({ model: "gpt-6.2-sol" }));
  const modelIndex = args.indexOf("--model");
  assert.ok(modelIndex >= 0);
  assert.equal(args[modelIndex + 1], "gpt-6.2-sol");
});

test("passa o esforço de raciocínio escolhido para o Codex", () => {
  const args = buildCodexArgs(request({ effort: "xhigh" }));
  assert.ok(args.includes("model_reasoning_effort=xhigh"));
});

test("injeta somente o MCP local do GideonDB na sessão do Codex", () => {
  const mcp = mcpConfigFromEnvironment({ GIDEONDB_MCP_SERVER: "mcp.js", GIDEONDB_DATA_DIR: "dados" });
  assert.deepEqual(mcp?.env, { GIDEONDB_DATA_DIR: "dados" });
  const args = buildCodexArgs(request(), mcp);
  assert.ok(args.includes(`mcp_servers.gideondb.command=${JSON.stringify(process.execPath)}`));
  assert.ok(args.includes(`mcp_servers.gideondb.args=${JSON.stringify(["mcp.js"])}`));
  assert.ok(args.includes(`mcp_servers.gideondb.env.GIDEONDB_DATA_DIR=${JSON.stringify("dados")}`));
  assert.ok(args.includes("approvals_reviewer='auto_review'"));
});

test("remove chaves de API do ambiente do Codex", () => {
  const env = codexEnvironment({ OPENAI_API_KEY: "a", CODEX_API_KEY: "b", CODEX_ACCESS_TOKEN: "c", PATH: "x" });
  assert.equal(env.OPENAI_API_KEY, undefined);
  assert.equal(env.CODEX_API_KEY, undefined);
  assert.equal(env.CODEX_ACCESS_TOKEN, undefined);
  assert.equal(env.PATH, "x");
});

test("o prompt remove campos sensíveis do contexto", () => {
  const context = { connectionId: "c1", host: "interno", username: "user", sql: "select 1" } as unknown as AssistantRequest["context"];
  const prompt = buildPrompt(request({ context }));
  assert.match(prompt, /connectionId/);
  assert.match(prompt, /select 1/);
  assert.doesNotMatch(prompt, /"host"\s*:\s*"interno"|"username"\s*:\s*"user"/);
});

test("valida limites da sessão antes de iniciar o Codex", () => {
  assert.throws(() => validateRequest(request({ messages: [{ role: "user", content: "x".repeat(ASSISTANT_LIMITS.maxMessageChars + 1) }] })), /Mensagem/);
  assert.throws(() => validateRequest(request({ effort: "invalid" as never })), /esforço/);
  assert.throws(() => validateRequest(request({ requestId: "short" })), /Identificador/);
});
