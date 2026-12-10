import assert from "node:assert/strict";
import test from "node:test";
import type { PostgresConfig } from "./parse.js";
import { DriverError } from "./types.js";
import {
  createPostgresAdapter,
  DISABLE_STATEMENT_TIMEOUT_SQL,
  postgresClientConfig,
  READ_ONLY_SQL,
  VERSION_SQL,
  type QueryClient,
} from "./postgres.js";

const PASSWORD = "s3cret-horse-battery";

const baseConfig = {
  host: "127.0.0.1",
  port: 5432,
  database: "app",
  username: "app",
  password: PASSWORD,
  sslMode: "disable",
  connectTimeoutMs: 5000,
  statementTimeoutMs: 5000,
  readOnly: false,
};

function fakeClient(options?: {
  connectError?: unknown;
  queryError?: unknown;
  version?: string;
}): QueryClient & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async connect() {
      calls.push("connect");
      if (options?.connectError) {
        throw options.connectError;
      }
    },
    async query(sql: string) {
      calls.push(sql);
      if (options?.queryError) {
        throw options.queryError;
      }
      if (sql === VERSION_SQL) {
        return { rows: [{ version: options?.version ?? "16.4" }] };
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

test("teste de conexão desliga o timeout da consulta e sempre encerra", async () => {
  const client = fakeClient();
  const adapter = createPostgresAdapter(() => client);
  const result = await adapter.testConnection(baseConfig);
  assert.equal(result.serverVersion, "16.4");
  assert.deepEqual(client.calls, ["connect", DISABLE_STATEMENT_TIMEOUT_SQL, VERSION_SQL, "end"]);
  assert.deepEqual(adapter.listSessions(), []);
});

test("somente leitura liga default_transaction_read_only antes da versão", async () => {
  const client = fakeClient();
  const adapter = createPostgresAdapter(() => client);
  await adapter.connect("c1", { ...baseConfig, readOnly: true });
  assert.deepEqual(client.calls, ["connect", DISABLE_STATEMENT_TIMEOUT_SQL, READ_ONLY_SQL, VERSION_SQL]);
  assert.deepEqual(adapter.listSessions(), ["c1"]);
  await adapter.disconnect("c1");
  assert.deepEqual(client.calls.at(-1), "end");
  assert.deepEqual(adapter.listSessions(), []);
});

test("desconectar uma sessão inexistente é idempotente", async () => {
  const adapter = createPostgresAdapter(() => fakeClient());
  await adapter.disconnect("ausente");
});

test("autenticação recusada vira mensagem estável e encerra o cliente", async () => {
  const error = new Error("password authentication failed");
  (error as { code?: string }).code = "28P01";
  const client = fakeClient({ queryError: error });
  const adapter = createPostgresAdapter(() => client);
  await assert.rejects(
    () => adapter.testConnection(baseConfig),
    (caught: unknown) => {
      assert.ok(caught instanceof DriverError);
      assert.equal(caught.code, "AUTH");
      assert.equal(caught.message.includes(PASSWORD), false);
      return true;
    },
  );
  assert.deepEqual(client.calls, ["connect", DISABLE_STATEMENT_TIMEOUT_SQL, "end"]);
});

test("a sessão não impõe timeout de comando", () => {
  assert.equal(postgresClientConfig(baseConfig as PostgresConfig).statement_timeout, 0);
});

test("queda da conexão encerra só essa sessão", async () => {
  const lost = new Error("server closed the connection unexpectedly");
  (lost as { code?: string }).code = "08006";
  const adapter = createPostgresAdapter(() => ({
    async connect() {},
    async cancel() {},
    async end() {},
    async query(sql: string) {
      if (sql === VERSION_SQL) return { rows: [{ version: "16.4" }] };
      if (sql === DISABLE_STATEMENT_TIMEOUT_SQL || sql.includes("pg_backend_pid")) return { rows: [{ pid: 4 }] };
      throw lost;
    },
  }));
  await adapter.connect("viva", baseConfig);
  await adapter.connect("caida", baseConfig);
  await assert.rejects(
    adapter.executeQuery("caida", "q", "select 1", 10),
    (error: unknown) => {
      assert.ok(error instanceof DriverError);
      assert.equal(error.code, "UNREACHABLE");
      assert.match(error.message, /A conexão caiu/);
      return true;
    },
  );
  assert.deepEqual(adapter.listSessions(), ["viva"]);
});

test("mensagem crua do driver não devolve a senha", async () => {
  const error = new Error(`connection failed: ${PASSWORD}`);
  (error as { code?: string }).code = "XX000";
  const adapter = createPostgresAdapter(() => fakeClient({ queryError: error }));
  await assert.rejects(
    () => adapter.testConnection(baseConfig),
    (caught: unknown) => {
      assert.ok(caught instanceof DriverError);
      assert.equal(caught.message.includes(PASSWORD), false);
      assert.equal(caught.message.includes("***"), true);
      return true;
    },
  );
});

test("configuração sem database falha antes de abrir o cliente", async () => {
  let created = false;
  const adapter = createPostgresAdapter(() => {
    created = true;
    return fakeClient();
  });
  await assert.rejects(
    () => adapter.testConnection({ ...baseConfig, database: "  " }),
    (caught: unknown) => caught instanceof DriverError && caught.code === "INVALID_CONFIG",
  );
  assert.equal(created, false);
});

test("reconectar encerra a sessão anterior", async () => {
  const first = fakeClient();
  const second = fakeClient({ version: "17.1" });
  const clients = [first, second];
  const adapter = createPostgresAdapter(() => {
    const next = clients.shift();
    if (!next) {
      throw new Error("fábrica chamada além do esperado");
    }
    return next;
  });
  await adapter.connect("c1", baseConfig);
  const again = await adapter.connect("c1", baseConfig);
  assert.equal(again.serverVersion, "17.1");
  assert.equal(first.calls.includes("end"), true);
  assert.deepEqual(adapter.listSessions(), ["c1"]);
});

test("select pagina no cursor e a página seguinte continua de onde parou", async () => {
  const calls: string[] = [];
  let fetches = 0;
  const adapter = createPostgresAdapter(() => ({
    async connect() {
      calls.push("connect");
    },
    async cancel() {
      calls.push("cancel");
    },
    async end() {
      calls.push("end");
    },
    async query(sql: string) {
      calls.push(sql);
      if (sql === VERSION_SQL) {
        return { rows: [{ version: "16.4" }] };
      }
      if (sql.includes("pg_backend_pid")) {
        return { rows: [{ pid: 42 }] };
      }
      if (sql.startsWith("FETCH FORWARD 2")) {
        fetches += 1;
        if (fetches === 1) {
          return { rows: [{ n: 1 }, { n: 2 }], fields: [{ name: "n", dataTypeID: 23 }] };
        }
        return { rows: [{ n: 3 }], fields: [{ name: "n", dataTypeID: 23 }] };
      }
      return { rows: [], fields: [{ name: "n", dataTypeID: 23 }] };
    },
  }));
  await adapter.connect("c1", baseConfig);
  const first = await adapter.executeQuery("c1", "q1", "select n from t", 2);
  assert.equal(first.done, false);
  assert.deepEqual(first.rows, [["1"], ["2"]]);
  assert.equal(first.columns[0]?.dataType, "int4");
  const second = await adapter.fetchPage("c1", "q1", 2);
  assert.equal(second.done, true);
  assert.deepEqual(second.rows, [["3"]]);
  assert.equal(second.rowCount, 3);
  assert.equal(calls.includes("COMMIT"), true);
  assert.equal(calls.some((sql) => sql.startsWith("DECLARE gideon_cur NO SCROLL CURSOR FOR select n from t")), true);
});

test("insert roda direto e duas instruções nem chegam ao banco", async () => {
  const calls: string[] = [];
  const adapter = createPostgresAdapter(() => ({
    async connect() {
      calls.push("connect");
    },
    async cancel() {},
    async end() {},
    async query(sql: string) {
      calls.push(sql);
      if (sql === VERSION_SQL) {
        return { rows: [{ version: "16.4" }] };
      }
      if (sql.includes("pg_backend_pid")) {
        return { rows: [{ pid: 9 }] };
      }
      return { rows: [], command: "INSERT", rowCount: 1 };
    },
  }));
  await adapter.connect("c1", baseConfig);
  const page = await adapter.executeQuery("c1", "q2", "insert into t values (1)", 200);
  assert.equal(page.command, "INSERT");
  assert.equal(page.done, true);
  assert.equal(calls.includes("BEGIN"), false);
  await assert.rejects(adapter.executeQuery("c1", "q3", "select 1; select 2", 200), /uma instrução por vez/);
});

test("erro de execução não devolve a senha", async () => {
  const adapter = createPostgresAdapter(() => ({
    async connect() {},
    async cancel() {},
    async end() {},
    async query(sql: string) {
      if (sql === VERSION_SQL) {
        return { rows: [{ version: "16.4" }] };
      }
      if (sql === DISABLE_STATEMENT_TIMEOUT_SQL || sql.includes("pg_backend_pid")) {
        return { rows: [{ pid: 9 }] };
      }
      const error = new Error(`falha perto de ${PASSWORD}`);
      (error as { code?: string }).code = "42601";
      throw error;
    },
  }));
  await adapter.connect("c1", baseConfig);
  await assert.rejects(adapter.executeQuery("c1", "q4", "insert into t values (1)", 200), (error: unknown) => {
    assert.ok(error instanceof DriverError);
    assert.equal(error.message.includes(PASSWORD), false);
    assert.match(error.message, /Falha ao executar/);
    return true;
  });
});

test("cancelar a consulta em andamento responde consulta cancelada", async () => {
  let rejectFetch: (error: Error) => void = () => undefined;
  const fetchGate = new Promise<never>((_resolve, reject) => {
    rejectFetch = reject;
  });
  const adapter = createPostgresAdapter(() => ({
    async connect() {},
    async end() {},
    async cancel() {
      const error = new Error("canceling statement due to user request");
      (error as { code?: string }).code = "57014";
      rejectFetch(error);
    },
    async query(sql: string) {
      if (sql === VERSION_SQL) {
        return { rows: [{ version: "16.4" }] };
      }
      if (sql.includes("pg_backend_pid")) {
        return { rows: [{ pid: 7 }] };
      }
      if (sql.startsWith("FETCH")) {
        return fetchGate;
      }
      return { rows: [] };
    },
  }));
  await adapter.connect("c1", baseConfig);
  const pending = adapter.executeQuery("c1", "q5", "select pg_sleep(30)", 200);
  await new Promise((resolve) => setTimeout(resolve, 20));
  await adapter.cancelQuery("c1", "q5");
  await assert.rejects(pending, (error: unknown) => {
    assert.ok(error instanceof DriverError);
    assert.equal(error.code, "CANCELLED");
    return true;
  });
});

test("catálogo agrupa schemas e esconde objetos internos", async () => {
  const calls: string[] = [];
  const adapter = createPostgresAdapter(() => ({
    async connect() {},
    async cancel() {},
    async end() {},
    async query(sql: string) {
      calls.push(sql);
      if (sql === VERSION_SQL) {
        return { rows: [{ version: "16.4" }] };
      }
      return {
        rows: [
          { schema_name: "public", table_name: "pedidos" },
          { schema_name: "public", table_name: "clientes" },
          { schema_name: "pg_catalog", table_name: "pg_type" },
          { schema_name: "pg_toast", table_name: "pg_toast_1" },
          { schema_name: "pg_temp_3", table_name: "tmp" },
          { schema_name: "vazio", table_name: null },
        ],
      };
    },
  }));
  await adapter.connect("c1", baseConfig);
  const catalog = await adapter.listCatalog("c1");
  assert.equal(calls.includes("BEGIN"), false);
  assert.equal(catalog.truncated, false);
  assert.deepEqual(
    catalog.schemas.map((schema) => schema.name),
    ["pg_catalog", "public", "vazio"],
  );
  const pub = catalog.schemas.find((schema) => schema.name === "public");
  assert.equal(pub?.system, false);
  assert.deepEqual(pub?.tables, ["clientes", "pedidos"]);
  assert.equal(catalog.schemas.find((schema) => schema.name === "pg_catalog")?.system, true);
  assert.deepEqual(catalog.schemas.find((schema) => schema.name === "vazio")?.tables, []);
});
