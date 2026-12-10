import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import type { Catalog, QueryPage, TestConnectionResult } from "@gideondb/contracts";
import { createRegistry } from "../adapters/registry.js";

const enabled = process.env.GIDEONDB_MYSQL_TEST === "1";
const config = {
  host: "127.0.0.1",
  port: Number(process.env.GIDEONDB_MYSQL_TEST_PORT ?? 3306),
  database: "gideondb_mysql_test",
  username: "gideondb_test",
  password: process.env.GIDEONDB_MYSQL_TEST_PASSWORD,
  // A instância descartável usa o certificado autogerado do MySQL.
  sslMode: "require",
  connectTimeoutMs: 5_000,
  statementTimeoutMs: 5_000,
};

test("MySQL local: sessão, catálogo, páginas, somente leitura, cancelamento e consulta longa", {
  skip: !enabled && "Defina GIDEONDB_MYSQL_TEST=1 para testar com MySQL local descartável.",
  timeout: 25_000,
}, async (t) => {
  assert.ok(config.password, "Defina GIDEONDB_MYSQL_TEST_PASSWORD.");
  const registry = createRegistry();
  const call = (method: string, params = {}) => registry.call(method, { engine: "mysql", connectionId: "main", ...params });
  const execute = (queryId: string, sql: string, pageSize = 2, connectionId = "main") =>
    call("executeQuery", { queryId, sql, pageSize, connectionId }) as Promise<QueryPage>;
  const table = `pedidos_${randomUUID().replaceAll("-", "")}`;
  const quoted = `\`${table}\``;

  const version = await call("testConnection", { config: { ...config, database: "" } }) as TestConnectionResult;
  assert.match(version.serverVersion, /\d+\.\d+/);
  assert.deepEqual(await call("listSessions"), { connectionIds: [] });
  await assert.rejects(call("testConnection", { config: { ...config, password: `${config.password}-inválida` } }), { code: "AUTH" });
  await call("connect", { config });
  t.after(async () => {
    try {
      await execute("cleanup", `DROP TABLE IF EXISTS ${quoted}`);
    } finally {
      for (const connectionId of ["main", "read-only", "long"]) {
        await call("disconnect", { connectionId });
      }
    }
  });
  assert.deepEqual(await call("listSessions"), { connectionIds: ["main"] });

  await execute("create", `CREATE TABLE ${quoted} (id BIGINT, \`total; bruto\` DECIMAL(20,2))`);
  const insert = await execute("insert", `INSERT INTO ${quoted} VALUES (9007199254740993, 10.50), (2, NULL), (3, 9.99)`);
  assert.equal(insert.rowCount, 3);
  const catalog = await call("listCatalog") as Catalog;
  assert.ok(catalog.schemas.some((schema) => schema.name === config.database && schema.tables.includes(table)));
  assert.deepEqual(await call("listTableColumns", { schema: config.database, table }), ["id", "total; bruto"]);
  assert.deepEqual(await call("listTableColumns", { schema: config.database, table: `${table}' OR 1=1 --` }), []);

  const first = await execute("select", `# MySQL\nSELECT id AS n, \`total; bruto\` AS n FROM ${quoted} ORDER BY id; # comentário`);
  assert.deepEqual(first.columns.map(({ name }) => name), ["n", "n"]);
  assert.deepEqual(first.rows, [["2", null], ["3", "9.99"]]);
  assert.equal(first.done, false);
  const second = await call("fetchPage", { queryId: "select", offset: first.fetched }) as QueryPage;
  assert.deepEqual(second.rows, [["9007199254740993", "10.50"]]);
  assert.equal(second.done, true);
  await assert.rejects(execute("many", "SELECT 1; SELECT 2"), { code: "INVALID_CONFIG" });
  await assert.rejects(execute("conditional", "/*!80000 SELECT 1 */"), { code: "INVALID_CONFIG" });

  const limited = await execute("large", `
    WITH d AS (SELECT 0 AS n UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4
      UNION ALL SELECT 5 UNION ALL SELECT 6 UNION ALL SELECT 7 UNION ALL SELECT 8 UNION ALL SELECT 9)
    SELECT 1 FROM d a CROSS JOIN d b CROSS JOIN d c CROSS JOIN d e CROSS JOIN d f LIMIT 10001
  `);
  assert.equal(limited.truncated, true);
  assert.equal(limited.rowCount, 10_000);

  await call("connect", { connectionId: "read-only", config: { ...config, readOnly: true } });
  await execute("use", "USE `gideondb_mysql_test`", 2, "read-only");
  await assert.rejects(execute("mutation", `DELETE FROM ${quoted}`, 2, "read-only"), { code: "INVALID_CONFIG" });
  await assert.rejects(execute("cte-write", `WITH c AS (SELECT 2 AS n) UPDATE ${quoted} SET id = 4 WHERE id IN (SELECT n FROM c)`, 2, "read-only"), { code: "INVALID_CONFIG" });
  assert.deepEqual((await execute("read", "SELECT 1", 2, "read-only")).rows, [["1"]]);

  const sleeping = execute("sleep", "SELECT SLEEP(4)");
  const cancelled = assert.rejects(sleeping, { code: "CANCELLED" });
  await delay(100);
  const pendingCatalog = call("listCatalog") as Promise<Catalog>;
  await assert.rejects(execute("parallel", "SELECT 12"), { code: "INVALID_CONFIG" });
  await call("cancelQuery", { queryId: "sleep" });
  await cancelled;
  assert.ok((await pendingCatalog).schemas.some((schema) => schema.name === config.database));
  assert.deepEqual((await execute("after", "SELECT 42")).rows, [["42"]]);

  const catalogBeforeQuery = call("listCatalog") as Promise<Catalog>;
  const queued = assert.rejects(execute("queued", "SELECT SLEEP(4)"), { code: "CANCELLED" });
  await call("cancelQuery", { queryId: "queued" });
  await queued;
  assert.ok((await catalogBeforeQuery).schemas.some((schema) => schema.name === config.database));
  assert.deepEqual((await execute("after-queued", "SELECT 42")).rows, [["42"]]);

  await call("connect", { connectionId: "long", config: { ...config, statementTimeoutMs: 350 } });
  assert.deepEqual((await execute("slow", "SELECT SLEEP(1)", 2, "long")).rows, [["0"]]);
  assert.deepEqual(await call("listSessions"), { connectionIds: ["main", "read-only", "long"] });
});
