import assert from "node:assert/strict";
import test from "node:test";
import {
  CATALOG_SQL,
  createOracleAdapter,
  oracleConnectString,
  SYSTEM_CATALOG_SQL,
  TABLE_COLUMNS_SQL,
  VERSION_SQL,
  type OracleClient,
} from "./oracle.js";
import type { QueryResult } from "./rows.js";

const PASSWORD = "s3cret-horse-battery";

const baseConfig = {
  host: "10.0.0.8",
  port: 1521,
  username: "app",
  password: PASSWORD,
  connectionMode: "service" as const,
  serviceName: "ORCL",
  sid: "",
  schema: "",
  connectTimeoutMs: 5000,
  statementTimeoutMs: 5000,
  readOnly: false,
};

function fakeClient(): OracleClient & { calls: string[] } {
  const calls: string[] = [];
  const pending = [{ ID: 1 }, { ID: 2 }];
  return {
    calls,
    async connect() {
      calls.push("connect");
    },
    async query(sql: string) {
      calls.push(sql);
      if (sql === VERSION_SQL) {
        return { rows: [{ VERSION: "Oracle Database 19c" }] };
      }
      if (sql === CATALOG_SQL) {
        return { rows: [{ schema_name: "APP", table_name: "PEDIDOS" }] };
      }
      if (sql === SYSTEM_CATALOG_SQL) {
        return { rows: [{ schema_name: "SYS", table_name: "DUAL" }] };
      }
      return { rows: [], rowCount: 1 };
    },
    async openRows(sql: string) {
      calls.push(sql);
      return {
        async getRows(): Promise<QueryResult> {
          const row = pending.shift();
          return { rows: row ? [row] : [], fields: [{ name: "ID", dataType: "text" }] };
        },
        async close() {
          calls.push("close-rows");
        },
      };
    },
    async cancel() {
      calls.push("cancel");
    },
    async end() {
      calls.push("end");
    },
  };
}

test("consulta apenas as colunas da tabela indicada, usando binds Oracle", async () => {
  const client = fakeClient();
  const calls: unknown[] = [];
  const adapter = createOracleAdapter(() => ({
    ...client,
    async query(sql, values) {
      if (sql !== TABLE_COLUMNS_SQL) return client.query(sql);
      calls.push(values);
      return { rows: [{ column_name: "PEDIDO_ID" }, { column_name: "Data" }] };
    },
  }));
  await adapter.connect("c1", baseConfig);
  assert.deepEqual(await adapter.listTableColumns("c1", "APP", "Pedido's"), ["PEDIDO_ID", "Data"]);
  assert.deepEqual(calls, [["APP", "Pedido's"]]);
});

test("connect string usa service name ou SID", () => {
  assert.match(oracleConnectString(baseConfig), /SERVICE_NAME=ORCL/);
  assert.match(oracleConnectString({ ...baseConfig, connectionMode: "sid", sid: "XE" }), /SID=XE/);
});

test("host com parêntese é recusado", async () => {
  const adapter = createOracleAdapter(() => fakeClient());
  await assert.rejects(
    () => adapter.testConnection({ ...baseConfig, host: "db.example)" }),
    /parênteses/,
  );
});

test("teste do Oracle lê a versão e encerra", async () => {
  const client = fakeClient();
  const adapter = createOracleAdapter(() => client);
  const result = await adapter.testConnection(baseConfig);
  assert.equal(result.serverVersion, "Oracle Database 19c");
  assert.deepEqual(client.calls, ["connect", VERSION_SQL, "end"]);
});

test("schema da sessão é aplicado antes da versão", async () => {
  const client = fakeClient();
  const adapter = createOracleAdapter(() => client);
  await adapter.connect("c1", { ...baseConfig, schema: "APP" });
  assert.equal(client.calls[1], 'ALTER SESSION SET CURRENT_SCHEMA = "APP"');
});

test("somente leitura recusa DELETE", async () => {
  const client = fakeClient();
  const adapter = createOracleAdapter(() => client);
  await adapter.connect("c1", { ...baseConfig, readOnly: true });
  await assert.rejects(
    () => adapter.executeQuery("c1", "q1", "delete from pedidos", 200),
    /somente leitura/,
  );
});

test("SELECT pagina pelo result set", async () => {
  const adapter = createOracleAdapter(() => fakeClient());
  await adapter.connect("c1", baseConfig);
  const first = await adapter.executeQuery("c1", "q1", "select id from pedidos", 1);
  assert.equal(first.rows[0]?.[0], "1");
  assert.equal(first.done, false);
  const next = await adapter.fetchPage("c1", "q1", 1);
  assert.equal(next.rows[0]?.[0], "2");
  assert.equal(next.truncated, false);
  const last = await adapter.fetchPage("c1", "q1", 2);
  assert.equal(last.done, true);
  assert.equal(last.truncated, false);
});

test("catálogo marca SYS como sistema", async () => {
  const adapter = createOracleAdapter(() => fakeClient());
  await adapter.connect("c1", baseConfig);
  const catalog = await adapter.listCatalog("c1");
  assert.equal(catalog.schemas.find((schema) => schema.name === "APP")?.system, false);
  assert.equal(catalog.schemas.find((schema) => schema.name === "SYS")?.system, true);
});

test("NJS-533 pede o Instant Client sem devolver a senha", async () => {
  const adapter = createOracleAdapter(() => ({
    ...fakeClient(),
    async connect() {
      throw Object.assign(new Error("NJS-533: Native Network Encryption. Cause: ORA-12660"), { code: "NJS-533" });
    },
  }));
  await assert.rejects(
    () => adapter.testConnection(baseConfig),
    (error: unknown) => {
      const message = error instanceof Error ? error.message : "";
      assert.match(message, /Instant Client/);
      assert.equal(message.includes(PASSWORD), false);
      return true;
    },
  );
});

test("ORA-01435 fala do schema, não do usuário de login", async () => {
  const adapter = createOracleAdapter(() => ({
    ...fakeClient(),
    async connect() {},
    async query() {
      throw Object.assign(new Error("ORA-01435: user does not exist"), { code: "ORA-01435" });
    },
  }));
  await assert.rejects(
    () => adapter.testConnection({ ...baseConfig, schema: "public" }),
    /schema informado não existe/,
  );
});

test("erro de autenticação não devolve a senha", async () => {
  const adapter = createOracleAdapter(() => ({
    ...fakeClient(),
    async connect() {
      throw new Error(`ORA-01017 ${PASSWORD}`);
    },
  }));
  await assert.rejects(
    () => adapter.testConnection(baseConfig),
    (error: unknown) => {
      assert.match(error instanceof Error ? error.message : "", /recusados/);
      assert.equal(error instanceof Error && error.message.includes(PASSWORD), false);
      return true;
    },
  );
});
