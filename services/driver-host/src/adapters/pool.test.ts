import assert from "node:assert/strict";
import test from "node:test";
import type { Catalog, QueryPage } from "@gideondb/contracts";
import { shareConnection } from "./pool.js";
import { DriverError, type SessionAdapter, type TestResult } from "./types.js";

const ready: TestResult = { serverVersion: "16.4", latencyMs: 1 };
const empty: Catalog = { schemas: [], truncated: false };

function page(queryId: string, done: boolean, label: string): QueryPage {
  return {
    queryId,
    columns: [{ name: "valor", dataType: "text" }],
    rows: [[label]],
    rowCount: 1,
    fetched: 1,
    pageSize: 1000,
    offset: 0,
    truncated: false,
    done,
    durationMs: 1,
    command: "SELECT",
  };
}

function fakeEngine() {
  let connects = 0;
  const shared = shareConnection("postgres", () => {
    let slotId = "";
    let open = false;
    let active: string | null = null;
    let label = "";
    const adapter: SessionAdapter = {
      engine: "postgres",
      async testConnection() {
        return ready;
      },
      async connect(id) {
        connects += 1;
        slotId = id;
        open = true;
        return ready;
      },
      async disconnect(id) {
        if (id === slotId) {
          open = false;
          active = null;
        }
      },
      listSessions() {
        return open ? [slotId] : [];
      },
      async executeQuery(id, queryId, sql) {
        assert.equal(id, slotId);
        assert.equal(active, null);
        active = queryId;
        label = sql;
        return page(queryId, sql.endsWith("fim"), label);
      },
      async fetchPage(id, queryId) {
        assert.equal(id, slotId);
        assert.equal(active, queryId);
        active = null;
        return page(queryId, true, label);
      },
      async cancelQuery(id, queryId) {
        assert.equal(id, slotId);
        assert.equal(active, queryId);
        active = null;
      },
      async listCatalog() {
        return empty;
      },
      async listTableColumns() {
        return ["id"];
      },
    };
    return adapter;
  });
  return { shared, connects: () => connects };
}

test("duas consultas abertas usam sessões diferentes e uma concluída reaproveita a sessão", async () => {
  const { shared, connects } = fakeEngine();
  await shared.connect("c1", {});
  assert.equal(connects(), 1);
  assert.deepEqual(shared.listSessions(), ["c1"]);

  const first = await shared.executeQuery("c1", "q1", "SELECT aberta", 1000);
  assert.equal(first.done, false);
  const second = await shared.executeQuery("c1", "q2", "SELECT outra", 1000);
  assert.equal(second.rows[0]?.[0], "SELECT outra");
  assert.equal(connects(), 2, "a consulta em andamento não pode ceder a sessão");

  const finished = await shared.fetchPage("c1", "q1", 0);
  assert.equal(finished.rows[0]?.[0], "SELECT aberta");
  await shared.executeQuery("c1", "q3", "SELECT fim", 1000);
  assert.equal(connects(), 2, "a sessão liberada atende a consulta seguinte");

  await shared.disconnect("c1");
  assert.deepEqual(shared.listSessions(), []);
});

test("o catálogo não ocupa a sessão de uma consulta aberta", async () => {
  const { shared, connects } = fakeEngine();
  await shared.connect("c1", {});
  await shared.executeQuery("c1", "q1", "SELECT aberta", 1000);
  assert.deepEqual(await shared.listTableColumns("c1", "public", "tabela"), ["id"]);
  assert.equal(connects(), 2);
});

test("sem sessão a consulta é recusada", async () => {
  const { shared } = fakeEngine();
  await assert.rejects(
    () => shared.executeQuery("ausente", "q1", "SELECT 1", 1000),
    (error: unknown) => error instanceof DriverError && error.code === "INVALID_CONFIG",
  );
});
