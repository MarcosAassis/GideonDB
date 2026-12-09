import assert from "node:assert/strict";
import test from "node:test";
import { formatLog, redact, stripSecret } from "./redact.js";

test("redige senha aninhada sem alterar o objeto original", () => {
  const original = {
    engine: "postgres",
    config: { host: "localhost", password: "s3cret-horse", nested: { dbPassword: "outra" } },
  };
  const redacted = redact(original) as {
    config: { password: string; nested: { dbPassword: string }; host: string };
  };

  assert.equal(redacted.config.password, "***");
  assert.equal(redacted.config.nested.dbPassword, "***");
  assert.equal(redacted.config.host, "localhost");
  assert.equal(original.config.password, "s3cret-horse");
});

test("redige connection string e itens de lista", () => {
  const redacted = redact([
    { connectionString: "postgres://user:s3cret@localhost/app" },
    { name: "ok" },
  ]) as Array<Record<string, string>>;

  assert.equal(redacted[0]?.connectionString, "***");
  assert.equal(redacted[1]?.name, "ok");
});

test("o log de erro não carrega a senha", () => {
  const line = formatLog({
    method: "testConnection",
    params: { config: { password: "s3cret-horse", user: "app" } },
    message: "falhou",
  });

  assert.equal(line.includes("s3cret-horse"), false);
  assert.equal(line.includes("***"), true);
  assert.equal(line.includes("testConnection"), true);
});

test("remove o segredo de uma mensagem do driver", () => {
  assert.equal(stripSecret("falha s3cret-horse na rede", "s3cret-horse"), "falha *** na rede");
  assert.equal(stripSecret("sem segredo", ""), "sem segredo");
});
