import assert from "node:assert/strict";
import test from "node:test";
import { splitStatements } from "./statements.ts";

test("separa instruções e ignora o ponto e vírgula final", () => {
  assert.deepEqual(splitStatements("select 1; select 2;"), ["select 1", "select 2"]);
  assert.deepEqual(splitStatements("  select 1;  -- fim\n"), ["select 1"]);
  assert.deepEqual(splitStatements(""), []);
  assert.deepEqual(splitStatements("   -- só comentário\n"), []);
});

test("não corta ponto e vírgula dentro de literal, identificador ou comentário", () => {
  assert.deepEqual(splitStatements("select ';'; select 2"), ["select ';'", "select 2"]);
  assert.deepEqual(splitStatements('select "a;b"; select 2'), ['select "a;b"', "select 2"]);
  assert.deepEqual(splitStatements("select $tag$ ; $tag$; select 2"), ["select $tag$ ; $tag$", "select 2"]);
  assert.deepEqual(splitStatements("select 'it''s; ok'; select 2"), ["select 'it''s; ok'", "select 2"]);
  assert.deepEqual(splitStatements("select 1 /* ; select 9 */ ; select 2"), ["select 1 /* ; select 9 */", "select 2"]);
});

test("respeita comentário de linha do MySQL e o GO do SQL Server", () => {
  assert.deepEqual(splitStatements("select 1; # até o fim\nselect 2", "mysql"), ["select 1", "select 2"]);
  assert.deepEqual(splitStatements("select 1 # até o fim", "mysql"), ["select 1 # até o fim"]);
  assert.deepEqual(splitStatements("select 1--2; select 2", "mysql"), ["select 1--2", "select 2"]);
  assert.deepEqual(splitStatements("select 1\nGO\nselect 2\nGO", "sqlserver"), ["select 1", "select 2"]);
  assert.deepEqual(splitStatements("select 1\n  GO -- lote\nselect 2", "sqlserver"), ["select 1", "select 2"]);
  assert.deepEqual(splitStatements("select go; select 2", "sqlserver"), ["select go", "select 2"]);
});
