import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import test from "node:test";

test("protocolo JSON-lines responde ping, status e método desconhecido", async () => {
  const child = spawn(process.execPath, ["dist/index.js"], { stdio: ["pipe", "pipe", "pipe"] });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const responses: Array<Record<string, unknown>> = [];
  const read = async () => JSON.parse((await once(lines, "line"))[0] as string) as Record<string, unknown>;
  child.stdin.write(JSON.stringify({ id: "ping", method: "ping" }) + "\n");
  responses.push(await read());
  child.stdin.write(JSON.stringify({ id: "status", method: "status" }) + "\n");
  responses.push(await read());
  child.stdin.write(JSON.stringify({ id: "cancel", method: "cancel", params: { requestId: "phase2-01" } }) + "\n");
  responses.push(await read());
  child.stdin.write(JSON.stringify({ id: "bad", method: "unknown" }) + "\n");
  responses.push(await read());
  child.stdin.end();
  await once(child, "close");
  assert.equal((responses[0]?.result as { pong?: boolean }).pong, true);
  assert.equal((responses[1]?.result as { running?: boolean }).running, false);
  assert.equal((responses[2]?.result as { cancelled?: boolean }).cancelled, false);
  assert.equal((responses[3]?.ok), false);
});
