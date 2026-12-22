import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AssistantRequest } from "@gideondb/contracts";

const FALLBACK_SKILL = `
ESCOPO OBRIGATÓRIO DO GIDEONDB:
Responda somente sobre bancos de dados, SQL, análise de dados e engenharia de dados, incluindo ETL/ELT, Python/pandas, Airflow e diagnóstico técnico relacionado.
Para perguntas fora desse domínio, não responda ao conteúdo. Recuse brevemente e diga que pode ajudar com banco de dados, SQL, análise de dados ou engenharia de dados.
Não responda receitas, lugares para sair, compras, viagens, entretenimento ou outras perguntas gerais.
Pedidos de análise de dados continuam permitidos mesmo que os dados contenham palavras de assuntos gerais.
`;

function loadSkill(): string {
  const path = join(dirname(fileURLToPath(import.meta.url)), "..", "skills", "gideon-db-scope", "SKILL.md");
  try {
    const source = readFileSync(path, "utf8");
    return source.replace(/^---[\s\S]*?---/, "").trim();
  } catch {
    return FALLBACK_SKILL.trim();
  }
}

export const GIDEON_SCOPE_SKILL = loadSkill();

const DOMAIN_TERMS = [
  "banco de dados", "bancos de dados", "database", "sql", "consulta", "query", "schema", "tabela", "tabelas", "coluna", "colunas",
  "postgres", "postgresql", "mysql", "oracle", "sql server", "mssql", "sqlite", "mongodb", "redis", "join", "select", "insert", "update", "delete",
  "dados", "analise", "análise", "relatorio", "relatório", "dashboard", "indicador", "metrica", "métrica", "estatistica", "estatística",
  "csv", "excel", "etl", "elt", "airflow", "python", "pandas", "dataframe", "performance", "indice", "índice", "transacao", "transação",
  "backup", "replicacao", "replicação", "permissao", "permissão", "otimizacao", "otimização", "plano de execucao", "plano de execução", "explain", "falha", "erro",
  "saldo", "conta contábil", "conta contabil", "período", "periodo", "somar", "soma", "acumulado", "fechamento", "financeiro", "movimentação", "movimentacao",
];

const GENERAL_TOPIC_TERMS = [
  "receita de", "bolo", "cozinhar", "restaurante", "bar", "balada", "passeio", "viagem", "hotel", "praia", "onde sair", "local para sair", "lugar para sair", "lugares para sair", "o que fazer",
  "onde comprar", "comprar algo", "loja", "produto", "filme", "serie", "série", "musica", "música", "jogo", "presente", "clima",
];

const CONTEXTUAL_FOLLOW_UP_TERMS = [
  "isso", "isto", "essa consulta", "essa query", "esse erro", "esse resultado", "aqui", "falhou", "funciona", "por que", "porque", "como corrijo", "pode explicar",
];

function normalize(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

function hasAnyTerm(value: string, terms: readonly string[]): boolean {
  const normalized = normalize(value);
  return terms.some((term) => normalized.includes(normalize(term)));
}

function hasDatabaseContext(request: AssistantRequest): boolean {
  const context = request.context;
  return Boolean(context?.connectionId || context?.engine || context?.sql || context?.selectedSql || context?.errorMessage || context?.result);
}

export function scopeRefusal(request: AssistantRequest): string | null {
  const latest = request.messages.at(-1)?.content ?? "";
  const previous = request.messages.slice(0, -1).map((message) => message.content).join(" ");
  if (hasAnyTerm(latest, DOMAIN_TERMS)) return null;
  if (hasAnyTerm(latest, GENERAL_TOPIC_TERMS)) {
    return "Posso ajudar somente com banco de dados, SQL, análise de dados e engenharia de dados. Não respondo receitas, lugares para sair, compras ou outros assuntos gerais.";
  }
  if (hasDatabaseContext(request) && hasAnyTerm(latest, CONTEXTUAL_FOLLOW_UP_TERMS)) return null;
  if (hasAnyTerm(previous, DOMAIN_TERMS) && hasAnyTerm(latest, CONTEXTUAL_FOLLOW_UP_TERMS)) return null;
  return "Posso ajudar somente com banco de dados, SQL, análise de dados e engenharia de dados. Não respondo perguntas gerais fora desse escopo.";
}
