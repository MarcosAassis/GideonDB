import assert from "node:assert/strict";
import test from "node:test";
import { credentialTarget, passwordFromBlob, readWindowsPassword } from "./credential.js";

test("o destino da credencial é o id seguido do serviço do Gideon", () => {
  assert.equal(credentialTarget("c1"), "c1.GideonDB");
  assert.throws(() => credentialTarget("id com espaço"), /inválido/);
});

test("credencial ausente responde sem senha e sem derrubar o processo", { skip: process.platform !== "win32" }, () => {
  assert.throws(() => readWindowsPassword("mcp-teste-ausente"), /Não há senha salva/);
});

test("lê a senha em UTF-16 sem devolvê-la numa mensagem de erro", () => {
  const secret = "p@ss wórd";
  const words = new Uint16Array(secret.length);
  for (let index = 0; index < secret.length; index += 1) {
    words[index] = secret.charCodeAt(index);
  }
  assert.equal(passwordFromBlob(new Uint8Array(words.buffer)), secret);
  assert.throws(() => passwordFromBlob(Uint8Array.of(1)), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message.includes(secret), false);
    return true;
  });
});
