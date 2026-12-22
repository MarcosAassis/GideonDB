import { createInterface } from "node:readline";
import { AssistantHostError, CodexRunner, type CodexResult } from "./codex.js";
import { authStatus } from "./providers.js";
import type { AssistantEvent, AssistantRequest } from "@gideondb/contracts";

const runner = new CodexRunner();
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity, terminal: false });
let output = Promise.resolve();

function send(value: unknown): Promise<void> {
  const line = JSON.stringify(value);
  output = output.then(() => {
    process.stdout.write(`${line}\n`);
  });
  return output;
}

async function dispatch(message: Record<string, unknown>): Promise<void> {
  const id = typeof message.id === "string" ? message.id : "";
  const method = typeof message.method === "string" ? message.method : "";
  try {
    if (method === "ping") {
      await send({ id, ok: true, result: { pong: true } });
      return;
    }
    if (method === "auth_status") {
      await send({ id, ok: true, result: await authStatus() });
      return;
    }
    if (method === "status") {
      await send({ id, ok: true, result: runner.status() });
      return;
    }
    if (method === "cancel") {
      const requestId = (message.params as { requestId?: unknown } | undefined)?.requestId;
      if (typeof requestId !== "string") throw new AssistantHostError("INVALID_REQUEST", "Identificador da assistente ausente.", false);
      await send({ id, ok: true, result: { cancelled: await runner.cancel(requestId) } });
      return;
    }
    if (method === "shutdown") {
      await runner.shutdown();
      await send({ id, ok: true, result: { stopped: true } });
      process.exitCode = 0;
      setImmediate(() => process.exit(0));
      return;
    }
    if (method === "run") {
      const request = (message.params as { request?: unknown } | undefined)?.request as AssistantRequest;
      const result = await runner.run(request, (event: AssistantEvent) => {
        void send({ event });
      });
      await send({ id, ok: true, result: result as CodexResult });
      return;
    }
    throw new AssistantHostError("INVALID_REQUEST", "Método da assistente desconhecido.", false);
  } catch (error) {
    const normalized = error instanceof AssistantHostError
      ? error
      : new AssistantHostError("INTERNAL", error instanceof Error ? error.message : "Falha interna da assistente.", false);
    await send({ id, ok: false, error: { code: normalized.code, message: normalized.message, retryable: normalized.retryable } });
  }
}

for await (const line of lines) {
  const trimmed = line.trim();
  if (!trimmed) continue;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Pedido inválido.");
    void dispatch(parsed as Record<string, unknown>);
  } catch (error) {
    void send({ id: "", ok: false, error: { code: "INVALID_REQUEST", message: error instanceof Error ? error.message : "JSON inválido.", retryable: false } });
  }
}

await runner.shutdown();
