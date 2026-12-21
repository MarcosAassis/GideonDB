import assert from "node:assert/strict";
import test from "node:test";
import { DriverError } from "../adapters/types.js";
import { explainReadOnlyStatement, leadingKeyword, readOnlyStatement, singleStatement } from "./sql.js";

test("aceita um select com ponto e vírgula e comentário final", () => {
  assert.equal(singleStatement("  select 1;  -- fim\n"), "select 1");
  assert.equal(leadingKeyword("select 1"), "select");
});

test("comentário de linha no fim do texto não deixa a instrução incompleta", () => {
  const sql = "select\n*\nfrom dbdwcorporativo.silver_nbs_raz_contabil\n-- group by conta\n-- order by conta";
  assert.equal(singleStatement(sql), sql);
  assert.equal(singleStatement("select 1 -- fim"), "select 1 -- fim");
  assert.equal(singleStatement("select 1; -- fim"), "select 1");
  assert.throws(() => singleStatement("select 'incompleto"), /incompleta/);
  assert.throws(() => singleStatement("select 1 /* aberto"), /incompleta/);
});

test("não trata ponto e vírgula dentro de texto, identificador ou cifrão como outro comando", () => {
  assert.equal(singleStatement("select ';';"), "select ';'");
  assert.equal(singleStatement('select "a;b"'), 'select "a;b"');
  assert.equal(singleStatement("select $tag$ ; $tag$"), "select $tag$ ; $tag$");
  assert.equal(singleStatement("select 'it''s; ok'"), "select 'it''s; ok'");
});

test("rejeita duas instruções e texto vazio", () => {
  assert.throws(() => singleStatement("select 1; select 2"), (error: unknown) => {
    assert.ok(error instanceof DriverError);
    assert.equal(error.message, "Execute uma instrução por vez.");
    return true;
  });
  assert.throws(() => singleStatement("   -- só comentário\n"), (error: unknown) => {
    assert.ok(error instanceof DriverError);
    assert.equal(error.message, "Escreva uma instrução SQL.");
    return true;
  });
});

test("a palavra inicial ignora comentário", () => {
  assert.equal(leadingKeyword("/* cabeçalho */\nWITH cte AS (select 1) select * from cte"), "with");
});

test("MySQL lê crases, escapes e comentários sem aceitar instruções adicionais", () => {
  const query = "# cabeçalho\r\nSELECT `a``;b`, 'it\\'s; ok', 1--2";
  assert.equal(singleStatement(`${query}; # fim`, "mysql"), query);
  assert.equal(leadingKeyword(query, "mysql"), "select");
  assert.equal(singleStatement("select 1 # até o fim", "mysql"), "select 1 # até o fim");
  assert.throws(() => singleStatement("select 1--2; select 2", "mysql"), /uma instrução/);
  assert.throws(() => singleStatement("select 1; /*!80000 DELETE FROM t */", "mysql"), /Comentários executáveis/);
  assert.throws(() => singleStatement("select `incompleto", "mysql"), /incompleta/);
});

test("o agente aceita consulta de leitura e recusa gravação", () => {
  assert.equal(readOnlyStatement("select 1;"), "select 1");
  assert.equal(readOnlyStatement("select 'delete' as texto"), "select 'delete' as texto");
  assert.equal(readOnlyStatement("with cte as (select 1) select * from cte"), "with cte as (select 1) select * from cte");
  assert.equal(readOnlyStatement("show create table pedidos", "mysql"), "show create table pedidos");
  for (const sql of [
    "insert into pedidos values (1)",
    "update pedidos set nome = 'a'",
    "delete from pedidos",
    "select 1; delete from pedidos",
    "with cte as (select 1) insert into pedidos select * from cte",
    "select * from pedidos for update",
    "explain delete from pedidos",
  ]) {
    assert.throws(() => readOnlyStatement(sql), /consulta de leitura|FOR UPDATE|uma instrução/);
  }
});

test("a assistente só aceita plano EXPLAIN simples e sem ANALYZE", () => {
  assert.equal(explainReadOnlyStatement("EXPLAIN SELECT 1"), "EXPLAIN SELECT 1");
  assert.equal(explainReadOnlyStatement("EXPLAIN WITH cte AS (SELECT 1) SELECT * FROM cte"), "EXPLAIN WITH cte AS (SELECT 1) SELECT * FROM cte");
  for (const sql of [
    "EXPLAIN ANALYZE SELECT 1",
    "EXPLAIN UPDATE pedidos SET nome = 'a'",
    "EXPLAIN (FORMAT JSON) SELECT 1",
  ]) {
    assert.throws(() => explainReadOnlyStatement(sql), /EXPLAIN|plano|analyze|leitura/);
  }
});
