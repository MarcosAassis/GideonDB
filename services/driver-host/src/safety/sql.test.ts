import assert from "node:assert/strict";
import test from "node:test";
import { DriverError } from "../adapters/types.js";
import { leadingKeyword, singleStatement } from "./sql.js";

test("aceita um select com ponto e vírgula e comentário final", () => {
  assert.equal(singleStatement("  select 1;  -- fim\n"), "select 1");
  assert.equal(leadingKeyword("select 1"), "select");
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
