import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { QueryPage } from "@gideondb/contracts";
import { createRegistry, type HostRegistry } from "../adapters/registry.js";
import type { SqlServerConfig } from "../adapters/parse.js";

const INITIAL_DATABASE = "gideondb_test";
const TAB_DATABASE = "gideondb_test_tab";
const session = { engine: "sqlserver", connectionId: "sqlserver-integration" } as const;
const options = {
  skip: process.env.GIDEONDB_SQLSERVER_TEST === "1"
    ? false
    : "SQL Server real desativado; defina GIDEONDB_SQLSERVER_TEST=1 para usar uma instância de teste local.",
  timeout: 25_000,
};

async function connect(t: TestContext, statementTimeoutMs: number): Promise<HostRegistry> {
  const port = Number(process.env.GIDEONDB_SQLSERVER_TEST_PORT);
  const password = process.env.GIDEONDB_SQLSERVER_TEST_PASSWORD;
  assert.ok(Number.isInteger(port) && port > 0 && port <= 65535, "Informe GIDEONDB_SQLSERVER_TEST_PORT (1–65535).");
  assert.ok(password && password.trim(), "Informe GIDEONDB_SQLSERVER_TEST_PASSWORD para o login de teste gideondb_test.");

  // Não usa perfis salvos, autenticação integrada nem endereços externos.
  const config: SqlServerConfig = {
    host: "127.0.0.1",
    port,
    database: INITIAL_DATABASE,
    username: "gideondb_test",
    password,
    authMode: "sql",
    encrypt: true,
    trustServerCertificate: true,
    connectTimeoutMs: 5_000,
    statementTimeoutMs,
    readOnly: true,
  };
  const registry = createRegistry();
  t.after(() => registry.call("disconnect", session));
  await registry.call("connect", { ...session, config });
  return registry;
}

async function execute(registry: HostRegistry, queryId: string, sql: string, database?: string): Promise<QueryPage> {
  return await registry.call("executeQuery", { ...session, queryId, sql, database, pageSize: 2 }) as QueryPage;
}

test("SQL Server real: preserva a instrução única e pagina o SELECT no banco da aba", options, async (t) => {
  const registry = await connect(t, 5_000);
  await assert.rejects(
    execute(registry, "multiple", "SELECT 1; SELECT 2;", TAB_DATABASE),
    { code: "INVALID_CONFIG", message: /uma instrução por vez/ },
  );
  // A rejeição deve acontecer antes de alterar o banco da sessão.
  const initial = await execute(registry, "initial", "SELECT DB_NAME() AS database_name;");
  assert.deepEqual(initial.rows, [[INITIAL_DATABASE]]);

  const queryId = "paged";
  const first = await execute(
    registry,
    queryId,
    `SELECT id, DB_NAME() AS database_name
     FROM (VALUES (3), (1), (2)) AS fixture(id)
     ORDER BY id;`,
    TAB_DATABASE,
  );
  assert.equal(first.queryId, queryId);
  assert.deepEqual(first.columns.map(({ name }) => name), ["id", "database_name"]);
  assert.deepEqual(first.rows, [["1", TAB_DATABASE], ["2", TAB_DATABASE]]);
  assert.equal(first.offset, 0);
  assert.equal(first.fetched, 2);
  assert.equal(first.rowCount, null);
  assert.equal(first.done, false);

  const second = await registry.call("fetchPage", { ...session, queryId, offset: first.fetched }) as QueryPage;
  assert.equal(second.queryId, queryId);
  assert.deepEqual(second.columns, first.columns);
  assert.deepEqual(second.rows, [["3", TAB_DATABASE]]);
  assert.equal(second.offset, 2);
  assert.equal(second.fetched, 3);
  assert.equal(second.rowCount, 3);
  assert.equal(second.done, true);
  assert.equal(second.truncated, false);
});

test("SQL Server real: consulta longa não é cortada e a sessão continua", options, async (t) => {
  const registry = await connect(t, 2_000);
  const slow = await execute(registry, "slow", "WAITFOR DELAY '00:00:02';");
  assert.equal(slow.done, true);
  const next = await execute(registry, "after-slow", "SELECT DB_NAME() AS database_name;");
  assert.deepEqual(next.rows, [[INITIAL_DATABASE]]);
  assert.equal(next.done, true);
});
