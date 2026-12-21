import { DriverError } from "../adapters/types.js";

const MAX_SQL_CHARS = 100_000;

/**
 * Devolve uma única instrução, sem o ponto e vírgula final.
 * Comentários, textos e cifrões não contam como outro comando.
 */
export function singleStatement(sql: string, dialect?: "mysql"): string {
  if (sql.length > MAX_SQL_CHARS) {
    throw new DriverError("INVALID_CONFIG", "A instrução passa de 100 mil caracteres.");
  }

  let index = 0;
  const mysql = dialect === "mysql";
  let state: "code" | "line" | "block" | "single" | "double" | "backtick" | "dollar" = "code";
  let dollar = "";
  let sawToken = false;
  let end = sql.length;

  while (index < sql.length) {
    const current = sql[index] ?? "";
    const next = sql[index + 1] ?? "";

    if (state === "line") {
      if (current === "\n" || (mysql && current === "\r")) {
        state = "code";
      }
      index += 1;
      continue;
    }
    if (state === "block") {
      if (current === "*" && next === "/") {
        state = "code";
        index += 2;
        continue;
      }
      index += 1;
      continue;
    }
    if (state === "single" || state === "double" || state === "backtick") {
      const quote = state === "single" ? "'" : state === "double" ? '"' : "`";
      if ((current === quote && next === quote) || (mysql && state !== "backtick" && current === "\\" && next)) {
        index += 2;
        continue;
      }
      if (current === quote) {
        state = "code";
      }
      index += 1;
      continue;
    }
    if (state === "dollar") {
      if (sql.startsWith(dollar, index)) {
        state = "code";
        index += dollar.length;
        continue;
      }
      index += 1;
      continue;
    }

    if (lineComment(sql, index, mysql)) {
      state = "line";
      index += current === "#" ? 1 : 2;
      continue;
    }
    if (current === "/" && next === "*") {
      rejectExecutableComment(sql, index, mysql);
      state = "block";
      index += 2;
      continue;
    }
    if (current === "'") {
      state = "single";
      sawToken = true;
      index += 1;
      continue;
    }
    if (current === '"') {
      state = "double";
      sawToken = true;
      index += 1;
      continue;
    }
    if (mysql && current === "`") {
      state = "backtick";
      sawToken = true;
      index += 1;
      continue;
    }
    if (!mysql && current === "$") {
      const tag = dollarTag(sql, index);
      if (tag) {
        state = "dollar";
        dollar = tag;
        sawToken = true;
        index += tag.length;
        continue;
      }
    }
    if (current === ";") {
      end = index;
      const rest = skipIdle(sql, index + 1, mysql);
      if (rest < sql.length) {
        throw new DriverError("INVALID_CONFIG", "Execute uma instrução por vez.");
      }
      break;
    }
    if (!/\s/u.test(current)) {
      sawToken = true;
    }
    index += 1;
  }

  // Comentário de linha no fim do arquivo está completo, mesmo sem a quebra final.
  // Aspas, cifrão e bloco abertos continuam incompletos.
  if (state !== "code" && state !== "line") {
    throw new DriverError("INVALID_CONFIG", "A instrução SQL está incompleta.");
  }
  const statement = sql.slice(0, end).trim();
  if (!sawToken || statement === "") {
    throw new DriverError("INVALID_CONFIG", "Escreva uma instrução SQL.");
  }
  return statement;
}

const WRITE_SQL = new Set([
  "insert", "update", "delete", "merge", "drop", "alter", "create", "truncate",
  "grant", "revoke", "comment", "rename", "exec", "execute", "call",
]);

export function assertReadOnly(keyword: string, readOnly: boolean): void {
  if (readOnly && WRITE_SQL.has(keyword)) {
    throw new DriverError("INVALID_CONFIG", "A sessão está somente leitura.");
  }
}

const READ_HEAD = new Set(["select", "with", "show", "explain", "describe", "desc", "table", "values"]);
const BLOCKED_WORD = new Set([
  "insert", "update", "delete", "merge", "drop", "alter", "truncate", "grant", "revoke",
  "exec", "execute", "call", "copy", "load", "replace", "rename", "vacuum", "outfile",
  "dumpfile", "into", "set", "use", "begin", "commit", "rollback", "do", "lock",
  "refresh", "reindex", "cluster", "import", "backup", "restore", "kill", "shutdown",
  "handler", "prepare", "deallocate", "attach", "detach", "comment", "create",
]);

/** Uma consulta de leitura para o agente. Recusa gravação, trava e mais de um comando. */
export function readOnlyStatement(sql: string, dialect?: "mysql"): string {
  const statement = singleStatement(sql, dialect);
  const words = sqlWords(statement, dialect === "mysql");
  const head = words[0] ?? "";
  if (!READ_HEAD.has(head)) {
    throw new DriverError("INVALID_CONFIG", "O agente só executa consulta de leitura.");
  }
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index] ?? "";
    const next = words[index + 1] ?? "";
    if (word === "for" && (next === "update" || next === "share")) {
      throw new DriverError("INVALID_CONFIG", "O agente não trava linhas. Tire o FOR UPDATE da consulta.");
    }
    if (!BLOCKED_WORD.has(word)) {
      continue;
    }
    if (word === "create" && head === "show") {
      continue;
    }
    throw new DriverError("INVALID_CONFIG", "O agente só executa consulta de leitura.");
  }
  return statement;
}

const EXPLAIN_SUBJECTS = new Set(["select", "with", "show", "describe", "desc", "table", "values"]);

/** Plano seguro da assistente: aceita somente EXPLAIN simples de uma operação de leitura. */
export function explainReadOnlyStatement(sql: string, dialect?: "mysql"): string {
  const statement = readOnlyStatement(sql, dialect);
  const words = sqlWords(statement, dialect === "mysql");
  if (words.includes("analyze")) {
    throw new DriverError("INVALID_CONFIG", "EXPLAIN ANALYZE não é aceito automaticamente pela assistente.");
  }
  if (words[0] !== "explain" || !EXPLAIN_SUBJECTS.has(words[1] ?? "")) {
    throw new DriverError("INVALID_CONFIG", "O plano da assistente só aceita EXPLAIN de uma consulta de leitura.");
  }
  return statement;
}

export function leadingKeyword(statement: string, dialect?: "mysql"): string {
  let index = skipIdle(statement, 0, dialect === "mysql");
  let word = "";
  while (index < statement.length) {
    const current = statement[index] ?? "";
    if (!/[A-Za-z_]/.test(current)) {
      break;
    }
    word += current.toLowerCase();
    index += 1;
  }
  return word;
}

function sqlWords(sql: string, mysql: boolean): string[] {
  const words: string[] = [];
  let index = 0;
  let state: "code" | "line" | "block" | "single" | "double" | "backtick" | "dollar" = "code";
  let dollar = "";
  while (index < sql.length) {
    const current = sql[index] ?? "";
    const next = sql[index + 1] ?? "";
    if (state === "line") {
      if (current === "\n" || (mysql && current === "\r")) {
        state = "code";
      }
      index += 1;
      continue;
    }
    if (state === "block") {
      if (current === "*" && next === "/") {
        state = "code";
        index += 2;
        continue;
      }
      index += 1;
      continue;
    }
    if (state === "single" || state === "double" || state === "backtick") {
      const quote = state === "single" ? "'" : state === "double" ? '"' : "`";
      if ((current === quote && next === quote) || (mysql && state !== "backtick" && current === "\\" && next)) {
        index += 2;
        continue;
      }
      if (current === quote) {
        state = "code";
      }
      index += 1;
      continue;
    }
    if (state === "dollar") {
      if (sql.startsWith(dollar, index)) {
        state = "code";
        index += dollar.length;
        continue;
      }
      index += 1;
      continue;
    }
    if (lineComment(sql, index, mysql)) {
      state = "line";
      index += current === "#" ? 1 : 2;
      continue;
    }
    if (current === "/" && next === "*") {
      rejectExecutableComment(sql, index, mysql);
      state = "block";
      index += 2;
      continue;
    }
    if (current === "'") {
      state = "single";
      index += 1;
      continue;
    }
    if (current === '"') {
      state = "double";
      index += 1;
      continue;
    }
    if (mysql && current === "`") {
      state = "backtick";
      index += 1;
      continue;
    }
    if (!mysql && current === "$") {
      const tag = dollarTag(sql, index);
      if (tag) {
        state = "dollar";
        dollar = tag;
        index += tag.length;
        continue;
      }
    }
    if (/[A-Za-z_]/.test(current)) {
      let word = "";
      while (index < sql.length && /[A-Za-z_]/.test(sql[index] ?? "")) {
        word += (sql[index] ?? "").toLowerCase();
        index += 1;
      }
      words.push(word);
      continue;
    }
    index += 1;
  }
  return words;
}

function dollarTag(sql: string, index: number): string | null {
  let cursor = index + 1;
  while (cursor < sql.length) {
    const current = sql[cursor] ?? "";
    if (current === "$") {
      return sql.slice(index, cursor + 1);
    }
    if (!/[A-Za-z0-9_]/.test(current)) {
      return null;
    }
    cursor += 1;
  }
  return null;
}

function lineComment(sql: string, index: number, mysql: boolean): boolean {
  return (mysql && sql[index] === "#") ||
    (sql.startsWith("--", index) && (!mysql || /[\u0000-\u0020\u007f]/.test(sql[index + 2] ?? "")));
}

function rejectExecutableComment(sql: string, index: number, mysql: boolean): void {
  if (mysql && /^\/\*(?:!|M!)/i.test(sql.slice(index, index + 4))) {
    throw new DriverError("INVALID_CONFIG", "Comentários executáveis do MySQL não são aceitos pelo editor.");
  }
}

function skipIdle(sql: string, start: number, mysql = false): number {
  let index = start;
  while (index < sql.length) {
    const current = sql[index] ?? "";
    const next = sql[index + 1] ?? "";
    if (/\s/u.test(current)) {
      index += 1;
      continue;
    }
    if (lineComment(sql, index, mysql)) {
      index += current === "#" ? 1 : 2;
      while (index < sql.length && sql[index] !== "\n" && (!mysql || sql[index] !== "\r")) {
        index += 1;
      }
      continue;
    }
    if (current === "/" && next === "*") {
      rejectExecutableComment(sql, index, mysql);
      index += 2;
      while (index < sql.length && !(sql[index] === "*" && sql[index + 1] === "/")) {
        index += 1;
      }
      index = Math.min(sql.length, index + 2);
      continue;
    }
    break;
  }
  return index;
}
