export interface EnterInsertion {
  text: string;
  cursor: number;
}

const closeOf: Record<string, string> = { ")": "(", "]": "[", "}": "{" };

function width(indent: string): number {
  let total = 0;
  for (const char of indent) total += char === "\t" ? 2 : 1;
  return total;
}

function unit(indent: string): string {
  return indent.length > 0 && /^[\t]+$/.test(indent) ? "\t" : "  ";
}

function deeper(indent: string): string {
  return indent + unit(indent);
}

function leadingWhitespace(line: string): string {
  return /^[ \t]*/.exec(line)?.[0] ?? "";
}

function previousIndent(sql: string, lineStart: number): string {
  let end = lineStart;
  while (end > 0) {
    const start = sql.lastIndexOf("\n", end - 2) + 1;
    const line = sql.slice(start, end - 1).replace(/\r$/, "");
    if (line.trim()) return leadingWhitespace(line);
    end = start;
  }
  return "";
}

interface Frame {
  opener: string;
  align: string;
  inside: string;
}

function scan(sql: string, offset: number): { state: string; frame: Frame | null } {
  let state = "code";
  let dollar = "";
  let lineIndent = "";
  let atLineStart = true;
  const stack: Frame[] = [];
  for (let index = 0; index < offset; index++) {
    const char = sql[index];
    const next = sql[index + 1];
    if (state === "line") {
      if (char === "\n") state = "code";
      else continue;
    } else if (state === "block") {
      if (char === "*" && next === "/") {
        state = "code";
        index++;
      }
      continue;
    } else if (state === "string") {
      if (char === "'" && next === "'") index++;
      else if (char === "'") state = "code";
      continue;
    } else if (state === "quote") {
      if (char === '"' && next === '"') index++;
      else if (char === '"') state = "code";
      continue;
    } else if (state === "backtick") {
      if (char === "`" && next === "`") index++;
      else if (char === "`") state = "code";
      continue;
    } else if (state === "dollar") {
      if (sql.startsWith(dollar, index)) {
        index += dollar.length - 1;
        state = "code";
      }
      continue;
    }
    if (char === "\r") continue;
    if (char === "\n") {
      lineIndent = "";
      atLineStart = true;
      continue;
    }
    if (atLineStart) {
      if (char === " " || char === "\t") {
        lineIndent += char;
        continue;
      }
      atLineStart = false;
    }
    if (char === "-" && next === "-") {
      state = "line";
      index++;
      continue;
    }
    if (char === "/" && next === "*") {
      state = "block";
      index++;
      continue;
    }
    if (char === "'") {
      state = "string";
      continue;
    }
    if (char === '"') {
      state = "quote";
      continue;
    }
    if (char === "`") {
      state = "backtick";
      continue;
    }
    if (char === "$") {
      const tag = /^\$[A-Za-z0-9_]*\$/.exec(sql.slice(index));
      if (tag) {
        dollar = tag[0];
        state = "dollar";
        index += dollar.length - 1;
        continue;
      }
    }
    if (char === "(" || char === "[" || char === "{") {
      const floor = stack.at(-1)?.inside ?? "";
      const align = width(lineIndent) >= width(floor) ? lineIndent : floor;
      stack.push({ opener: char, align, inside: deeper(align) });
      continue;
    }
    if ((char === ")" || char === "]" || char === "}") && stack.at(-1)?.opener === closeOf[char]) stack.pop();
  }
  return { state, frame: stack.at(-1) ?? null };
}

export function enterInsertion(sql: string, offset: number): EnterInsertion {
  const bounded = Math.max(0, Math.min(offset, sql.length));
  const lineStart = sql.lastIndexOf("\n", bounded - 1) + 1;
  const lineBreak = sql.indexOf("\n", bounded);
  const lineEnd = lineBreak < 0 ? sql.length : lineBreak;
  const line = sql.slice(lineStart, lineEnd).replace(/\r$/, "");
  const leading = leadingWhitespace(line);
  const column = bounded - lineStart;
  const capped = leading.slice(0, column);
  const contentful = line.trim().length > 0;
  const { state, frame } = scan(sql, bounded);
  const minimum = state === "code" && frame ? frame.inside : "";
  const inherited = contentful ? capped : previousIndent(sql, lineStart);
  const kept = width(inherited) >= width(minimum) ? inherited : minimum;
  const after = sql.slice(bounded, lineEnd);
  const closer = /^\s*([)\]}])/.exec(after)?.[1];
  const beforeCode = sql.slice(lineStart, bounded);
  if (state === "code" && frame && closer && closeOf[closer] === frame.opener && /[({\[]\s*$/.test(beforeCode)) {
    const text = `\n${frame.inside}\n${frame.align}`;
    return { text, cursor: 1 + frame.inside.length };
  }
  const text = `\n${kept}`;
  return { text, cursor: text.length };
}
