const DESTRUCTIVE = new Set([
  "drop", "delete", "truncate", "alter", "update", "merge", "exec", "execute", "call",
]);
const MYSQL_WRITES = new Set(["insert", "replace", "rename", "load"]);

const IDENTIFIER = Symbol("identifier");
const LITERAL = Symbol("literal");
type Token = string | typeof IDENTIFIER | typeof LITERAL;
type NextToken = () => Token | undefined;

/** Identifica a operação principal para o diálogo de confirmação da interface. */
export function destructiveKeyword(sql: string, engine?: string): string | null {
  const mysql = engine === "mysql";
  const tokens = sqlTokens(sql, mysql);
  const next = () => tokens.next().value;
  const first = next();
  const word = first === "with" ? afterCtes(next) : first;
  return typeof word === "string" && (DESTRUCTIVE.has(word) || (mysql && MYSQL_WRITES.has(word))) ? word.toUpperCase() : null;
}

function afterCtes(next: NextToken): Token | undefined {
  let name = next();
  let token = next();
  if (name === "recursive" && token !== "as" && token !== "(") {
    name = token;
    token = next();
  }

  // nome [(colunas)] AS [ [NOT] MATERIALIZED ] (consulta) [, ...]
  while (name === IDENTIFIER || (typeof name === "string" && /^[\p{L}_#@]/u.test(name))) {
    if (token === "(") {
      if (!skipParentheses(next)) return;
      token = next();
    }
    if (token !== "as") return;
    token = next();
    if (token === "not") {
      token = next();
      if (token !== "materialized") return;
    }
    if (token === "materialized") token = next();
    if (token !== "(" || !skipParentheses(next)) return;

    token = next();
    if (token !== ",") return token;
    name = next();
    token = next();
  }
}

function skipParentheses(next: NextToken): boolean {
  let depth = 1;
  for (let token = next(); token !== undefined && token !== ";"; token = next()) {
    if (token === "(") depth += 1;
    if (token === ")" && --depth === 0) return true;
  }
  return false;
}

const WORD = /[\p{L}\p{M}\p{N}_$#@]+/uy;
const DOLLAR_QUOTE = /\$(?:[\p{L}_][\p{L}\p{M}\p{N}_]*)?\$/uy;
const ORACLE_QUOTE = /n?q'([^\s])/iyu;
const ORACLE_CLOSE = new Map([["[", "]"], ["{", "}"], ["(", ")"], ["<", ">"]]);

function* sqlTokens(sql: string, mysql: boolean): Generator<Token, undefined> {
  let index = 0;
  while (index < sql.length) {
    const current = sql[index];
    const next = sql[index + 1];
    if (/\s/u.test(current)) {
      index += 1;
      continue;
    }
    if ((mysql && current === "#") ||
        (current === "-" && next === "-" && (!mysql || /[\u0000-\u0020\u007f]/.test(sql[index + 2] ?? "")))) {
      index += current === "#" ? 1 : 2;
      while (index < sql.length && sql[index] !== "\n" && sql[index] !== "\r") {
        index += 1;
      }
      continue;
    }
    if (current === "/" && next === "*") {
      let depth = 1;
      index += 2;
      while (index < sql.length && depth > 0) {
        if (!mysql && sql.startsWith("/*", index)) {
          depth += 1;
          index += 2;
        } else if (sql.startsWith("*/", index)) {
          depth -= 1;
          index += 2;
        } else {
          index += 1;
        }
      }
      continue;
    }

    DOLLAR_QUOTE.lastIndex = index;
    ORACLE_QUOTE.lastIndex = index;
    const dollar = !mysql && current === "$" ? DOLLAR_QUOTE.exec(sql)?.[0] : undefined;
    const delimiter = mysql ? undefined : ORACLE_QUOTE.exec(sql)?.[1];
    const endMarker = dollar ?? (delimiter && `${ORACLE_CLOSE.get(delimiter) ?? delimiter}'`);
    if (endMarker) {
      const start = dollar ? DOLLAR_QUOTE.lastIndex : ORACLE_QUOTE.lastIndex;
      const end = sql.indexOf(endMarker, start);
      if (end === -1) return;
      index = end + endMarker.length;
      yield LITERAL;
      continue;
    }

    const escapeString = !mysql && (current === "e" || current === "E") && next === "'";
    if (current === "'" || current === '"' || (mysql ? current === "`" : current === "[") || escapeString) {
      const endQuote = current === "[" ? "]" : escapeString ? "'" : current;
      index = afterQuote(sql, index + (escapeString ? 2 : 1), endQuote, escapeString || (mysql && endQuote !== "`"));
      if (index === -1) return;
      yield endQuote === "'" || (mysql && endQuote === '"') ? LITERAL : IDENTIFIER;
      continue;
    }

    WORD.lastIndex = index;
    const word = WORD.exec(sql);
    if (word) {
      index = WORD.lastIndex;
      yield word[0].toLowerCase();
    } else {
      index += 1;
      yield current;
    }
  }
  return undefined;
}

function afterQuote(sql: string, index: number, endQuote: string, escapeString: boolean): number {
  while (index < sql.length) {
    if (escapeString && sql[index] === "\\") {
      index += 2;
      continue;
    }
    if (sql[index] === endQuote) {
      if (sql[index + 1] !== endQuote) return index + 1;
      index += 2;
      continue;
    }
    index += 1;
  }
  return -1;
}
