import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const script = fileURLToPath(new URL("./editor.mjs", import.meta.url));

function seed(directory) {
  const db = new DatabaseSync(path.join(directory, "gideondb.sqlite"));
  db.exec(`
    CREATE TABLE connections (
      id TEXT PRIMARY KEY,
      name TEXT,
      engine TEXT,
      host TEXT,
      port INTEGER,
      database_name TEXT,
      schema_name TEXT,
      service_name TEXT,
      sid TEXT,
      connection_mode TEXT,
      username TEXT,
      ssl_mode TEXT,
      auth_mode TEXT,
      encrypt INTEGER,
      trust_server_certificate INTEGER,
      read_only INTEGER,
      connect_timeout_secs INTEGER,
      statement_timeout_secs INTEGER,
      password_stored INTEGER
    )
  `);
  const insert = db.prepare(`
    INSERT INTO connections (
      id, name, engine, host, port, database_name, schema_name, service_name, sid,
      connection_mode, username, ssl_mode, auth_mode, encrypt, trust_server_certificate,
      read_only, connect_timeout_secs, statement_timeout_secs, password_stored
    ) VALUES (?, ?, 'postgres', 'localhost', 5432, 'app', 'public', NULL, NULL, NULL, 'ana', 'disable', 'sql', 0, 0, ?, 15, 30, 0)
  `);
  insert.run("escrita", "Escrita", 0);
  insert.run("leitura", "Leitura", 1);
  db.close();
}

function start(directory) {
  const child = spawn(process.execPath, [script], {
    env: {
      ...process.env,
      GIDEONDB_DATA_DIR: directory,
      GIDEONDB_HOST_ROOT: path.join(repo, "services", "driver-host"),
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let buffer = "";
  let failed = "";
  const waiters = new Map();
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    failed += chunk;
  });
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let index = buffer.indexOf("\n");
    while (index >= 0) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      const message = JSON.parse(line);
      waiters.get(message.id)?.(message);
      waiters.delete(message.id);
      index = buffer.indexOf("\n");
    }
  });
  let sequence = 0;
  return {
    child,
    failed: () => failed,
    call(method, params) {
      const id = String(++sequence);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`sem resposta de ${method}`)), 10_000);
        waiters.set(id, (message) => {
          clearTimeout(timer);
          resolve(message);
        });
        child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
      });
    },
  };
}

test("a ponte lista conexões salvas e confirma gravação sem abrir o banco", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "gideondb-vscode-"));
  seed(directory);
  const bridge = start(directory);
  try {
    const ping = await bridge.call("ping", {});
    assert.equal(ping.ok, true);
    assert.equal(ping.result.pong, true);

    const listed = await bridge.call("listConnections", {});
    assert.equal(listed.ok, true);
    assert.deepEqual(listed.result.map((row) => [row.name, row.readOnly, row.database]), [
      ["Escrita", false, "app"],
      ["Leitura", true, "app"],
    ]);
    assert.equal("password" in listed.result[0], false);

    const confirm = await bridge.call("execute", { id: "escrita", sql: "DELETE FROM contas" });
    assert.equal(confirm.ok, true);
    assert.deepEqual(confirm.result, { needsConfirm: true, keyword: "DELETE" });

    const blocked = await bridge.call("execute", { id: "leitura", sql: "DELETE FROM contas" });
    assert.equal(blocked.ok, false);
    assert.match(blocked.error.message, /somente leitura/);

    const missing = await bridge.call("execute", { id: "escrita", sql: "SELECT 1", database: "app" });
    assert.equal(missing.ok, false);
    assert.match(missing.error.message, /senha/);

    const local = {
      id: "ext-local",
      name: "Local",
      engine: "postgres",
      host: "127.0.0.1",
      port: 5432,
      databaseName: "app",
      username: "ana",
      readOnly: false,
      authMode: "sql",
    };
    const localConfirm = await bridge.call("execute", { connection: local, password: "segredo", sql: "DELETE FROM contas" });
    assert.equal(localConfirm.ok, true);
    assert.deepEqual(localConfirm.result, { needsConfirm: true, keyword: "DELETE" });
    const localPassword = await bridge.call("execute", { connection: local, password: "", sql: "SELECT 1" });
    assert.equal(localPassword.ok, false);
    assert.match(localPassword.error.message, /Informe a senha/);
  } finally {
    bridge.child.kill();
    await rm(directory, { recursive: true, force: true });
  }
});
