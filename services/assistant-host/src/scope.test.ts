import assert from "node:assert/strict";
import test from "node:test";
import type { AssistantRequest } from "@gideondb/contracts";
import { scopeRefusal } from "./scope.js";

function request(content: string, patch: Partial<AssistantRequest> = {}): AssistantRequest {
  return {
    requestId: "request-01",
    messages: [{ role: "user", content }],
    model: "auto",
    effort: "medium",
    ...patch,
  };
}

test("recusa assuntos gerais fora do GideonDB", () => {
  assert.match(scopeRefusal(request("qual a receita de um bolo?")) ?? "", /somente com banco de dados/i);
  assert.match(scopeRefusal(request("onde posso sair hoje?")) ?? "", /não respondo/i);
  assert.match(scopeRefusal(request("onde comprar algo barato?")) ?? "", /assuntos gerais/i);
});

test("permite SQL e análise de dados", () => {
  assert.equal(scopeRefusal(request("otimize esta consulta SQL")), null);
  assert.equal(scopeRefusal(request("analise as vendas de bolos por mês")), null);
  assert.equal(scopeRefusal(request("monte o saldo atual por conta e periodo, somando o saldo anterior ao saldo atual")), null);
});

test("permite perguntas curtas quando há contexto de consulta", () => {
  assert.equal(scopeRefusal(request("por que falhou?", { context: { sql: "select 1" } })), null);
  assert.match(scopeRefusal(request("qual é a capital?", { context: { sql: "select 1" } })) ?? "", /assuntos gerais|fora desse escopo/i);
});
