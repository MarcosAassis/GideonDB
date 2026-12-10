const DOLLAR_QUOTE = /\$(?:[\p{L}_][\p{L}\p{M}\p{N}_]*)?\$/uy;
const ORACLE_QUOTE = /n?q'([^\s])/iyu;
const ORACLE_CLOSE = new Map([["[", "]"], ["{", "}"], ["(", ")"], ["<", ">"]]);
const GO = /^go(?:[ \t]+\d+)?[ \t]*(?:--.*)?$/i;

/** Separa o script em instruções, sem cortar texto dentro de literal, identificador ou comentário. */
export function splitStatements(sql: string, engine?: string): string[] {
  const mysql = engine === "mysql";
  const statements: string[] = [];
  let start = 0;
  let index = 0;
  let meaningful = false;

  const emit = (end: number) => {
    if (meaningful) {
      const text = sql.slice(start, end).trim();
      if (text) statements.push(text);
    }
    meaningful = false;
  };

  while (index < sql.length) {
    const current = sql[index] ?? "";
    const next = sql[index + 1] ?? "";

    if (engine === "sqlserver" && atLineStart(sql, index) && isGo(sql, index)) {
      emit(index);
      index = afterLine(sql, index);
      start = index;
      continue;
    }

    if (/\s/u.test(current)) {
      index += 1;
      if (!meaningful) start = index;
      continue;
    }

    if ((mysql && current === "#") ||
        (current === "-" && next === "-" && (!mysql || /[\u0000-\u0020\u007f]/.test(sql[index + 2] ?? "")))) {
      index = afterLine(sql, index + (current === "#" ? 1 : 2));
      if (!meaningful) start = index;
      continue;
    }

    if (current === "/" && next === "*") {
      const end = afterBlock(sql, index, mysql);
      if (end === -1) {
        meaningful = true;
        emit(sql.length);
        return statements;
      }
      index = end;
      if (!meaningful) start = index;
      continue;
    }

    if (current === ";") {
      emit(index);
      index += 1;
      start = index;
      continue;
    }

    const literal = afterLiteral(sql, index, mysql);
    if (literal === -1) {
      meaningful = true;
      emit(sql.length);
      return statements;
    }
    if (literal !== null) {
      meaningful = true;
      index = literal;
      continue;
    }

    meaningful = true;
    index += 1;
  }

  emit(sql.length);
  return statements;
}

function atLineStart(sql: string, index: number): boolean {
  let cursor = index;
  while (cursor > 0 && (sql[cursor - 1] === " " || sql[cursor - 1] === "\t")) cursor -= 1;
  return cursor === 0 || sql[cursor - 1] === "\n" || sql[cursor - 1] === "\r";
}

function isGo(sql: string, index: number): boolean {
  const breakAt = sql.slice(index).search(/\r|\n/);
  const line = breakAt === -1 ? sql.slice(index) : sql.slice(index, index + breakAt);
  return GO.test(line.trim());
}

function afterLine(sql: string, index: number): number {
  while (index < sql.length && sql[index] !== "\n" && sql[index] !== "\r") index += 1;
  if (sql[index] === "\r" && sql[index + 1] === "\n") return index + 2;
  return Math.min(sql.length, index + 1);
}

function afterBlock(sql: string, index: number, mysql: boolean): number {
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
  return depth === 0 ? index : -1;
}

function afterLiteral(sql: string, index: number, mysql: boolean): number | null {
  const current = sql[index] ?? "";
  const next = sql[index + 1] ?? "";
  DOLLAR_QUOTE.lastIndex = index;
  ORACLE_QUOTE.lastIndex = index;
  const dollar = !mysql && current === "$" ? DOLLAR_QUOTE.exec(sql)?.[0] : undefined;
  const delimiter = mysql ? undefined : ORACLE_QUOTE.exec(sql)?.[1];
  const endMarker = dollar ?? (delimiter && `${ORACLE_CLOSE.get(delimiter) ?? delimiter}'`);
  if (endMarker) {
    const start = dollar ? DOLLAR_QUOTE.lastIndex : ORACLE_QUOTE.lastIndex;
    const end = sql.indexOf(endMarker, start);
    return end === -1 ? -1 : end + endMarker.length;
  }

  const escapeString = !mysql && (current === "e" || current === "E") && next === "'";
  if (current === "'" || current === '"' || (mysql ? current === "`" : current === "[") || escapeString) {
    const endQuote = current === "[" ? "]" : escapeString ? "'" : current;
    return afterQuote(sql, index + (escapeString ? 2 : 1), endQuote, escapeString || (mysql && endQuote !== "`"));
  }
  return null;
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
