import { createInterface } from "node:readline";
import { createRegistry } from "./adapters/registry.js";
import { dispatch, runsConcurrently } from "./rpc/dispatch.js";
import { formatLog } from "./safety/redact.js";

/**
 * Host de drivers. stdout carrega só o protocolo JSON, uma mensagem por linha.
 * Diagnóstico vai para stderr, já sem senha.
 */
const registry = createRegistry();
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });

let chain = Promise.resolve();
let output = Promise.resolve();

function writeLine(line: string): void {
  output = output.then(() => {
    process.stdout.write(`${line}\n`);
  });
}

function methodOf(line: string): string {
  try {
    const parsed = JSON.parse(line) as { method?: unknown };
    return typeof parsed.method === "string" ? parsed.method : "";
  } catch {
    return "";
  }
}

function fail(error: unknown): void {
  const message = error instanceof Error ? error.message : "Falha interna do host.";
  process.stderr.write(`${formatLog({ method: "dispatch", params: {}, message })}\n`);
  writeLine(JSON.stringify({ id: "", ok: false, error: { code: "DRIVER", message } }));
}

lines.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) {
    return;
  }
  if (runsConcurrently(methodOf(trimmed))) {
    void dispatch(registry, trimmed).then(writeLine).catch(fail);
    return;
  }
  chain = chain
    .then(async () => {
      writeLine(await dispatch(registry, trimmed));
    })
    .catch(fail);
});
