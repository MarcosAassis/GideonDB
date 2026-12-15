import assert from "node:assert/strict";
import test from "node:test";
import { completeSql, MAX_SUGGESTIONS } from "../src/features/query/autocomplete.ts";
import { CatalogScope } from "../src/features/query/catalogScope.ts";

const schema = (name, ...tables) => ({ name, tables, system: false });
const catalog = (currentDatabase, ...schemas) => ({ currentDatabase, schemas, truncated: false });
const master = { name: "master", system: true, loaded: true, schemas: [schema("dbo", "syslogins")] };
const erp = { name: "ERP", system: false, loaded: false, schemas: [] };
const root = { ...catalog("master", ...master.schemas), databases: [master, erp] };
const main = catalog("ERP", schema("dbo", "orders", "customers"), schema("sales", "Daily]Totals"));

function fixture(engine = "sqlserver") {
  const reads = [];
  const columns = [];
  const scope = new CatalogScope(
    async (database) => {
      reads.push(database);
      assert.equal(database, "ERP");
      return main;
    },
    async (table) => {
      columns.push(table);
      return ["CustomerID", "CustomerName", "OrderTotal", "Quoted]Column"];
    },
  );
  const context = engine === "sqlserver"
    ? { engine, database: "ERP", catalog: root, scope }
    : { engine, database: null, catalog: catalog(null, schema("public", "orders", "MixedCase")), scope };
  return { context, reads, columns };
}

function at(marked, context, stillCurrent) {
  const caret = marked.indexOf("|");
  assert.notEqual(caret, -1);
  return completeSql(marked.slice(0, caret) + marked.slice(caret + 1), caret, context, stillCurrent);
}

const labels = ({ items }) => items.map(({ label }) => label);

test("identificadores entram por trecho no meio do nome, com o prefixo na frente", async () => {
  const context = {
    engine: "postgres",
    database: null,
    catalog: catalog(null, schema("public", "gold_controladoria_gerencial_pecas", "orders", "pecas_antigas")),
  };
  assert.deepEqual(labels(await at("FROM pecas|", context)), [
    "public.pecas_antigas",
    "public.gold_controladoria_gerencial_pecas",
  ]);
  assert.deepEqual(labels(await at("FROM gerencial|", context)), ["public.gold_controladoria_gerencial_pecas"]);
  assert.deepEqual(labels(await at("FROM ord|", context))[0], "public.orders");
  const { context: columns } = fixture();
  assert.deepEqual(labels(await at("SELECT Name| FROM dbo.orders", columns)), ["CustomerName"]);
});

test("palavras são filtradas pelo prefixo e pelo motor, mesmo desconectado", async () => {
  const run = (engine, sql) => at(sql, { engine, database: null, catalog: null });
  assert.deepEqual(labels(await run("sqlserver", "SELECT to|")), ["TOP"]);
  assert.deepEqual(labels(await run("oracle", "SELECT NV|")), ["NVL", "NVL2"]);
  assert.deepEqual(labels(await run("oracle", "SELECT rown|")), ["ROWNUM"]);
  assert.deepEqual(labels(await run("postgres", "WHERE il|")), ["ILIKE"]);
  assert.deepEqual(labels(await run("sqlserver", "WHERE il|")), []);
  assert.deepEqual(labels(await run("oracle", "SELECT lim|")), []);
  assert.deepEqual(labels(await run("sqlserver", "MER|")), ["MERGE"]);
  assert.deepEqual(labels(await run("mysql", "SELECT GROUP_CON|")), ["GROUP_CONCAT"]);
});

test("MySQL sugere tabelas e colunas com crases e ignora comentários #", async () => {
  const { columns, context } = fixture("mysql");
  context.catalog = catalog(null, schema("Vendas 2026", "Pedidos`Dia"));
  const suggestions = await at("SELECT * FROM `Vendas 2026`.`Pe|", context);
  assert.equal(suggestions.items[0].insertText, "`Pedidos``Dia`");
  assert.deepEqual(labels(await at("SELECT p.Custo| FROM `Vendas 2026`.`Pedidos``Dia` AS p", context)), ["CustomerID", "CustomerName"]);
  assert.deepEqual(columns, [{ database: null, schema: "Vendas 2026", table: "Pedidos`Dia" }]);
  assert.deepEqual(labels(await at("SELECT 1 # LIM|", context)), []);
});

test("catálogo padrão nunca substitui o banco selecionado, nem durante falha ou resposta errada", async () => {
  const context = { engine: "sqlserver", database: "ERP", catalog: root };
  assert.deepEqual(labels(await at("FROM sysl|", context)), []);
  assert.deepEqual(labels(await at("FROM dbo.sysl|", context)), []);
  const fails = new CatalogScope(async () => { throw Error("acesso negado"); }, async () => []);
  assert.deepEqual(labels(await at("FROM dbo.|", { ...context, scope: fails })), []);
  const wrong = new CatalogScope(async () => root, async () => []);
  assert.deepEqual(labels(await at("FROM dbo.|", { ...context, scope: wrong })), []);
  const unloaded = { ...root, currentDatabase: "ERP" };
  assert.deepEqual(labels(await at("FROM dbo.|", { ...context, catalog: unloaded })), []);
  const empty = { ...root, databases: [master, { ...erp, loaded: true }] };
  assert.deepEqual(labels(await at("FROM dbo.|", { ...context, catalog: empty, scope: fails })), []);
});

test("complete schema e tabela com banco explícito, sem trocar o contexto da aba", async () => {
  const { context, reads } = fixture();
  assert.deepEqual(labels(await at("SELECT * FROM ERP.sa|", context)), ["sales"]);
  const qualified = await at("SELECT * FROM [ERP] . [dbo] . cu|stFail", context);
  assert.deepEqual(labels(qualified), ["customers"]);
  assert.equal(qualified.items[0].insertText, "[customers]");
  assert.equal("SELECT * FROM [ERP] . [dbo] . custFail".slice(qualified.start, qualified.end), "custFail");
  assert.deepEqual(labels(await at("FROM master.dbo.sys|", context)), ["syslogins"]);
  assert.deepEqual(labels(await at("FROM unknown.dbo.|", context)), []);
  assert.deepEqual(labels(await at("FROM sysl|", context)), []);
  assert.deepEqual(labels(await at("FROM cu|", context)), ["dbo.customers"]);
  assert.deepEqual(reads, ["ERP"]);
});

test("limita resultados após filtrar tabelas, inclusive as que vêm depois do limite inicial", async () => {
  const objects = Array.from({ length: 3999 }, (_, i) => `article${i}`);
  const context = { engine: "postgres", database: null, catalog: catalog(null, schema("public", ...objects, "zebra")) };
  const broad = await at("FROM public.a|", context);
  assert.equal(broad.items.length, MAX_SUGGESTIONS);
  assert.equal(broad.incomplete, true);
  assert.deepEqual(labels(await at("FROM public.ze|", context)), ["zebra"]);
  const unqualified = await at("FROM zeb|", context);
  assert.equal(unqualified.items[0].filterText, "zebra");
  assert.equal(unqualified.items[0].insertText, "public.zebra");
});

test("colunas só são lidas sob demanda e o cache usa banco/schema/tabela", async () => {
  const { context, columns } = fixture();
  await at("FROM dbo.cu|", context);
  await at("SELECT desconhecido.| FROM dbo.orders", context);
  assert.deepEqual(columns, []);
  const found = await at("SELECT [ERP].[dbo].[orders].cus|", context);
  assert.deepEqual(labels(found), ["CustomerID", "CustomerName"]);
  assert.equal(found.items[0].insertText, "[CustomerID]");
  assert.deepEqual(labels(await at("SELECT o.Order| FROM dbo.orders AS o", context)), ["OrderTotal"]);
  assert.deepEqual(labels(await at("SELECT a.Order| FROM ERP.dbo.orders a JOIN dbo.customers c ON a.CustomerID = c.CustomerID", context)), ["OrderTotal"]);
  assert.deepEqual(labels(await at("SELECT [sales].[Daily]]Totals].[Quoted|", context)), ["Quoted]Column"]);
  assert.deepEqual(labels(await at("SELECT master.dbo.syslogins.Order|", context)), ["OrderTotal"]);
  assert.deepEqual(columns, [
    { database: "ERP", schema: "dbo", table: "orders" },
    { database: "ERP", schema: "sales", table: "Daily]Totals" },
    { database: "master", schema: "dbo", table: "syslogins" },
  ]);
});

test("qualificação em PostgreSQL e Oracle preserva a caixa de nomes delimitados", async () => {
  const pg = fixture("postgres");
  assert.deepEqual(labels(await at("FROM PUBLIC.mix|", pg.context)), ["MixedCase"]);
  assert.deepEqual(labels(await at("SELECT public.MixedCase.|", pg.context)), []);
  assert.deepEqual(labels(await at('SELECT public."MixedCase".Order|', pg.context)), ["OrderTotal"]);
  assert.deepEqual(pg.columns, [{ database: null, schema: "public", table: "MixedCase" }]);
  const ora = fixture("oracle");
  const context = { ...ora.context, catalog: catalog(null, schema("APP", "PEDIDOS", "Pedidos")) };
  assert.deepEqual(labels(await at("SELECT app.pedidos.cus|", context)), ["CustomerID", "CustomerName"]);
  const quoted = await at('FROM app."Ped|', context);
  assert.equal(quoted.items.find(({ label }) => label === "Pedidos").insertText, '"Pedidos"');
  assert.deepEqual(labels(await at("SELECT q'[it's app.pedidos.cus|]' FROM dual", context)), []);
  assert.deepEqual(ora.columns, [{ database: null, schema: "APP", table: "PEDIDOS" }]);
});

test("sem vazamento em comentários, literais, qualificadores desconhecidos ou aliases ambíguos", async () => {
  const { context, columns } = fixture("postgres");
  for (const sql of [
    "-- public.|", "/* public.| */", "SELECT 'public.|'", "SELECT $hi$ public.| $hi$",
    "SELECT wrong.| FROM public.orders",
    "SELECT o.| FROM public.orders o JOIN public.orders o ON true",
  ]) {
    assert.deepEqual(labels(await at(sql, context)), [], sql);
  }
  assert.deepEqual(columns, []);
});

test("reaproveita pedidos pendentes, descarta respostas obsoletas e permite retry", async () => {
  let resolveDatabase;
  const database = new Promise((resolve) => { resolveDatabase = resolve; });
  let count = 0;
  const previous = new CatalogScope(() => { count++; return database; }, async () => assert.fail());
  const ctx = { engine: "sqlserver", database: "ERP", catalog: root };
  const a = at("FROM dbo.|", { ...ctx, scope: previous });
  const b = at("FROM dbo.or|", { ...ctx, scope: previous });
  await Promise.resolve();
  assert.equal(count, 1);
  previous.invalidate();
  resolveDatabase(main);
  assert.deepEqual(labels(await a), []);
  assert.deepEqual(labels(await b), []);
  const next = new CatalogScope(async () => {
    if (++count === 2) throw Error("sessão ocupada");
    return catalog("ERP", schema("dbo", "new_orders"));
  }, async () => []);
  assert.deepEqual(labels(await at("FROM dbo.|", { ...ctx, scope: next })), []);
  assert.deepEqual(labels(await at("FROM dbo.|", { ...ctx, scope: next })), ["new_orders"]);
});

test("mudança de aba descarta colunas em trânsito sem invalidar o cache da sessão", async () => {
  let resolveColumns;
  let metadataStarted;
  const metadata = new Promise((resolve) => { metadataStarted = resolve; });
  const columns = new Promise((resolve) => { resolveColumns = resolve; });
  const scope = new CatalogScope(async () => main, () => { metadataStarted(); return columns; });
  let current = true;
  const context = { engine: "sqlserver", database: "ERP", catalog: root, scope };
  const old = at("SELECT dbo.orders.|", context, () => current);
  await metadata;
  current = false;
  resolveColumns(["old_column"]);
  assert.deepEqual(labels(await old), []);
  assert.deepEqual(labels(await at("SELECT dbo.orders.|", context)), ["old_column"]);
  scope.invalidate();
  assert.deepEqual(labels(await at("SELECT dbo.orders.|", context)), []);
  const next = new CatalogScope(async () => main, async () => ["new_column"]);
  assert.deepEqual(labels(await at("SELECT dbo.orders.|", { ...context, scope: next })), ["new_column"]);
});

test("infere colunas sem qualificador, de CTE e de subconsulta", async () => {
  const { context, columns } = fixture();
  assert.deepEqual(labels(await at("SELECT Quoted| FROM dbo.orders", context)), ["Quoted]Column"]);
  assert.deepEqual(labels(await at("SELECT orders.Quoted| FROM dbo.orders", context)), ["Quoted]Column"]);
  assert.deepEqual(labels(await at("SELECT orders.Quoted| FROM dbo.orders o", context)), []);
  assert.deepEqual(labels(await at("SELECT Quoted| FROM dbo.orders o JOIN dbo.customers c ON o.CustomerID = c.CustomerID", context)), ["Quoted]Column"]);
  assert.deepEqual(labels(await at("SELECT Quoted| FROM dbo.orders, dbo.customers", context)), ["Quoted]Column"]);
  assert.deepEqual(labels(await at("WITH p AS (SELECT Quoted| FROM dbo.orders) SELECT 1", context)), ["Quoted]Column"]);
  assert.deepEqual(labels(await at("WITH p AS (SELECT * FROM dbo.orders) SELECT Quoted| FROM p", context)), ["Quoted]Column"]);
  assert.deepEqual(labels(await at("WITH p (id) AS (SELECT CustomerID FROM dbo.orders) SELECT p.id| FROM p", context)), ["id"]);
  assert.deepEqual(columns.some((table) => table.table === "orders"), true);
  const before = columns.length;
  const bare = labels(await at("WITH p (id) AS (SELECT CustomerID FROM dbo.orders) SELECT id| FROM p p2", context));
  assert.ok(bare.includes("id"));
  assert.equal(columns.length, before);
  assert.deepEqual(labels(await at("SELECT o.tot| FROM (SELECT OrderTotal AS total FROM dbo.orders) o", context)), ["total"]);
  assert.deepEqual(labels(await at("SELECT o.Quoted| FROM (SELECT * FROM dbo.orders) o", context)), ["Quoted]Column"]);
  assert.ok(labels(await at("WITH a AS (SELECT CustomerID AS id FROM dbo.orders), b AS (SELECT id| FROM a) SELECT id FROM b", context)).includes("id"));
  assert.deepEqual(labels(await at("WITH r AS (SELECT * FROM r) SELECT r.Quoted| FROM r", context)), []);
  const pg = fixture("postgres");
  assert.deepEqual(labels(await at("SELECT o.Quoted| FROM (SELECT * FROM public.orders) o", pg.context)), ["Quoted]Column"]);
  assert.deepEqual(pg.columns, [{ database: null, schema: "public", table: "orders" }]);
});
