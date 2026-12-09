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

/** Só aliases de FROM/JOIN simples, de tabelas explicitamente qualificadas. */
function aliasSource(tokens: Token[], before: number, qualifier: Token, engine: Engine): Token[] | undefined {
  let start = before;
  while (start >= 0 && !symbol(tokens[start], ";")) start--;
  if (word(tokens[++start]) !== "select") return;
  let depth = 0;
  let inFrom = false;
  let source: Token[] | undefined;
  for (let i = start + 1; i < tokens.length; i++) {
    const token = tokens[i];
    if (i === before + 1 && depth > 0) return;
    if (depth === 0 && symbol(token, ";")) break;
    if (symbol(token, "(")) { depth++; continue; }
    if (symbol(token, ")")) { depth--; continue; }
    if (depth !== 0) continue;
    const keyword = word(token);
    if (["union", "intersect", "except", "minus"].includes(keyword)) return;
    if (["where", "order", "group", "having", "offset", "fetch"].includes(keyword)) inFrom = false;
    if (inFrom && symbol(token, ",")) return;
    if (keyword !== "from" && keyword !== "join") continue;
    inFrom = true;
    const parts: Token[] = [];
    let pos = i + 1;
    while (tokens[pos]?.kind === "name" && !tokens[pos].open) {
      parts.push(tokens[pos++]);
      if (!symbol(tokens[pos], ".")) break;
      pos++;
    }
    if (parts.length === 0 || symbol(tokens[pos], "(") || symbol(tokens[pos], "@") || symbol(tokens[pos], ".")) return;
    const explicit = word(tokens[pos]) === "as";
    const alias = tokens[explicit ? pos + 1 : pos];
    if (alias?.kind !== "name" || alias.open || (!explicit && keywordSets[engine].has(word(alias)))) continue;
    const aliasName = alias.delimiter ? alias.value : engine === "oracle" ? alias.value.toUpperCase() : lower(alias.value);
    if (!matchesName(aliasName, qualifier, engine)) continue;
    if (source || (parts.length !== 2 && !(engine === "sqlserver" && parts.length === 3))) return;
    source = parts;
  }
  return source;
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
  let incomplete = false;
  const result = (start = offset, end = offset) => ({ items, start, end, incomplete });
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
  function add(
    kind: SuggestionKind, text: string, detail?: string, parent?: string, folded = lower(text),
  ) {
    if (!folded.startsWith(prefix) || (kind === "keyword" && delimiter)) return true;
    if (items.length >= MAX_SUGGESTIONS) {
      incomplete = true;
      return false;
    }
    const identifier = quoteIdent(engine, text, delimiter);
    items.push({
      kind,
      label: parent ? `${parent}.${text}` : text,
      detail,
      insertText: kind === "keyword" ? text : parent ? `${quoteIdent(engine, parent)}.${identifier}` : identifier,
      filterText: delimiter ? identifier : text,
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
  if (qualifiers.length === 0) {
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
    const alias = !source && previous >= 0 ? aliasSource(tokens, previous, qualifier, engine) : undefined;
    if (alias) {
      await addColumns(alias);
    } else {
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
