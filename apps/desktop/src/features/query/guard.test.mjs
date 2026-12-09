import assert from "node:assert/strict";
import test from "node:test";
import { destructiveKeyword } from "./guard.ts";

test("mantém a confirmação para os comandos destrutivos já cobertos", () => {
  for (const [sql, keyword] of [
    ["DROP TABLE produtos", "DROP"],
    ["DELETE FROM produtos WHERE descontinuado = 1", "DELETE"],
    ["TRUNCATE TABLE produtos", "TRUNCATE"],
    ["ALTER TABLE produtos DROP COLUMN observacao", "ALTER"],
  ]) {
    assert.equal(destructiveKeyword(sql), keyword);
  }
});

test("confirma UPDATE, MERGE e chamadas explícitas", () => {
  for (const [sql, keyword] of [
    [" -- atualizar saldo\rUpDaTe produtos SET saldo = 0 WHERE id = 42", "UPDATE"],
    ["MERGE INTO produtos p USING importacao i ON (p.id = i.id) WHEN MATCHED THEN UPDATE SET p.saldo = i.saldo", "MERGE"],
    ["EXEC dbo.atualizar_preco @id = 42", "EXEC"],
    ["EXECUTE dbo.atualizar_preco @id = 42", "EXECUTE"],
    ["CALL atualizar_preco(42)", "CALL"],
  ]) {
    assert.equal(destructiveKeyword(sql), keyword);
  }
});

test("confirma DELETE após CTEs com colunas e consultas aninhadas", () => {
  const sql = `
    /* catálogo /* revisão */ de produtos */
    WITH antigos(id) AS (
      SELECT id FROM produtos WHERE id IN (SELECT id FROM arquivo)
    ), removiveis AS (
      SELECT id FROM antigos WHERE id > 0
    )
    /* excluir do catálogo */
    DELETE FROM produtos WHERE id IN (SELECT id FROM removiveis);
  `;
  assert.equal(destructiveKeyword(sql), "DELETE");
});

test("confirma UPDATE após CTE recursiva com materialização", () => {
  const sql = `
    WITH RECURSIVE categorias(id) AS (
      SELECT 42 UNION ALL SELECT c.id FROM categoria c JOIN categorias a ON c.pai_id = a.id
    ), produtos_alvo AS NOT MATERIALIZED (
      SELECT id FROM produtos WHERE categoria_id IN (SELECT id FROM categorias)
    )
    UPDATE produtos SET ativo = false WHERE id IN (SELECT id FROM produtos_alvo)
  `;
  assert.equal(destructiveKeyword(sql), "UPDATE");
});

test("confirma MERGE após CTE com identificadores delimitados", () => {
  const sql = `
    WITH [importação]]mensal]("id", "saldo") AS (SELECT id, saldo FROM importacao)
    MERGE INTO produtos AS p USING [importação]]mensal] AS i ON p.id = i.id
    WHEN MATCHED THEN UPDATE SET p.saldo = i.saldo;
  `;
  assert.equal(destructiveKeyword(sql), "MERGE");
});

test("ignora palavras, parênteses e separadores dentro de literais em CTEs", () => {
  for (const expression of [
    "'Don''t delete );'",
    "$$ DELETE ); $$",
    "$nota$ MERGE ); $nota$",
    String.raw`E'Don\'t update );'`,
    "q'[Don't delete );]'",
  ]) {
    const cte = `WITH notas AS (SELECT ${expression} AS texto FROM produtos)`;
    assert.equal(destructiveKeyword(`${cte} SELECT texto FROM notas;`), null, expression);
    assert.equal(
      destructiveKeyword(`${cte} UPDATE produtos SET observacao = (SELECT MAX(texto) FROM notas);`),
      "UPDATE",
      expression,
    );
  }
});

test("preserva SELECT com CTE e não confunde identificadores ou comentários com comandos", () => {
  for (const sql of [
    "",
    "-- DELETE\n/* UPDATE, MERGE */",
    'SELECT "UPDATE" FROM produtos',
    `WITH "delete"("a"")") AS (
      SELECT saldo FROM produtos /* UPDATE ) ; */ -- MERGE )
    )
    SELECT "a"")" FROM "delete";`,
    "WITH [merge]([a]])]) AS (SELECT saldo FROM produtos) SELECT [a]])] FROM [merge];",
    "WITH notas AS MATERIALIZED (SELECT 1 AS id) SELECT id FROM notas",
    "UPDATE2",
    "WITH notas AS (SELECT 1",
  ]) {
    assert.equal(destructiveKeyword(sql), null, sql);
  }
});

test("reconhece escrita MySQL atrás de comentários e CTEs com crases", () => {
  assert.equal(destructiveKeyword("# importar\r\nREPLACE INTO t VALUES (1)", "mysql"), "REPLACE");
  assert.equal(destructiveKeyword("WITH `um``;dois` AS (SELECT 1) UPDATE t SET n = 2", "mysql"), "UPDATE");
  assert.equal(destructiveKeyword(String.raw`WITH t AS (SELECT 'don\'t delete );') SELECT * FROM t`, "mysql"), null);
});
