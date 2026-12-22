import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  ASSISTANT_LIMITS,
  ASSISTANT_TOOL_POLICY,
  type AssistantRequest,
  type AssistantToolCall,
  type AssistantToolName,
} from "@gideondb/contracts";
import { asRecord, findExecutable, type CliCommand } from "./cli.js";
import type { CodexMcpConfig } from "./codex.js";

const TOOL_PREFIX = "mcp__gideondb__";
const TOOL_NAMES = new Set<string>(ASSISTANT_TOOL_POLICY.map((tool) => tool.name));

/** Usa somente o login salvo da conta Claude, nunca chaves de API ou outro endpoint. */
export function claudeEnvironment(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const environment = { ...source };
  for (const name of [
    "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL",
    "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY",
  ]) {
    delete environment[name];
  }
  environment.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";
  return environment;
}

export function claudeCommand(args: string[]): CliCommand {
  const executable = findExecutable("claude");
  if (!executable) {
    throw new Error("Claude Code não encontrado.");
  }
  if (process.platform === "win32" && !/\.exe$/i.test(executable)) {
    // O npm instala um atalho de shell; chama o programa real para preservar os argumentos.
    const root = join(dirname(executable), "node_modules", "@anthropic-ai", "claude-code");
    const native = join(root, "bin", "claude.exe");
    if (existsSync(native)) return { program: native, args };
    const script = join(root, "cli.js");
    if (existsSync(script)) return { program: process.execPath, args: [script, ...args] };
    throw new Error("Não foi possível localizar o programa do Claude Code. Reinstale-o.");
  }
  return { program: executable, args };
}

/** Sem ferramentas nativas, configurações pessoais, hooks ou outros servidores MCP. */
export const CLAUDE_ISOLATION_ARGS = [
  "--print", "--verbose", "--output-format", "stream-json", "--no-session-persistence",
  "--tools", "", "--setting-sources", "", "--disable-slash-commands",
  "--strict-mcp-config", "--permission-mode", "dontAsk",
] as const;

export function buildClaudeArgs(
  request: Pick<AssistantRequest, "model" | "effort">,
  instructions: string,
  mcp: CodexMcpConfig | null,
): string[] {
  const args = [...CLAUDE_ISOLATION_ARGS, "--system-prompt", instructions, "--effort", request.effort];
  if (request.model !== "auto") {
    args.push("--model", request.model);
  }
  if (mcp) {
    const server = {
      type: "stdio",
      command: mcp.command,
      args: mcp.args,
      env: mcp.env,
      timeout: ASSISTANT_LIMITS.toolTimeoutMs,
      alwaysLoad: true,
    };
    args.push(
      "--mcp-config", JSON.stringify({ mcpServers: { [mcp.name]: server } }),
      "--allowedTools", [...TOOL_NAMES].map((name) => `${TOOL_PREFIX}${name}`).join(","),
    );
  }
  return args;
}

export interface ClaudeUpdate {
  texts: string[];
  calls: AssistantToolCall[];
  results: Array<{ callId: string; text: string; isError: boolean }>;
  final: { text: string; isError: boolean } | null;
}

export function readClaudeEvent(event: Record<string, unknown>): ClaudeUpdate {
  const update: ClaudeUpdate = { texts: [], calls: [], results: [], final: null };
  if (event.type === "result") {
    const errors = Array.isArray(event.errors) ? event.errors.filter((item) => typeof item === "string").join("\n") : "";
    update.final = {
      text: typeof event.result === "string" ? event.result.trim() : errors,
      isError: event.is_error === true || (typeof event.subtype === "string" && event.subtype !== "success"),
    };
    return update;
  }
  const content = asRecord(event.message)?.content;
  if (!Array.isArray(content)) return update;
  for (const entry of content) {
    const block = asRecord(entry);
    if (!block) continue;
    if (event.type === "assistant" && block.type === "text" && typeof block.text === "string" && block.text.trim()) {
      update.texts.push(block.text);
    }
    if (event.type === "assistant" && block.type === "tool_use" && typeof block.name === "string" && block.name.startsWith(TOOL_PREFIX)) {
      const name = block.name.slice(TOOL_PREFIX.length);
      if (TOOL_NAMES.has(name)) {
        update.calls.push({
          id: typeof block.id === "string" ? block.id : `tool-${name}`,
          name: name as AssistantToolName,
          arguments: asRecord(block.input) ?? {},
        });
      }
    }
    if (event.type === "user" && block.type === "tool_result" && typeof block.tool_use_id === "string") {
      const text = typeof block.content === "string"
        ? block.content
        : Array.isArray(block.content)
          ? block.content.flatMap((part) => {
              const value = asRecord(part)?.text;
              return typeof value === "string" ? [value] : [];
            }).join("\n")
          : "";
      update.results.push({ callId: block.tool_use_id, text, isError: block.is_error === true });
    }
  }
  return update;
}
