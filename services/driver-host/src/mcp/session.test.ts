import assert from "node:assert/strict";
import test from "node:test";
import type { HostRegistry } from "../adapters/registry.js";
import { AgentCatalog, publicConnection } from "./session.js";
import type { StoredConnection } from "./store.js";

function row(patch: Partial<StoredConnection> = {}): StoredConnection {
  return {
    id: "c1",
    name: "DW",
    engine: "postgres",
    host: "segredo.interno",
    port: 5432,
    databaseName: "app",
    schemaName: "public",
    serviceName: null,
    sid: null,
    connectionMode: null,
    username: "analista",
    sslMode: "disable",
    authMode: null,
    encrypt: false,
    trustServerCertificate: false,
    connectTimeoutSecs: 15,
    statementTimeoutSecs: 30,
    passwordStored: true,
    ...patch,
  };
}

test("lista só o que o agente pode ver e não executa SQL", async () => {
  const secret = "senha-super-secreta";
  const calls: Array<{ method: string; params: unknown }> = [];
  const granted = [row(), row({ id: "c2", name: "NBS", databaseName: "nbs" })];
  const store = {
    grantedConnections: () => granted.filter((item) => item.id === "c1"),
    requireGranted(id: string) {
      const found = granted.find((item) => item.id === id && id === "c1");
      if (!found) {
        throw new Error("Esta conexão não está liberada para o agente.");
      }
      return found;
    },
  };
  const registry: HostRegistry = {
    async call(method, params) {
      calls.push({ method, params });
      if (method === "connect") {
        return { serverVersion: "teste", latencyMs: 1 };
      }
      if (method === "listCatalog") {
        return { schemas: [{ name: "public", system: false, tables: ["pedidos"] }], truncated: false };
      }
      if (method === "listTableColumns") {
        return ["id", "nome"];
      }
      throw new Error(`método proibido: ${method}`);
    },
  };
  const catalog = new AgentCatalog(store, { read: () => secret }, registry);
  const listed = catalog.connections();
  assert.match(listed, /"name": "DW"/);
  assert.equal(listed.includes("segredo.interno"), false);
  assert.equal(listed.includes(secret), false);
  assert.equal(listed.includes("analista"), false);
  assert.equal(JSON.stringify(publicConnection(row())).includes("segredo.interno"), false);

  const tables = await catalog.tables("c1");
  assert.match(tables, /pedidos/);
  assert.equal(tables.includes(secret), false);
  assert.equal(tables.includes("segredo.interno"), false);
  await catalog.tables("c1", "public");
  const columns = await catalog.columns("c1", "public", "pedidos");
  assert.match(columns, /public\.pedidos/);
  assert.match(columns, /- nome/);
  assert.deepEqual(calls.map((call) => call.method), ["connect", "listCatalog", "listCatalog", "listTableColumns"]);
  const connect = calls[0]?.params as { config: { password: string; readOnly: boolean } };
  assert.equal(connect.config.password, secret);
  assert.equal(connect.config.readOnly, true);
  await assert.rejects(() => catalog.tables("c2"), /não está liberada/);
});

test("no SQL Server as colunas pedem o banco e a sessão é somente leitura", async () => {
  const calls: unknown[] = [];
  const saved = row({ engine: "sqlserver", authMode: "sql", databaseName: "DW" });
  const catalog = new AgentCatalog(
    {
      grantedConnections: () => [saved],
      requireGranted: () => saved,
    },
    { read: () => "segredo" },
    {
      async call(_method, params) {
        calls.push(params);
        return _method === "connect"
          ? { serverVersion: "teste", latencyMs: 1 }
          : ["id"];
      },
    },
  );
  await catalog.columns("c1", "dbo", "pedidos");
  const params = calls[1] as { database?: string };
  assert.equal(params.database, "DW");
});

test("executa select em leitura e não envia insert", async () => {
  const secret = "senha-super-secreta";
  const calls: string[] = [];
  const saved = row();
  const catalog = new AgentCatalog(
    { grantedConnections: () => [saved], requireGranted: () => saved },
    { read: () => secret },
    {
      async call(method, params) {
        calls.push(method);
        if (method === "connect") {
          return { serverVersion: "teste", latencyMs: 1 };
        }
        if (method === "executeQuery") {
          const request = params as { sql: string; pageSize: number };
          assert.equal(request.sql, "select id, nome from pedidos");
          assert.equal(request.pageSize, 1000);
          return {
            queryId: "q",
            columns: [{ name: "id", dataType: "int" }, { name: "nome", dataType: "text" }],
            rows: [["1", "Ana"]],
            rowCount: 1,
            fetched: 1,
            pageSize: 100,
            offset: 0,
            truncated: false,
            done: true,
            durationMs: 4,
            command: "SELECT",
          };
        }
        throw new Error(`método proibido: ${method}`);
      },
    },
  );
  const text = await catalog.query("c1", "select id, nome from pedidos");
  assert.match(text, /Ana/);
  assert.equal(text.includes(secret), false);
  assert.equal(text.includes("segredo.interno"), false);
  await assert.rejects(() => catalog.query("c1", "delete from pedidos"), /consulta de leitura/);
  assert.deepEqual(calls, ["connect", "executeQuery"]);
});

test("junta todas as páginas até o fim do resultado", async () => {
  const saved = row();
  const catalog = new AgentCatalog(
    { grantedConnections: () => [saved], requireGranted: () => saved },
    { read: () => "segredo" },
    {
      async call(method, params) {
        if (method === "connect") {
          return { serverVersion: "teste", latencyMs: 1 };
        }
        const request = params as { offset?: number };
        if (method === "executeQuery") {
          return page(["1"], false, 1);
        }
        assert.equal(method, "fetchPage");
        assert.equal(request.offset, 1);
        return page(["2"], true, 2);
      },
    },
  );
  const text = await catalog.query("c1", "select id from pedidos");
  assert.match(text, /2 linhas/);
  assert.match(text, /^1$/m);
  assert.match(text, /^2$/m);
  assert.equal(text.includes("limite"), false);

  function page(rows: string[], done: boolean, fetched: number) {
    return {
      queryId: "q",
      columns: [{ name: "id", dataType: "int" }],
      rows: rows.map((value) => [value]),
      rowCount: done ? fetched : null,
      fetched,
      pageSize: 1000,
      offset: done ? 1 : 0,
      truncated: false,
      done,
      durationMs: 4,
      command: "SELECT",
    };
  }
});

test("gera plano somente leitura para PostgreSQL e MySQL", async () => {
  for (const engine of ["postgres", "mysql"] as const) {
    const calls: Array<{ method: string; params: unknown }> = [];
    const saved = row({ engine });
    const catalog = new AgentCatalog(
      { grantedConnections: () => [saved], requireGranted: () => saved },
      { read: () => "segredo" },
      {
        async call(method, params) {
          calls.push({ method, params });
          if (method === "connect") return { serverVersion: "teste", latencyMs: 1 };
          if (method === "executeQuery") {
            return {
              queryId: "q",
              columns: [{ name: "QUERY PLAN", dataType: "text" }],
              rows: [["Index Scan"]],
              rowCount: 1,
              fetched: 1,
              pageSize: 1000,
              offset: 0,
              truncated: false,
              done: true,
              durationMs: 4,
              command: "EXPLAIN",
            };
          }
          throw new Error(`método proibido: ${method}`);
        },
      },
    );
    const text = await catalog.explain("c1", "EXPLAIN SELECT 1");
    assert.match(text, /Index Scan/);
    const request = calls[1]?.params as { sql: string };
    assert.equal(request.sql, "EXPLAIN SELECT 1");
  }
});

test("não habilita plano automático para Oracle e SQL Server", async () => {
  for (const engine of ["oracle", "sqlserver"] as const) {
    const saved = row({ engine });
    const catalog = new AgentCatalog(
      { grantedConnections: () => [saved], requireGranted: () => saved },
      { read: () => "segredo" },
      { async call() { throw new Error("não deveria abrir sessão"); } },
    );
    await assert.rejects(
      () => catalog.explain("c1", "EXPLAIN SELECT 1"),
      /somente para PostgreSQL e MySQL/,
    );
  }
});
