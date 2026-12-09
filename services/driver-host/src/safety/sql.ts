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

  if (state !== "code" && !(mysql && state === "line")) {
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
