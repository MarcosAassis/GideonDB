import assert from "node:assert/strict";
import test from "node:test";
import { enterInsertion } from "../src/features/query/indentEnter.ts";

function enter(sql, marker = "|") {
  const offset = sql.indexOf(marker);
  assert.notEqual(offset, -1, "marcador ausente");
  const source = sql.slice(0, offset) + sql.slice(offset + 1);
  const insertion = enterInsertion(source, offset);
  const next = source.slice(0, offset) + insertion.text + source.slice(offset);
  const cursor = offset + insertion.cursor;
  return next.slice(0, cursor) + "|" + next.slice(cursor);
}

test("Enter repete o recuo da linha", () => {
  assert.equal(enter("    select 1|"), "    select 1\n    |");
});

test("Enter dentro de parêntese na coluna zero acompanha o bloco", () => {
  assert.equal(enter("with q as (\nselect 1|"), "with q as (\nselect 1\n  |");
  assert.equal(enter("with q as (\nselect (\nx|"), "with q as (\nselect (\nx\n    |");
});

test("Enter depois de um parêntese aberto aumenta um nível", () => {
  assert.equal(enter("    select (|"), "    select (\n      |");
});

test("Enter entre o par aberto e o fechado separa os dois níveis", () => {
  assert.equal(enter("    select (|)"), "    select (\n      |\n    )");
});

test("linha em branco herda o recuo de cima e o parêntese ainda aberto", () => {
  assert.equal(enter("    select 1\n|"), "    select 1\n\n    |");
  assert.equal(enter("with q as (\nselect 1\n|"), "with q as (\nselect 1\n\n  |");
});

test("recuo maior que o do bloco é preservado", () => {
  assert.equal(enter("    select (\n        a|"), "    select (\n        a\n        |");
});

test("comentário, texto e cifrão não abrem nível", () => {
  assert.equal(enter("    select 1 -- (|"), "    select 1 -- (\n    |");
  assert.equal(enter("    select '('|"), "    select '('\n    |");
  assert.equal(enter("    select $$ ( $$|"), "    select $$ ( $$\n    |");
});

test("fecha parêntese, colchete e chave no nível de quem abriu", () => {
  assert.equal(enter("    select (\n        a\n    )|"), "    select (\n        a\n    )\n    |");
  assert.equal(enter("  values [|]"), "  values [\n    |\n  ]");
  assert.equal(enter("  do {|}"), "  do {\n    |\n  }");
});

test("parêntese sobrando não zera o recuo", () => {
  assert.equal(enter("    select 1\n    )|"), "    select 1\n    )\n    |");
});
