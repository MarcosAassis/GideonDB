import assert from "node:assert/strict";
import test from "node:test";
import { createRegistry } from "../adapters/registry.js";
import { READ_ONLY_SQL, TABLE_COLUMNS_SQL, VERSION_SQL, type QueryClient } from "../adapters/postgres.js";
import { dispatch, runsConcurrently } from "./dispatch.js";

const PASSWORD = "s3cret-horse-battery";

function fakeClient(options?: { failQuery?: Error }): QueryClient & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async connect() {
      calls.push("connect");
    },
    async query(sql: string) {
      calls.push(sql);
      if (options?.failQuery) {
        throw options.failQuery;
      }
      if (sql === VERSION_SQL) {
        return { rows: [{ version: "16.4" }] };
      }
      return { rows: [] };
    },
    async cancel() {
      calls.push("cancel");
    },
    async end() {
      calls.push("end");
    },
  };
}

test("consultas de abas diferentes não esperam uma à outra", () => {
  assert.equal(runsConcurrently("cancelQuery"), true);
  assert.equal(runsConcurrently("executeQuery"), true);
  assert.equal(runsConcurrently("fetchPage"), true);
  assert.equal(runsConcurrently("connect"), false);
});

test("responde ping", async () => {
  const response = JSON.parse(await dispatch(createRegistry(), JSON.stringify({ id: "1", method: "ping" })));
  assert.equal(response.ok, true);
  assert.deepEqual(response.result, { pong: true });
});

test("rejeita JSON inválido e método ausente", async () => {
  const invalid = JSON.parse(await dispatch(createRegistry(), "{"));
  assert.equal(invalid.ok, false);
  assert.equal(invalid.error.code, "INVALID_CONFIG");

  const missing = JSON.parse(await dispatch(createRegistry(), JSON.stringify({ id: "9" })));
  assert.equal(missing.id, "9");
  assert.equal(missing.ok, false);
});

test("Oracle sem configuração não ecoa a senha", async () => {
  const response = JSON.parse(
    await dispatch(
      createRegistry(),
      JSON.stringify({
        id: "ora",
        method: "testConnection",
        params: { engine: "oracle", config: { password: PASSWORD } },
      }),
    ),
  );
  assert.equal(response.ok, false);
  assert.equal(response.error.code, "INVALID_CONFIG");
  assert.equal(JSON.stringify(response).includes(PASSWORD), false);
});

test("PostgreSQL de teste usa o cliente injetado e encerra a sessão", async () => {
  const client = fakeClient();
  const registry = createRegistry(() => client);
  const response = JSON.parse(
    await dispatch(
      registry,
      JSON.stringify({
        id: "pg",
        method: "testConnection",
        params: {
          engine: "postgres",
          config: {
            host: "127.0.0.1",
            port: 5432,
            database: "app",
            username: "app",
            password: PASSWORD,
            sslMode: "disable",
            connectTimeoutMs: 5000,
            statementTimeoutMs: 5000,
            readOnly: true,
          },
        },
      }),
    ),
  );

  assert.equal(response.ok, true);
  assert.equal(response.result.serverVersion, "16.4");
  assert.equal(typeof response.result.latencyMs, "number");
  assert.deepEqual(client.calls, ["connect", "SET statement_timeout = 0", READ_ONLY_SQL, VERSION_SQL, "end"]);
  assert.equal(JSON.stringify(response).includes(PASSWORD), false);
});

test("executar no Oracle sem sessão não ecoa a instrução", async () => {
  const response = JSON.parse(
    await dispatch(
      createRegistry(),
      JSON.stringify({
        id: "run",
        method: "executeQuery",
        params: { engine: "oracle", connectionId: "c1", queryId: "q1", sql: PASSWORD, pageSize: 200 },
      }),
    ),
  );
  assert.equal(response.ok, false);
  assert.equal(response.error.code, "INVALID_CONFIG");
  assert.equal(JSON.stringify(response).includes(PASSWORD), false);
});

test("RPC de colunas valida o banco e envia os identificadores PostgreSQL como parâmetros", async () => {
  const client = fakeClient();
  const values: unknown[] = [];
  const registry = createRegistry(() => ({
    ...client,
    async query(sql, params) {
      if (sql !== TABLE_COLUMNS_SQL) return client.query(sql);
      values.push(params);
      return { rows: [{ column_name: "event_name" }] };
    },
  }));
  const request = async (method: string, params: Record<string, unknown>) => {
    return JSON.parse(await dispatch(registry, JSON.stringify({
      id: method, method, params: { engine: "postgres", connectionId: "c1", ...params },
    })));
  };
  assert.equal((await request("connect", {
    config: {
      host: "fixture.invalid", port: 5432, database: "fixture", username: "test",
      sslMode: "disable", connectTimeoutMs: 2000, statementTimeoutMs: 2000,
    },
  })).ok, true);
  const names = { schema: " log", table: "events' " };
  assert.deepEqual((await request("listTableColumns", { ...names, database: null })).result, ["event_name"]);
  for (const invalid of [{ ...names, database: "wrong" }, { ...names, table: "" }, { ...names, engine: "sqlserver" }]) {
    const response = await request("listTableColumns", invalid);
    assert.equal(response.error?.code, "INVALID_CONFIG");
  }
  assert.deepEqual(values, [[" log", "events' "]]);
});
