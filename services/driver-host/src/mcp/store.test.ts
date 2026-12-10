import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { publicConnection } from "./session.js";
import { SqliteStore } from "./store.js";

const sqlite = (process as NodeJS.Process & { getBuiltinModule?: (id: string) => { DatabaseSync?: new (file: string) => { exec(sql: string): void; close(): void } } }).getBuiltinModule?.("node:sqlite");

test("lê somente as conexões liberadas", { skip: !sqlite?.DatabaseSync }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "gideon-mcp-"));
  const database = new sqlite!.DatabaseSync!(path.join(dir, "gideondb.sqlite"));
  database.exec(`
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE connections (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, engine TEXT NOT NULL, host TEXT NOT NULL, port INTEGER NOT NULL,
      database_name TEXT, schema_name TEXT, service_name TEXT, sid TEXT, connection_mode TEXT,
      username TEXT NOT NULL, ssl_mode TEXT, auth_mode TEXT, encrypt INTEGER NOT NULL,
      trust_server_certificate INTEGER NOT NULL, connect_timeout_secs INTEGER NOT NULL,
      statement_timeout_secs INTEGER NOT NULL, password_stored INTEGER NOT NULL
    );
    INSERT INTO settings VALUES ('mcp_connection_ids', '["c1"]');
    INSERT INTO connections VALUES (
      'c1', 'DW', 'postgres', 'segredo.interno', 5432, 'app', 'public', NULL, NULL, NULL,
      'analista', 'disable', NULL, 0, 0, 15, 30, 1
    );
    INSERT INTO connections VALUES (
      'c2', 'NBS', 'postgres', 'outro.interno', 5432, 'nbs', 'public', NULL, NULL, NULL,
      'analista', 'disable', NULL, 0, 0, 15, 30, 1
    );
  `);
  database.close();

  const store = new SqliteStore(dir);
  const rows = store.grantedConnections();
  assert.deepEqual(rows.map((row) => row.id), ["c1"]);
  assert.equal(rows[0]?.host, "segredo.interno");
  const visible = JSON.stringify(rows.map(publicConnection));
  assert.equal(visible.includes("segredo.interno"), false);
  assert.equal(visible.includes("analista"), false);
  assert.throws(() => store.requireGranted("c2"), /não está liberada/);
  await rm(dir, { recursive: true, force: true });
});
