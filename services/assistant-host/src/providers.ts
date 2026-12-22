import type {
  AssistantAuthStatus,
  AssistantModelOption,
  AssistantProviderStatus,
  AssistantReasoningEffort,
} from "@gideondb/contracts";
import { CLAUDE_ISOLATION_ARGS, claudeCommand, claudeEnvironment } from "./claude.js";
import { asRecord, parseJson, probeCli } from "./cli.js";
import { codexCommand, codexEnvironment, EFFORTS, MODEL_PATTERN } from "./codex.js";

// Login e modelos são consultados em paralelo; o Tauri espera no máximo 20 segundos.
const PROBE_TIMEOUT_MS = 14_000;

function efforts(values: unknown[]): AssistantReasoningEffort[] {
  return values.filter((value): value is AssistantReasoningEffort => typeof value === "string" && EFFORTS.has(value));
}

function option(id: unknown, label: unknown, description: unknown, levels: unknown[]): AssistantModelOption[] {
  if (typeof id !== "string" || !MODEL_PATTERN.test(id)) return [];
  return [{
    id,
    label: typeof label === "string" && label ? label : id,
    description: typeof description === "string" ? description : "",
    efforts: efforts(levels),
  }];
}

/** Resposta de `model/list` do `codex app-server`. */
export function codexModels(line: string): AssistantModelOption[] {
  const data = asRecord(parseJson(line)?.result)?.data;
  if (!Array.isArray(data)) return [];
  return data.flatMap((entry) => {
    const model = asRecord(entry);
    if (!model || model.hidden === true) return [];
    const levels = Array.isArray(model.supportedReasoningEfforts) ? model.supportedReasoningEfforts : [];
    return option(model.model, model.displayName, model.description, levels.map((level) => asRecord(level)?.reasoningEffort));
  });
}

/** Resposta de `initialize` do Claude Code. "default" equivale ao modo automático. */
export function claudeModels(line: string): AssistantModelOption[] {
  const models = asRecord(asRecord(parseJson(line)?.response)?.response)?.models;
  if (!Array.isArray(models)) return [];
  return models.flatMap((entry) => {
    const model = asRecord(entry);
    if (!model || model.value === "default") return [];
    return option(model.value, model.displayName, model.description, Array.isArray(model.supportedEffortLevels) ? model.supportedEffortLevels : []);
  });
}

/** Só o estado do login sai daqui; a CLI também informa e-mail e organização. */
export function claudeLoggedIn(output: string): boolean {
  const status = parseJson(output);
  return status?.loggedIn === true && (status.authMethod === "claude.ai" || status.authMethod === "oauth_token");
}

async function codexStatus(): Promise<AssistantProviderStatus> {
  const base = { id: "codex" as const, name: "ChatGPT", models: [] };
  try {
    const env = codexEnvironment();
    const isModelList = (line: string) => parseJson(line)?.id === 2;
    const input = [
      { id: 1, method: "initialize", params: { clientInfo: { name: "gideondb", version: "1.0.0" } } },
      { method: "initialized" },
      { id: 2, method: "model/list", params: {} },
    ].map((message) => `${JSON.stringify(message)}\n`).join("");
    const [login, list] = await Promise.all([
      probeCli(codexCommand(["login", "status"]), env, { timeoutMs: PROBE_TIMEOUT_MS }),
      probeCli(codexCommand(["app-server"]), env, { input, timeoutMs: PROBE_TIMEOUT_MS, until: isModelList }),
    ]);
    const loggedIn = login.code === 0 && /logged in using chatgpt/i.test(`${login.stdout}\n${login.stderr}`);
    return {
      ...base,
      available: true,
      loggedIn,
      message: loggedIn ? "Conectado" : login.timedOut ? "A verificação do login expirou." : "Faça login no Codex CLI (codex login).",
      models: loggedIn ? codexModels(list.stdout.split(/\r?\n/).find(isModelList) ?? "") : [],
    };
  } catch (error) {
    return { ...base, available: false, loggedIn: false, message: error instanceof Error ? error.message : "Codex CLI não encontrado." };
  }
}

async function claudeStatus(): Promise<AssistantProviderStatus> {
  const base = { id: "claude" as const, name: "Claude", models: [] };
  try {
    const env = claudeEnvironment();
    const isModelList = (line: string) => parseJson(line)?.type === "control_response";
    const input = `${JSON.stringify({ type: "control_request", request_id: "models", request: { subtype: "initialize" } })}\n`;
    const [login, list] = await Promise.all([
      probeCli(claudeCommand(["auth", "status"]), env, { timeoutMs: PROBE_TIMEOUT_MS }),
      probeCli(claudeCommand([...CLAUDE_ISOLATION_ARGS, "--input-format", "stream-json"]), env, { input, timeoutMs: PROBE_TIMEOUT_MS, until: isModelList }),
    ]);
    const loggedIn = claudeLoggedIn(login.stdout);
    return {
      ...base,
      available: true,
      loggedIn,
      message: loggedIn ? "Conectado" : login.timedOut ? "A verificação do login expirou." : "Faça login no Claude Code (claude auth login).",
      models: loggedIn ? claudeModels(list.stdout.split(/\r?\n/).find(isModelList) ?? "") : [],
    };
  } catch (error) {
    return { ...base, available: false, loggedIn: false, message: error instanceof Error ? error.message : "Claude Code não encontrado." };
  }
}

let inFlight: Promise<AssistantAuthStatus> | null = null;

/** Descobre os serviços conectados e os modelos que cada conta oferece. */
export function authStatus(): Promise<AssistantAuthStatus> {
  inFlight ??= Promise.all([codexStatus(), claudeStatus()])
    .then((providers) => {
      const connected = providers.filter((provider) => provider.loggedIn);
      return {
        available: providers.some((provider) => provider.available),
        loggedIn: connected.length > 0,
        message: connected.length > 0
          ? `Conectado: ${connected.map((provider) => provider.name).join(" e ")}.`
          : `Nenhum serviço conectado. ${providers.map((provider) => `${provider.name}: ${provider.message}`).join(" ")}`,
        providers,
      };
    })
    .finally(() => { inFlight = null; });
  return inFlight;
}
