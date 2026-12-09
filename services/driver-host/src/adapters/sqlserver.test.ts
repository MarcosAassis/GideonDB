import assert from "node:assert/strict";
import type { EventEmitter } from "node:events";
import test from "node:test";
import type { Request } from "tedious";
import { CATALOG_SQL, DATABASES_SQL, bracketIdent, createSqlServerAdapter, databaseCatalogSql, tableColumnsSql, VERSION_SQL, windowsAccount, type SqlClient } from "./sqlserver.js";
import type { SqlServerConfig } from "./parse.js";
import type { QueryResult } from "./rows.js";

const PASSWORD = "s3cret-horse-battery";
const SELECT_SQL = "select id from dbo.pedidos";

const baseConfig = {
  host: "127.0.0.1",
  port: 1433,
  database: "app",
  username: "app",
  password: PASSWORD,
  authMode: "sql",
  encrypt: true,
  trustServerCertificate: false,
  connectTimeoutMs: 5000,
  statementTimeoutMs: 5000,
  readOnly: false,
};

function defaultResult(sql: string): QueryResult {
  if (sql === VERSION_SQL) {
    return { rows: [{ version: "16.0.1000.6" }] };
  }
  if (sql === DATABASES_SQL) {
    return {
      rows: [
        { database_name: "Erp", current_database: "Erp" },
        { database_name: "master", current_database: "Erp" },
        { database_name: "model", current_database: "Erp" },
      ],
    };
  }
  if (sql === CATALOG_SQL || sql.includes(".sys.tables")) {
    return {
      rows: [
        { schema_name: "dbo", table_name: "pedidos" },
        { schema_name: "sys", table_name: "objects" },
      ],
    };
  }
  if (sql === SELECT_SQL) {
    return { rows: [{ id: 1 }, { id: 2 }], fields: [{ name: "id" }] };
  }
  return { rows: [], rowCount: 1 };
}

// Usa o Request real e simula a entrega de tokens, inclusive o DONE que fica atrás da pausa.
// Retornar null deixa a entrega e a conclusão daquele request sob controle do teste.
function fakeClient(script: (sql: string) => QueryResult | Error | null = defaultResult) {
  const calls: string[] = [];
  const controls: string[] = [];
  const metadataParameters: Array<Array<[string, unknown]>> = [];
  let current: Request | null = null;
  let tokens: Array<(request: Request) => void> = [];
  const delivered: unknown[][] = [];

  function flush() {
    while (current && !current.paused && !current.canceled && tokens.length > 0) {
      tokens.shift()?.(current);
    }
  }

  function complete(error?: Error, rowCount?: number) {
    const request = current;
    assert.ok(request, "não há request ativo para concluir");
    current = null;
    tokens = [];
    request.callback(error, rowCount);
  }

  function metadata(...names: string[]) {
    // O adaptador só usa colName; o restante do metadado TDS não é necessário no fake.
    tokens.push((request) => (request as EventEmitter).emit("columnMetadata", names.map((colName) => ({ colName }))));
  }

  function row(...cells: Array<[string, unknown]>) {
    tokens.push((request) => {
      delivered.push(cells.map(([, value]) => value));
      request.emit("row", cells.map(([colName, value]) => ({ metadata: { colName }, value })));
    });
  }

  function finish(rowCount?: number) {
    tokens.push((request) => request.emit("done", rowCount, false), () => complete(undefined, rowCount));
  }

  const client: SqlClient = {
    async connect() {
      calls.push("connect");
    },
    execute(request) {
      assert.equal(current, null, "Tedious aceita só um request por conexão");
      const sql = request.sqlTextOrProcedure;
      assert.ok(sql);
      calls.push(sql);
      current = request;
      request.on("pause", () => controls.push("pause"));
      request.on("resume", () => {
        controls.push("resume");
        queueMicrotask(flush);
      });
      request.on("cancel", () => {
        controls.push("cancel");
        // Tedious volta a ler tokens para receber o ACK; não entrega mais linhas.
        if (request.paused) {
          request.resume();
        }
      });

      const result = script(sql);
      if (result === null) {
        return;
      }
      if (result instanceof Error) {
        tokens.push(() => complete(result));
      } else {
        const names = result.fields?.map(({ name }) => name) ?? Object.keys(result.rows[0] ?? {});
        if (names.length > 0) {
          metadata(...names);
        }
        for (const record of result.rows) {
          row(...Object.entries(record));
        }
        finish(result.rowCount ?? result.rows.length);
      }
      queueMicrotask(flush);
    },
    executeMetadata(request) {
      metadataParameters.push(request.parameters.map(({ name, value }) => [name, value]));
      this.execute(request);
    },
    async cancel() {
      current?.cancel();
    },
    async end() {
      calls.push("end");
      if (current) {
        complete(Object.assign(new Error("Connection closed before request completed"), { code: "ECLOSE" }));
      }
    },
  };
  return {
    ...client,
    calls,
    controls,
    metadataParameters,
    delivered,
    metadata,
    row,
    finish,
    flush,
    complete,
  };
}

test("colunas usam o catálogo qualificado e parâmetros, sem alterar o banco da sessão", async () => {
  const database = "erp]lab";
  const client = fakeClient((sql) => sql === tableColumnsSql(database)
    ? { rows: [{ column_name: "ID" }, { column_name: "Nome" }] }
    : defaultResult(sql));
  const adapter = createSqlServerAdapter(() => client);
  await adapter.connect("c1", baseConfig);
  await assert.rejects(() => adapter.listTableColumns("c1", "dbo", "clientes"), /Informe o banco/);
  assert.deepEqual(await adapter.listTableColumns("c1", "sales'", "clients ", database), ["ID", "Nome"]);
  assert.deepEqual(client.metadataParameters, [[["schema", "sales'"], ["table", "clients "]]]);
  assert.match(client.calls.at(-1) ?? "", /FROM \[erp]]lab\]\.sys\.columns/);
  assert.equal(client.calls.some((sql) => /^\s*USE\b/i.test(sql)), false);
  const first = await adapter.executeQuery("c1", "paged", SELECT_SQL, 1);
  await assert.rejects(() => adapter.listTableColumns("c1", "dbo", "clientes", database), /Espere a consulta/);
  assert.deepEqual(first.rows, [["1"]]);
  const next = await adapter.fetchPage("c1", "paged", 1);
  assert.deepEqual(next.rows, [["2"]]);
});

test("teste do SQL Server lê a versão e encerra", async () => {
  const client = fakeClient();
  const adapter = createSqlServerAdapter(() => client);
  const result = await adapter.testConnection(baseConfig);
  assert.equal(result.serverVersion, "16.0.1000.6");
  assert.deepEqual(client.calls, ["connect", VERSION_SQL, "end"]);
});

test("autenticação Windows sem domínio é recusada antes de conectar", async () => {
  const adapter = createSqlServerAdapter(() => fakeClient());
  await assert.rejects(
    () => adapter.testConnection({ ...baseConfig, authMode: "windows", username: "maria" }),
    /DOMINIO/,
  );
});

test("autenticação Windows usa a conta informada, mesmo sendo outra", async () => {
  let seen: SqlServerConfig | undefined;
  const adapter = createSqlServerAdapter((config) => {
    seen = config;
    return fakeClient();
  });
  await adapter.testConnection({
    ...baseConfig,
    authMode: "windows",
    username: "OUTRO\\joao",
    password: "senha-da-outra-conta",
  });
  assert.equal(seen?.username, "OUTRO\\joao");
  assert.deepEqual(windowsAccount("OUTRO\\joao"), { domain: "OUTRO", userName: "joao" });
  assert.deepEqual(windowsAccount("EXEMPLO/adm.teste"), { domain: "EXEMPLO", userName: "adm.teste" });
  assert.deepEqual(windowsAccount("joao@corp.local"), { domain: "corp.local", userName: "joao" });
  await adapter.testConnection({
    ...baseConfig,
    authMode: "windows",
    username: "joao@corp.local",
    password: "senha-da-outra-conta",
  });
  assert.equal(seen?.username, "joao@corp.local");
});

test("database vazio não é trocado por master", async () => {
  let seen: SqlServerConfig | undefined;
  const adapter = createSqlServerAdapter((config) => {
    seen = config;
    return fakeClient();
  });
  await adapter.testConnection({ ...baseConfig, database: "  " });
  assert.equal(seen?.database, "");
});

test("somente leitura recusa INSERT e não envia o comando", async () => {
  const client = fakeClient();
  const adapter = createSqlServerAdapter(() => client);
  await adapter.connect("c1", { ...baseConfig, readOnly: true });
  await assert.rejects(
    () => adapter.executeQuery("c1", "q1", "insert into dbo.pedidos values (1)", 200),
    /somente leitura/,
  );
  assert.equal(client.calls.includes("insert into dbo.pedidos values (1)"), false);
});

test("SELECT entrega a primeira página com o restante ainda indisponível e retoma sem duplicar", async () => {
  const client = fakeClient((sql) => sql === SELECT_SQL ? null : defaultResult(sql));
  const adapter = createSqlServerAdapter(() => client);
  await adapter.connect("c1", baseConfig);
  const response = adapter.executeQuery("c1", "q1", `${SELECT_SQL};`, 2);
  client.metadata("id");
  client.row(["id", 1]);
  client.row(["id", 2]);
  client.flush();
  const first = await response;
  assert.equal(first.columns[0]?.name, "id");
  assert.deepEqual(first.rows, [["1"], ["2"]]);
  assert.equal(first.fetched, 2);
  assert.equal(first.rowCount, null);
  assert.equal(first.done, false);
  assert.deepEqual(client.controls, ["pause"]);

  client.row(["id", 3]);
  client.row(["id", 4]);
  client.row(["id", 5]);
  client.finish(5);
  client.flush();
  assert.deepEqual(client.delivered.slice(1), [[1], [2]]);
  const replay = await adapter.fetchPage("c1", "q1", 0);
  assert.deepEqual(replay.rows, first.rows);
  assert.deepEqual(client.controls, ["pause"]);
  await assert.rejects(() => adapter.fetchPage("c1", "q1", 3), { code: "INVALID_CONFIG" });

  const next = adapter.fetchPage("c1", "q1", first.fetched);
  const duplicate = assert.rejects(() => adapter.fetchPage("c1", "q1", 2), { code: "INVALID_CONFIG" });
  const second = await next;
  await duplicate;
  assert.deepEqual(second.rows, [["3"], ["4"]]);
  assert.equal(second.offset, 2);
  assert.equal(second.fetched, 4);
  assert.equal(second.done, false);
  assert.equal(second.truncated, false);
  assert.deepEqual(client.delivered.slice(1), [[1], [2], [3], [4]]);

  const third = await adapter.fetchPage("c1", "q1", second.fetched);
  assert.equal(third.done, true);
  assert.deepEqual(third.rows, [["5"]]);
  assert.equal(third.fetched, 5);
  assert.equal(third.rowCount, 5);
  assert.deepEqual(client.calls, ["connect", VERSION_SQL, SELECT_SQL]);
  assert.deepEqual(client.controls, ["pause", "resume", "pause", "resume"]);
});

test("limite de 1000 linhas por página não limita o total e DONE pode ficar após a última página cheia", async () => {
  const rows = Array.from({ length: 2000 }, (_, id) => ({ id }));
  const client = fakeClient((sql) => sql === SELECT_SQL ? { rows } : defaultResult(sql));
  const adapter = createSqlServerAdapter(() => client);
  await adapter.connect("c1", baseConfig);
  const first = await adapter.executeQuery("c1", "q1", SELECT_SQL, 1000);
  const second = await adapter.fetchPage("c1", "q1", first.fetched);
  assert.equal(second.done, false);
  assert.equal(second.fetched, 2000);
  assert.equal(second.rowCount, null);
  const last = await adapter.fetchPage("c1", "q1", second.fetched);
  assert.equal(last.done, true);
  assert.equal(last.fetched, 2000);
  assert.equal(last.rowCount, 2000);
  assert.equal(last.truncated, false);
  assert.deepEqual(last.rows, []);
  assert.deepEqual(first.rows.concat(second.rows), rows.map(({ id }) => [String(id)]));
  assert.deepEqual(client.controls, ["pause", "resume", "pause", "resume"]);
  await adapter.listCatalog("c1");
});

test("sessão impede outra consulta e os dois catálogos enquanto o request está pausado", async () => {
  const client = fakeClient();
  const adapter = createSqlServerAdapter(() => client);
  await adapter.connect("c1", baseConfig);
  const first = await adapter.executeQuery("c1", "q1", SELECT_SQL, 1, "Erp");
  await assert.rejects(() => adapter.executeQuery("c1", "q2", "select 3", 1, "Outro"), { code: "INVALID_CONFIG" });
  await assert.rejects(() => adapter.listCatalog("c1"), { code: "INVALID_CONFIG" });
  await assert.rejects(() => adapter.listDatabaseCatalog!("c1", "Outro"), { code: "INVALID_CONFIG" });
  assert.deepEqual(client.calls, ["connect", VERSION_SQL, "USE [Erp]", SELECT_SQL]);
  const second = await adapter.fetchPage("c1", "q1", first.fetched);
  const last = await adapter.fetchPage("c1", "q1", second.fetched);
  assert.equal(last.done, true);
  await adapter.listCatalog("c1");
  await adapter.listDatabaseCatalog!("c1", "Outro");
  assert.equal((await adapter.executeQuery("c1", "q2", "select 3", 1, "Outro")).done, true);
});

test("cancelar uma página pausada espera o ACK para liberar a sessão", async () => {
  const client = fakeClient();
  const adapter = createSqlServerAdapter(() => client);
  await adapter.connect("c1", baseConfig);
  const first = await adapter.executeQuery("c1", "q1", SELECT_SQL, 1);
  await adapter.cancelQuery("c1", "outra-consulta");
  assert.deepEqual(client.controls, ["pause"]);
  await adapter.cancelQuery("c1", "q1");
  await adapter.cancelQuery("c1", "q1");
  assert.deepEqual(client.controls, ["pause", "cancel", "resume"]);
  await assert.rejects(() => adapter.fetchPage("c1", "q1", first.fetched), { code: "CANCELLED" });
  await assert.rejects(() => adapter.listCatalog("c1"), { code: "INVALID_CONFIG" });
  await assert.rejects(() => adapter.executeQuery("c1", "q2", "select 3", 1), { code: "INVALID_CONFIG" });
  client.complete(Object.assign(new Error("Canceled."), { code: "ECANCEL" }));
  await adapter.listCatalog("c1");
  assert.equal((await adapter.executeQuery("c1", "q2", "select 3", 1)).done, true);
});

test("cancelamento interrompe uma busca pendente sem entregar linhas parciais", async () => {
  const client = fakeClient((sql) => sql === SELECT_SQL ? null : defaultResult(sql));
  const adapter = createSqlServerAdapter(() => client);
  await adapter.connect("c1", baseConfig);
  const response = adapter.executeQuery("c1", "q1", SELECT_SQL, 2);
  client.row(["id", 1]);
  client.row(["id", 2]);
  client.flush();
  const first = await response;
  const next = assert.rejects(adapter.fetchPage("c1", "q1", first.fetched), { code: "CANCELLED" });
  client.row(["id", 3]);
  client.flush();
  await adapter.cancelQuery("c1", "q1");
  client.complete();
  await next;
  assert.deepEqual(first.rows, [["1"], ["2"]]);
  await adapter.listCatalog("c1");
});

test("cancelar durante o USE impede enviar a instrução do usuário", async () => {
  const client = fakeClient((sql) => sql === "USE [Erp]" ? null : defaultResult(sql));
  const adapter = createSqlServerAdapter(() => client);
  await adapter.connect("c1", baseConfig);
  const pending = assert.rejects(adapter.executeQuery("c1", "q1", SELECT_SQL, 1, "Erp"), { code: "CANCELLED" });
  await adapter.cancelQuery("c1", "q1");
  await assert.rejects(() => adapter.listDatabaseCatalog!("c1", "Erp"), { code: "INVALID_CONFIG" });
  client.complete(Object.assign(new Error("Canceled."), { code: "ECANCEL" }));
  await pending;
  assert.deepEqual(client.calls, ["connect", VERSION_SQL, "USE [Erp]"]);
  await adapter.listCatalog("c1");
});

test("erro do request após a primeira página é traduzido e libera a sessão", async () => {
  const client = fakeClient((sql) => sql === SELECT_SQL ? null : defaultResult(sql));
  const adapter = createSqlServerAdapter(() => client);
  await adapter.connect("c1", baseConfig);
  const response = adapter.executeQuery("c1", "q1", SELECT_SQL, 2);
  client.row(["id", 1]);
  client.row(["id", 2]);
  client.flush();
  const first = await response;
  const next = assert.rejects(adapter.fetchPage("c1", "q1", first.fetched), (error: Error) => {
    assert.match(error.message, /Falha ao executar/);
    assert.ok(!error.message.includes(PASSWORD));
    return true;
  });
  client.row(["id", 3]);
  client.flush();
  client.complete(new Error(`Falha SQL ${PASSWORD}`));
  await next;
  assert.deepEqual(first.rows, [["1"], ["2"]]);
  await adapter.listCatalog("c1");
});

test("erro enquanto pausado aparece na próxima página, mesmo sem uma busca pendente", async () => {
  const client = fakeClient();
  const adapter = createSqlServerAdapter(() => client);
  await adapter.connect("c1", baseConfig);
  const first = await adapter.executeQuery("c1", "q1", SELECT_SQL, 1);
  client.complete(Object.assign(new Error("socket encerrado"), { code: "ESOCKET" }));
  await assert.rejects(() => adapter.fetchPage("c1", "q1", first.fetched), { code: "UNREACHABLE" });
  assert.deepEqual(client.controls, ["pause"]);
});

test("desconectar libera quem aguarda a primeira página", async () => {
  const client = fakeClient((sql) => sql === SELECT_SQL ? null : defaultResult(sql));
  const adapter = createSqlServerAdapter(() => client);
  await adapter.connect("c1", baseConfig);
  const pending = assert.rejects(adapter.executeQuery("c1", "q1", SELECT_SQL, 1), { code: "CANCELLED" });
  await adapter.disconnect("c1");
  await pending;
  assert.deepEqual(adapter.listSessions(), []);
  assert.equal(client.calls.at(-1), "end");
});

test("resultado vazio preserva os metadados; comando sem resultado conserva a contagem", async () => {
  const emptySql = "select id from dbo.pedidos where 1 = 0";
  const client = fakeClient((sql) => sql === emptySql
    ? { rows: [], fields: [{ name: "id" }] } : defaultResult(sql));
  const adapter = createSqlServerAdapter(() => client);
  await adapter.connect("c1", baseConfig);
  const empty = await adapter.executeQuery("c1", "q1", emptySql, 2);
  assert.deepEqual(empty.columns, [{ name: "id", dataType: "text" }]);
  assert.deepEqual(empty.rows, []);
  assert.equal(empty.fetched, 0);
  assert.equal(empty.rowCount, 0);
  assert.equal(empty.done, true);
  const update = await adapter.executeQuery("c1", "q2", "update dbo.pedidos set id = id", 2);
  assert.deepEqual(update.columns, []);
  assert.equal(update.command, "UPDATE 1");
  assert.equal(update.done, true);
});

test("metadados vazios usam as colunas da linha, inclusive nomes duplicados", async () => {
  const client = fakeClient((sql) => sql === SELECT_SQL ? null : defaultResult(sql));
  const adapter = createSqlServerAdapter(() => client);
  await adapter.connect("c1", baseConfig);
  const response = adapter.executeQuery("c1", "q1", SELECT_SQL, 1);
  client.metadata();
  client.row(["id", 1], ["id", null]);
  client.metadata();
  client.row(["id", 2], ["id", 3]);
  client.finish();
  client.flush();
  const first = await response;
  assert.deepEqual(first.columns.map(({ name }) => name), ["id", "id"]);
  assert.deepEqual(first.rows, [["1", null]]);
  const next = await adapter.fetchPage("c1", "q1", first.fetched);
  assert.deepEqual(next.columns, first.columns);
  assert.deepEqual(next.rows, [["2", "3"]]);
  assert.equal((await adapter.fetchPage("c1", "q1", next.fetched)).done, true);
});

test("duas instruções são recusadas antes de enviar o USE ou o SQL", async () => {
  const client = fakeClient();
  const adapter = createSqlServerAdapter(() => client);
  await adapter.connect("c1", baseConfig);
  await assert.rejects(
    () => adapter.executeQuery("c1", "q1", "select 1; select 2", 1, "Erp"),
    /uma instrução por vez/,
  );
  assert.deepEqual(client.calls, ["connect", VERSION_SQL]);
});

test("consulta no banco escolhido executa USE antes da instrução", async () => {
  const client = fakeClient();
  const adapter = createSqlServerAdapter(() => client);
  await adapter.connect("c1", baseConfig);
  const first = await adapter.executeQuery("c1", "q1", SELECT_SQL, 3, "Erp");
  assert.deepEqual(first.rows, [["1"], ["2"]]);
  const useAt = client.calls.indexOf("USE [Erp]");
  const selectAt = client.calls.indexOf(SELECT_SQL);
  assert.ok(useAt >= 0 && selectAt > useAt);
  await adapter.executeQuery("c1", "q2", SELECT_SQL, 3, "a]b");
  assert.equal(client.calls.includes("USE [a]]b]"), true);
});

test("catálogo separa schema de sistema e lista os bancos", async () => {
  const adapter = createSqlServerAdapter(() => fakeClient());
  await adapter.connect("c1", baseConfig);
  const catalog = await adapter.listCatalog("c1");
  const dbo = catalog.schemas.find((schema) => schema.name === "dbo");
  const sys = catalog.schemas.find((schema) => schema.name === "sys");
  assert.equal(dbo?.system, false);
  assert.deepEqual(dbo?.tables, ["pedidos"]);
  assert.equal(sys?.system, true);
  assert.equal(catalog.currentDatabase, "Erp");
  assert.equal(catalog.databases?.find((item) => item.name === "Erp")?.loaded, true);
  assert.equal(catalog.databases?.find((item) => item.name === "master")?.system, true);
  assert.equal(catalog.databases?.find((item) => item.name === "model")?.loaded, false);
});

test("catálogo de outro banco usa o nome entre colchetes", async () => {
  const client = fakeClient();
  const adapter = createSqlServerAdapter(() => client);
  await adapter.connect("c1", baseConfig);
  await adapter.listDatabaseCatalog?.("c1", "a]b");
  assert.equal(bracketIdent("a]b"), "[a]]b]");
  assert.equal(client.calls.includes(databaseCatalogSql("a]b")), true);
});

test("erro de login não devolve a senha", async () => {
  const adapter = createSqlServerAdapter(() => fakeClient(() => new Error(`Login failed for ${PASSWORD}`)));
  await assert.rejects(
    () => adapter.testConnection(baseConfig),
    (error: unknown) => {
      assert.equal(error instanceof Error && error.message.includes(PASSWORD), false);
      return true;
    },
  );
});
