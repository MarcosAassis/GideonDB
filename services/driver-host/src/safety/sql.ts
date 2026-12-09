import { DriverError } from "../adapters/types.js";

const MAX_SQL_CHARS = 100_000;

/**
 * Devolve uma única instrução, sem o ponto e vírgula final.
 * Comentários, textos e cifrões não contam como outro comando.
 */
export function singleStatement(sql: string): string {
  if (sql.length > MAX_SQL_CHARS) {
    throw new DriverError("INVALID_CONFIG", "A instrução passa de 100 mil caracteres.");
  }

  let index = 0;
  let state: "code" | "line" | "block" | "single" | "double" | "dollar" = "code";
  let dollar = "";
  let sawToken = false;
  let end = sql.length;

  while (index < sql.length) {
    const current = sql[index] ?? "";
    const next = sql[index + 1] ?? "";

    if (state === "line") {
      if (current === "\n") {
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
    if (state === "single") {
      if (current === "'" && next === "'") {
        index += 2;
        continue;
      }
      if (current === "'") {
        state = "code";
      }
      index += 1;
      continue;
    }
    if (state === "double") {
      if (current === '"' && next === '"') {
        index += 2;
        continue;
      }
      if (current === '"') {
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

    if (current === "-" && next === "-") {
      state = "line";
      index += 2;
      continue;
    }
    if (current === "/" && next === "*") {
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
    if (current === "$") {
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
      const rest = skipIdle(sql, index + 1);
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

  if (state !== "code") {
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

export function leadingKeyword(statement: string): string {
  let index = skipIdle(statement, 0);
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

function skipIdle(sql: string, start: number): number {
  let index = start;
  while (index < sql.length) {
    const current = sql[index] ?? "";
    const next = sql[index + 1] ?? "";
    if (/\s/u.test(current)) {
      index += 1;
      continue;
    }
    if (current === "-" && next === "-") {
      index += 2;
      while (index < sql.length && sql[index] !== "\n") {
        index += 1;
      }
      continue;
    }
    if (current === "/" && next === "*") {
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
