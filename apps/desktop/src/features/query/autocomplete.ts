import type { Catalog, CatalogSchema, Engine } from "@gideondb/contracts";
import { engineKeywords } from "@gideondb/dialects";
import type { CatalogScope } from "./catalogScope";

export const MAX_SUGGESTIONS = 80;

export interface CompletionContext {
  engine: Engine;
  database: string | null;
  catalog: Catalog | null;
  scope?: CatalogScope;
}

type SuggestionKind = "keyword" | "database" | "schema" | "table" | "column";
interface Suggestion {
  kind: SuggestionKind;
  label: string;
  insertText: string;
  filterText: string;
  detail?: string;
}

type Delimiter = '"' | "[" | "`";
interface Token {
  kind: "name" | "symbol" | "ignored";
  value: string;
  start: number;
  end: number;
  delimiter?: Delimiter;
  open?: boolean;
}

const namePattern = /[\p{L}_][\p{L}\p{N}\p{M}_$#]*/uy;
const mysqlNamePattern = /[\p{L}_][\p{L}\p{N}\p{M}_$]*/uy;
const numberPattern = /\d+(?:\.\d+)?/y;
const dollarPattern = /\$(?:[a-zA-Z_][\w]*)?\$/y;
const oracleQuotePattern = /n?q'([^\s])/iy;
const pairedDelimiters: Record<string, string> = { "[": "]", "(": ")", "{": "}", "<": ">" };
const lower = (name: string) => name.toLowerCase();
const closing = (delimiter: Delimiter) => delimiter === "[" ? "]" : delimiter;

function lex(sql: string, engine: Engine): Token[] {
  const tokens: Token[] = [];
  const mysql = engine === "mysql";
  const identifier = mysql ? mysqlNamePattern : namePattern;
  for (let start = 0, end = 0; start < sql.length; start = end) {
    const ch = sql[start];
    end = start + 1;
    if (/\s/.test(ch)) continue;
    oracleQuotePattern.lastIndex = start;
    const oracleQuote = engine === "oracle" && /[nq]/i.test(ch) ? oracleQuotePattern.exec(sql) : null;
    if ((mysql && ch === "#") ||
        (sql.startsWith("--", start) && (!mysql || /[\u0000-\u0020\u007f]/.test(sql[start + 2] ?? "")))) {
      while (end < sql.length && sql[end] !== "\n" && (!mysql || sql[end] !== "\r")) end++;
      tokens.push({ kind: "ignored", value: "", start, end, open: true });
    } else if (sql.startsWith("/*", start)) {
      end = start + 2;
      let depth = 1;
      while (depth && end < sql.length) {
        if (sql.startsWith("*/", end)) { depth--; end += 2; }
        else if (engine !== "oracle" && !mysql && sql.startsWith("/*", end)) { depth++; end += 2; }
        else end++;
      }
      tokens.push({ kind: "ignored", value: "", start, end, open: depth > 0 });
    } else if (oracleQuote) {
      const fence = oracleQuote[1];
      const close = sql.indexOf(`${pairedDelimiters[fence] ?? fence}'`, oracleQuotePattern.lastIndex);
      end = close < 0 ? sql.length : close + 2;
      tokens.push({ kind: "ignored", value: "", start, end, open: close < 0 });
    } else if (ch === "'" || ch === '"' || (ch === "`" && mysql) || (ch === "[" && engine === "sqlserver")) {
      const close = ch === "[" ? "]" : ch;
      const literal = ch === "'" || (mysql && ch === '"');
      const backslash = literal && (mysql || (engine === "postgres" && /[Ee]/.test(sql[start - 1] ?? "") &&
        tokens.at(-1)?.start === start - 1 && tokens.at(-1)?.end === start));
      let value = "";
      let open = true;
      while (end < sql.length) {
        const char = sql[end++];
        if (backslash && char === "\\" && end < sql.length) { end++; continue; }
        if (char === close && sql[end] !== close) { open = false; break; }
        if (char === close) end++;
        if (!literal) value += char;
      }
      tokens.push(literal
        ? { kind: "ignored", value: "", start, end, open }
        : { kind: "name", value, start, end, delimiter: ch as Delimiter, open });
    } else if (ch === "$" && engine === "postgres" && (dollarPattern.lastIndex = start, dollarPattern.test(sql))) {
      const tag = sql.slice(start, dollarPattern.lastIndex);
      const close = sql.indexOf(tag, dollarPattern.lastIndex);
      end = close < 0 ? sql.length : close + tag.length;
      tokens.push({ kind: "ignored", value: "", start, end, open: close < 0 });
    } else {
      identifier.lastIndex = numberPattern.lastIndex = start;
      const name = identifier.exec(sql)?.[0];
      const value = name ?? numberPattern.exec(sql)?.[0] ?? ch;
      end = start + value.length;
      tokens.push({ kind: name ? "name" : "symbol", value, start, end });
    }
  }
  return tokens;
}

const word = (token?: Token) => token?.kind === "name" && !token.delimiter ? lower(token.value) : "";
const symbol = (token: Token | undefined, value: string) => token?.kind === "symbol" && token.value === value;
const sourceWords = new Set(["from", "join", "into", "update", "table"]);
const keywordSets = Object.fromEntries(
  Object.entries(engineKeywords).map(([engine, list]) => [engine, new Set(list)]),
) as Record<Engine, Set<string>>;

function matchesName(name: string, token: Token, engine: Engine) {
  const wanted = token.value;
  if (engine === "sqlserver" || engine === "mysql") return lower(name) === lower(wanted);
  return name === (token.delimiter ? wanted : engine === "oracle" ? wanted.toUpperCase() : lower(wanted));
}

function named<T>(items: readonly T[], token: Token, engine: Engine, nameOf: (item: T) => string) {
  const matches = items.filter((item) => matchesName(nameOf(item), token, engine));
  // SQL Server pode usar collation sensível à caixa. Prefira grafia exata e nunca
  // escolha arbitrariamente entre dois nomes que só diferem na caixa.
  return matches.find((item) => nameOf(item) === token.value) ?? (matches.length === 1 ? matches[0] : undefined);
}

function identText(token: Token, engine: Engine): string {
  if (token.delimiter) return token.value;
  if (engine === "oracle") return token.value.toUpperCase();
  if (engine === "postgres") return token.value.toLowerCase();
  return token.value;
}

function sameIdent(left: Token, right: Token, engine: Engine) {
  return matchesName(identText(left, engine), right, engine);
}

interface Frame { start: number; end: number; depth: number }
interface Factor {
  alias: Token | null;
  table: Token[] | null;
  queryOpen: number | null;
  queryClose: number | null;
}
interface CteDef {
  name: Token;
  columns: string[] | null;
  open: number;
  close: number;
  scopeEnd: number;
}

function queryFrames(tokens: Token[]): Frame[] {
  const frames: Frame[] = [];
  const open: Frame[] = [];
  let depth = 0;
  const closeDeeper = (maxDepth: number, end: number) => {
    while (open.length && open[open.length - 1].depth > maxDepth) open.pop()!.end = end;
  };
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (symbol(token, "(")) { depth++; continue; }
    if (symbol(token, ")")) {
      depth--;
      closeDeeper(depth, i);
      continue;
    }
    if (depth === 0 && symbol(token, ";")) {
      closeDeeper(-1, i);
      continue;
    }
    const keyword = word(token);
    if (keyword !== "select" && keyword !== "update" && keyword !== "delete") continue;
    while (open.length && open[open.length - 1].depth === depth) open.pop()!.end = i;
    const frame = { start: i, end: tokens.length, depth };
    frames.push(frame);
    open.push(frame);
  }
  return frames;
}

function scopeEnd(tokens: Token[], from: number, depth: number): number {
  let current = depth;
  for (let i = from + 1; i < tokens.length; i++) {
    if (symbol(tokens[i], "(")) current++;
    else if (symbol(tokens[i], ")")) {
      current--;
      if (current < depth) return i;
    } else if (depth === 0 && symbol(tokens[i], ";")) return i;
  }
  return tokens.length;
}

function cteDefs(tokens: Token[], engine: Engine): CteDef[] {
  const defs: CteDef[] = [];
  let depth = 0;
  for (let i = 0; i < tokens.length; i++) {
    if (symbol(tokens[i], "(")) { depth++; continue; }
    if (symbol(tokens[i], ")")) { depth--; continue; }
    if (word(tokens[i]) !== "with") continue;
    const end = scopeEnd(tokens, i, depth);
    let pos = i + 1;
    if (word(tokens[pos]) === "recursive") pos++;
    while (pos < tokens.length) {
      const name = tokens[pos];
      if (name?.kind !== "name" || name.open) break;
      pos++;
      let columns: string[] | null = null;
      if (symbol(tokens[pos], "(") && word(tokens[pos + 1]) !== "select") {
        const saved = pos;
        pos++;
        const names: string[] = [];
        let list = true;
        while (tokens[pos] && !symbol(tokens[pos], ")")) {
          if (tokens[pos].kind === "name") names.push(identText(tokens[pos], engine));
          else if (!symbol(tokens[pos], ",")) { list = false; break; }
          pos++;
        }
        if (list && symbol(tokens[pos], ")")) {
          columns = names;
          pos++;
        } else pos = saved;
      }
      if (word(tokens[pos]) !== "as" || !symbol(tokens[pos + 1], "(")) break;
      pos += 2;
      const open = pos;
      let nested = 1;
      while (pos < tokens.length && nested) {
        if (symbol(tokens[pos], "(")) nested++;
        else if (symbol(tokens[pos], ")")) nested--;
        if (nested) pos++;
      }
      defs.push({ name, columns, open, close: pos, scopeEnd: end });
      pos++;
      if (!symbol(tokens[pos], ",")) break;
      pos++;
    }
  }
  return defs;
}

function enclosingFrame(frames: Frame[], index: number): Frame | undefined {
  let best: Frame | undefined;
  for (const frame of frames) {
    if (frame.start > index || index >= frame.end) continue;
    if (!best || frame.depth > best.depth || (frame.depth === best.depth && frame.start > best.start)) best = frame;
  }
  return best;
}

function frameInside(frames: Frame[], open: number, close: number): Frame | undefined {
  let best: Frame | undefined;
  for (const frame of frames) {
    if (frame.start < open || frame.start >= close) continue;
    if (!best || frame.depth < best.depth || (frame.depth === best.depth && frame.start < best.start)) best = frame;
  }
  return best;
}

const clauseEnd = new Set(["from", "where", "group", "order", "having", "union", "intersect", "except", "minus", "limit", "offset", "fetch", "set", "into", "returning"]);

function selectItems(tokens: Token[], frame: Frame): Token[][] {
  const items: Token[][] = [];
  let current: Token[] = [];
  let depth = 0;
  let started = false;
  for (let i = frame.start + 1; i < frame.end; i++) {
    const token = tokens[i];
    if (token.kind === "ignored") continue;
    if (!started && depth === 0 && word(token) === "top") {
      const next = tokens[i + 1];
      if (symbol(next, "(")) {
        let nested = 0;
        do {
          i++;
          if (symbol(tokens[i], "(")) nested++;
          else if (symbol(tokens[i], ")")) nested--;
        } while (nested && i + 1 < frame.end);
      } else if (next) i++;
      continue;
    }
    if (symbol(token, "(")) {
      depth++;
      started = true;
      current.push(token);
      continue;
    }
    if (symbol(token, ")")) {
      depth = Math.max(0, depth - 1);
      if (started) current.push(token);
      continue;
    }
    if (depth === 0 && clauseEnd.has(word(token))) break;
    if (depth === 0 && symbol(token, ",")) {
      if (current.length) items.push(current);
      current = [];
      started = true;
      continue;
    }
    if (!started && depth === 0 && (word(token) === "distinct" || word(token) === "all")) continue;
    started = true;
    current.push(token);
  }
  if (current.length) items.push(current);
  return items;
}

function outputName(item: Token[], engine: Engine): { kind: "star" } | { kind: "qualified-star"; qualifier: Token } | { kind: "name"; name: string } | null {
  const names = item.filter((token) => token.kind !== "ignored");
  if (names.length === 1 && names[0].value === "*") return { kind: "star" };
  if (names.length === 3 && names[0].kind === "name" && symbol(names[1], ".") && names[2].value === "*") {
    return { kind: "qualified-star", qualifier: names[0] };
  }
  let head = names;
  const last = names[names.length - 1];
  const prev = names[names.length - 2];
  if (word(prev) === "as" && last?.kind === "name") head = names.slice(0, -2);
  else if (last?.kind === "name" && prev && !symbol(prev, ".") && !keywordSets[engine].has(word(last)) && names.length > 1) {
    head = names.slice(0, -1);
  } else if (!(head.length % 2 === 1 && head.every((token, index) => index % 2 === 0 ? token.kind === "name" : symbol(token, ".")))) {
    return null;
  }
  if (word(prev) === "as" || (last?.kind === "name" && prev && !symbol(prev, ".") && names.length > 1 && head.length !== names.length)) {
    return { kind: "name", name: identText(last, engine) };
  }
  const column = head[head.length - 1];
  return column?.kind === "name" ? { kind: "name", name: identText(column, engine) } : null;
}

function readFactors(tokens: Token[], frame: Frame, engine: Engine): Factor[] {
  const factors: Factor[] = [];
  let depth = 0;
  let expect = word(tokens[frame.start]) === "update";
  const stop = new Set(["where", "group", "order", "having", "union", "intersect", "except", "minus", "limit", "offset", "fetch", "set", "returning", "window"]);
  for (let i = frame.start + 1; i < frame.end; i++) {
    const token = tokens[i];
    if (token.kind === "ignored") continue;
    if (symbol(token, "(")) {
      if (expect && depth === 0) {
        const open = i + 1;
        let nested = 1;
        let close = i;
        for (let j = open; j < frame.end && nested; j++) {
          if (symbol(tokens[j], "(")) nested++;
          else if (symbol(tokens[j], ")")) nested--;
          close = j;
        }
        let pos = close + 1;
        if (word(tokens[pos]) === "as") pos++;
        const alias = tokens[pos];
        const namedAlias = alias?.kind === "name" && !alias.open && !keywordSets[engine].has(word(alias)) ? alias : null;
        factors.push({ alias: namedAlias, table: null, queryOpen: open, queryClose: close });
        i = namedAlias ? pos : close;
        expect = false;
        continue;
      }
      depth++;
      continue;
    }
    if (symbol(token, ")")) { depth = Math.max(0, depth - 1); continue; }
    if (depth !== 0) continue;
    const keyword = word(token);
    if (stop.has(keyword)) { expect = false; continue; }
    if (keyword === "from" || keyword === "join" || keyword === "apply") { expect = true; continue; }
    if (symbol(token, ",")) { expect = true; continue; }
    if (!expect || token.kind !== "name" || token.open) continue;
    if (keyword === "only" || keyword === "lateral") continue;
    const parts = [token];
    let pos = i + 1;
    while (symbol(tokens[pos], ".") && tokens[pos + 1]?.kind === "name" && !tokens[pos + 1].open) {
      parts.push(tokens[pos + 1]);
      pos += 2;
    }
    if (symbol(tokens[pos], "(") || symbol(tokens[pos], "@") || symbol(tokens[pos], ".")) {
      expect = false;
      continue;
    }
    let aliasPos = pos;
    if (word(tokens[aliasPos]) === "as") aliasPos++;
    const alias = tokens[aliasPos];
    const namedAlias = alias?.kind === "name" && !alias.open && !keywordSets[engine].has(word(alias)) ? alias : null;
    factors.push({ alias: namedAlias, table: parts, queryOpen: null, queryClose: null });
    i = namedAlias ? aliasPos : pos - 1;
    expect = false;
  }
  return factors;
}

function factorMatches(factor: Factor, qualifier: Token, engine: Engine) {
  if (factor.alias) return sameIdent(factor.alias, qualifier, engine);
  const part = factor.table?.at(-1);
  return !!part && sameIdent(part, qualifier, engine);
}

function quoteIdent(engine: Engine, name: string, delimiter?: Delimiter) {
  if (!delimiter) {
    if (engine === "sqlserver") delimiter = "[";
    else if (engine === "mysql") delimiter = "`";
    else {
      const folded = engine === "postgres" ? lower(name) : name.toUpperCase();
      if (folded === name && /^[\p{L}_][\p{L}\p{N}\p{M}_$#]*$/u.test(name) &&
          (engine === "oracle" || !name.includes("#")) && !keywordSets[engine].has(lower(name))) return name;
      delimiter = '"';
    }
  }
  const close = closing(delimiter);
  return `${delimiter}${name.replaceAll(close, close + close)}${close}`;
}

type IndexedTable = { name: string; prefix: string };
type IndexedSchema = { schema: CatalogSchema; tables: IndexedTable[] };
const indexes = new WeakMap<CatalogSchema[], IndexedSchema[]>();

function index(schemas: CatalogSchema[]) {
  const cached = indexes.get(schemas);
  if (cached) return cached;
  const result = [...schemas].sort((a, b) => Number(a.system) - Number(b.system) || a.name.localeCompare(b.name)).map(
    (schema) => ({
      schema,
      tables: [...schema.tables].sort((a, b) => a.localeCompare(b)).map((name) => ({ name, prefix: lower(name) })),
    }),
  );
  indexes.set(schemas, result);
  return result;
}

/** Para um banco explícito, só retorna dados cuja origem é aquele banco. */
export function schemasForDatabase(catalog: Catalog | null, database: string | null) {
  if (!catalog) return undefined;
  if (database === null) return catalog.schemas;
  const entry = catalog.databases?.find((item) => item.name === database);
  if (entry?.loaded) return entry.schemas;
  if (!entry && catalog.currentDatabase === database) return catalog.schemas;
  return undefined;
}

export async function completeSql(
  sql: string,
  offset: number,
  context: CompletionContext,
  stillCurrent = () => true,
) {
  const { engine, catalog, scope } = context;
  const items: Suggestion[] = [];
  const pending: { suggestion: Suggestion; score: number; order: number }[] = [];
  let order = 0;
  let incomplete = false;
  const result = (start = offset, end = offset) => {
    if (items.length === 0 && pending.length > 0) {
      pending.sort((left, right) => right.score - left.score || left.order - right.order);
      incomplete = pending.length > MAX_SUGGESTIONS;
      for (const entry of pending.slice(0, MAX_SUGGESTIONS)) items.push(entry.suggestion);
    }
    return { items, start, end, incomplete };
  };
  if (sql.length > 100_000 || scope?.valid === false) return result();
  const tokens = lex(sql, engine);
  const following = tokens.findIndex((token) => token.end >= offset);
  const current = tokens[following];
  if (current?.kind === "ignored" && current.start < offset && (offset < current.end || current.open)) return result();
  const name = current?.kind === "name" && current.start <= offset && current.end >= offset ? current : undefined;
  const left = name ? name.start : offset;
  const right = name && !name.open ? name.end : offset;
  if (/[\r\n]/.test(sql.slice(left, right))) return result();
  const rawPrefix = sql.slice(left, offset);
  const delimiter = name?.delimiter;
  const close = delimiter && closing(delimiter);
  const barePrefix = delimiter && close
    ? (!name.open && offset === name.end ? rawPrefix.slice(1, -1) : rawPrefix.slice(1)).replaceAll(close + close, close)
    : rawPrefix;
  const prefix = lower(barePrefix);
  let previous = following < 0 ? tokens.length - 1 : following - (current.end <= offset && !name ? 0 : 1);
  // Comentários não participam da cadeia, mas Ranges nunca cobrem o comentário.
  const skipComments = () => {
    const comment = engine === "mysql" ? /^(?:#|--|\/\*)/ : /^(?:--|\/\*)/;
    while (tokens[previous]?.kind === "ignored" && comment.test(sql.slice(tokens[previous].start, tokens[previous].start + 2))) previous--;
  };
  skipComments();
  const qualifiers: Token[] = [];
  while (symbol(tokens[previous], ".")) {
    previous--;
    skipComments();
    const part = tokens[previous--];
    if (part?.kind !== "name" || part.open) return result(left, right);
    qualifiers.unshift(part);
    skipComments();
  }
  const source = sourceWords.has(word(tokens[previous]));
  const selected = engine === "sqlserver" ? context.database ?? catalog?.currentDatabase ?? null : null;
  const databases = catalog?.databases ?? [];
  const active = () => stillCurrent() && scope?.valid !== false;
  const findDatabase = (part: Token) => named(
    selected && !databases.some((database) => database.name === selected)
      ? [...databases.map(({ name }) => name), selected]
      : databases.map(({ name }) => name),
    part, engine, (value) => value,
  );
  async function getSchemas(database: string | null) {
    if (!active()) return [];
    const initial = schemasForDatabase(catalog, database);
    if (initial !== undefined) return initial;
    if (engine !== "sqlserver" || database === null) return [];
    return (await scope?.database(database).catch(() => undefined))?.schemas ?? [];
  }
  // Prefixo continua na frente. Identificadores também entram por trecho
  // (`pecas` em `gold_..._pecas`) ou por letras na mesma ordem.
  function similarity(folded: string): number {
    if (!prefix) return 800_000;
    if (folded === prefix) return 1_000_000;
    if (folded.startsWith(prefix)) return 800_000;
    if (prefix.length < 2) return 0;
    const at = folded.indexOf(prefix);
    if (at >= 0) return (folded[at - 1] === "_" ? 600_000 : 400_000) - at;
    if (prefix.length < 3) return 0;
    let cursor = 0;
    let gaps = 0;
    for (const ch of prefix) {
      const found = folded.indexOf(ch, cursor);
      if (found < 0) return 0;
      gaps += found - cursor;
      cursor = found + 1;
    }
    if (gaps > prefix.length * 4) return 0;
    return 200_000 - gaps;
  }
  function add(
    kind: SuggestionKind, text: string, detail?: string, parent?: string, folded = lower(text),
  ) {
    if (kind === "keyword" && delimiter) return true;
    const score = kind === "keyword"
      ? (!prefix || folded.startsWith(prefix) ? 800_000 : 0)
      : similarity(folded);
    if (!score) return true;
    const identifier = quoteIdent(engine, text, delimiter);
    pending.push({
      score,
      order: order++,
      suggestion: {
        kind,
        label: parent ? `${parent}.${text}` : text,
        detail,
        insertText: kind === "keyword" ? text : parent ? `${quoteIdent(engine, parent)}.${identifier}` : identifier,
        filterText: delimiter ? identifier : text,
      },
    });
    return true;
  }
  function addSchemas(schemas: CatalogSchema[]) {
    for (const { schema } of index(schemas)) {
      if (!add("schema", schema.name, schema.system ? "schema do sistema" : "schema")) break;
    }
  }
  function addTables(schemas: CatalogSchema[], namespace?: Token) {
    const groups = index(schemas);
    const found = namespace && named(groups, namespace, engine, ({ schema }) => schema.name);
    for (const { schema, tables } of namespace ? (found ? [found] : []) : groups) {
      for (const { name: table, prefix: folded } of tables) {
        if (!add("table", table, schema.name, namespace ? undefined : schema.name, folded)) return;
      }
    }
  }
  async function addColumns(parts: Token[]) {
    if (!scope) return;
    const [schemaToken, tableToken] = parts.slice(-2);
    const database = parts.length === 3 ? findDatabase(parts[0]) : selected;
    if ((engine === "sqlserver" && database == null) || !schemaToken || !tableToken) return;
    const schemas = await getSchemas(database ?? null);
    const schema = named(schemas, schemaToken, engine, (item) => item.name);
    const table = schema && named(schema.tables, tableToken, engine, (item) => item);
    if (!active() || !schema || !table) return;
    const columns = await scope.tableColumns({ database: database ?? null, schema: schema.name, table }).catch(() => undefined);
    if (!active()) return;
    for (const column of columns ?? []) {
      if (!add("column", column, `${schema.name}.${table}`)) break;
    }
  }
  const cursorIndex = following < 0 ? tokens.length - 1 : following;
  const frames = queryFrames(tokens);
  const definedCtes = cteDefs(tokens, engine);
  const visibleCte = (cte: CteDef) => cursorIndex > cte.close && cursorIndex < cte.scopeEnd;

  async function loadTable(parts: Token[]): Promise<{ names: string[]; detail: string } | null> {
    if (!scope || !parts.length) return null;
    let database = selected;
    let schemaName: string | undefined;
    let tableName: string | undefined;
    if (parts.length === 1) {
      const schemas = await getSchemas(selected);
      if (!active()) return null;
      const hits: { schema: string; table: string }[] = [];
      for (const item of schemas) {
        const table = named(item.tables, parts[0], engine, (value) => value);
        if (table) hits.push({ schema: item.name, table });
      }
      if (hits.length !== 1) return null;
      schemaName = hits[0].schema;
      tableName = hits[0].table;
    } else if (parts.length === 2 || (parts.length === 3 && engine === "sqlserver")) {
      if (parts.length === 3) {
        const found = findDatabase(parts[0]);
        if (!found) return null;
        database = found;
      }
      const schemas = await getSchemas(database ?? null);
      if (!active()) return null;
      const schema = named(schemas, parts[parts.length - 2], engine, (item) => item.name);
      const table = schema && named(schema.tables, parts[parts.length - 1], engine, (item) => item);
      if (!schema || !table) return null;
      schemaName = schema.name;
      tableName = table;
    } else return null;
    if (engine === "sqlserver" && database == null) return null;
    if (!schemaName || !tableName) return null;
    const columns = await scope.tableColumns({ database: database ?? null, schema: schemaName, table: tableName }).catch(() => undefined);
    if (!active() || !columns) return null;
    return { names: columns, detail: `${schemaName}.${tableName}` };
  }

  async function resolveFactor(factor: Factor, stack: string[]): Promise<{ names: string[]; detail: string } | null> {
    if (factor.queryOpen != null && factor.queryClose != null) {
      const inner = frameInside(frames, factor.queryOpen, factor.queryClose);
      if (!inner) return null;
      const names = await selectColumns(inner, stack);
      if (!active()) return null;
      return { names, detail: factor.alias ? identText(factor.alias, engine) : "subconsulta" };
    }
    const table = factor.table;
    if (!table?.length) return null;
    if (table.length === 1) {
      const cte = [...definedCtes].reverse().find((item) => visibleCte(item) && sameIdent(item.name, table[0], engine));
      if (cte) return resolveCte(cte, stack);
    }
    return loadTable(table);
  }

  async function resolveCte(cte: CteDef, stack: string[]): Promise<{ names: string[]; detail: string } | null> {
    const key = lower(identText(cte.name, engine));
    const detail = identText(cte.name, engine);
    if (stack.includes(key)) return cte.columns ? { names: cte.columns, detail } : null;
    if (cte.columns?.length) return { names: cte.columns, detail };
    const inner = frameInside(frames, cte.open, cte.close);
    if (!inner) return null;
    const names = await selectColumns(inner, [...stack, key]);
    if (!active()) return null;
    return { names, detail };
  }

  async function selectColumns(frame: Frame, stack: string[]): Promise<string[]> {
    if (stack.length > 12 || word(tokens[frame.start]) !== "select") return [];
    const names: string[] = [];
    let star = false;
    const qualified: Token[] = [];
    for (const item of selectItems(tokens, frame)) {
      const parsed = outputName(item, engine);
      if (!parsed) continue;
      if (parsed.kind === "star") star = true;
      else if (parsed.kind === "qualified-star") qualified.push(parsed.qualifier);
      else names.push(parsed.name);
    }
    if (star || qualified.length) {
      const factors = readFactors(tokens, frame, engine);
      const take = async (factor: Factor) => {
        const resolved = await resolveFactor(factor, stack);
        if (resolved) names.push(...resolved.names);
      };
      if (star) {
        for (const factor of factors) await take(factor);
      }
      for (const qualifier of qualified) {
        const matched = factors.filter((factor) => factorMatches(factor, qualifier, engine));
        if (matched.length === 1) await take(matched[0]);
      }
    }
    return active() ? names : [];
  }

  /** true quando o qualificador é um alias, tabela, CTE ou subconsulta desta consulta. */
  async function addScopeColumns(qualifier?: Token) {
    const frame = enclosingFrame(frames, cursorIndex);
    if (!frame) return false;
    const factors = readFactors(tokens, frame, engine);
    const matched = qualifier ? factors.filter((factor) => factorMatches(factor, qualifier, engine)) : factors;
    if (qualifier && matched.length !== 1) return matched.length > 1;
    const seen = new Set<string>();
    for (const factor of matched) {
      const resolved = await resolveFactor(factor, []);
      if (!active()) return true;
      for (const column of resolved?.names ?? []) {
        const key = lower(column);
        if (seen.has(key)) continue;
        seen.add(key);
        if (!add("column", column, resolved?.detail)) return true;
      }
    }
    return !!qualifier;
  }

  if (qualifiers.length === 0) {
    if (!source) await addScopeColumns();
    if (!active()) return result(left, right);
    const scopes = await getSchemas(selected);
    if (!active()) return result(left, right);
    const keywords = () => {
      for (const keyword of engineKeywords[engine]) {
        if (!add("keyword", keyword.toUpperCase(), undefined, undefined, keyword)) break;
      }
    };
    if (!source) keywords();
    for (const database of databases) {
      if (!add("database", database.name, database.system ? "banco do sistema" : "banco")) break;
    }
    addSchemas(scopes);
    addTables(scopes);
    if (source) keywords();
  } else if (qualifiers.length === 1) {
    const qualifier = qualifiers[0];
    const inferred = !source && await addScopeColumns(qualifier);
    if (!inferred) {
      const database = engine === "sqlserver" ? findDatabase(qualifier) : undefined;
      const schemas = await getSchemas(selected);
      if (!active()) return result(left, right);
      if (named(schemas, qualifier, engine, (item) => item.name)) {
        addTables(schemas, qualifier);
      } else if (database) {
        const target = await getSchemas(database);
        if (active()) addSchemas(target);
      }
    }
  } else if (qualifiers.length === 2) {
    const database = engine === "sqlserver" ? findDatabase(qualifiers[0]) : undefined;
    const schemas = !source && database ? await getSchemas(selected) : [];
    const schema = named(schemas, qualifiers[0], engine, (item) => item.name);
    const table = schema && named(schema.tables, qualifiers[1], engine, (item) => item);
    if (database && !table) {
      const target = await getSchemas(database);
      if (active()) addTables(target, qualifiers[1]);
    } else if (!source) {
      await addColumns(qualifiers);
    }
  } else if (qualifiers.length === 3 && engine === "sqlserver" && !source) {
    await addColumns(qualifiers);
  }
  return result(left, right);
}
