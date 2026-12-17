import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import path from "node:path";

const ENGINES = new Set(["postgres", "oracle", "sqlserver", "mysql"]);
const DESTRUCTIVE = new Set([
  "insert", "update", "delete", "merge", "drop", "alter", "truncate", "create",
  "grant", "revoke", "exec", "execute", "call", "replace", "rename", "load",
]);
const PAGE_SIZE = 1000;

const sessions = new Set();
const owned = new Map();
let tools = null;

function dataDir() {
  const configured = process.env.GIDEONDB_DATA_DIR?.trim();
  if (configured) return configured;
  const appData = process.env.APPDATA?.trim();
  if (!appData) throw new Error("Abra o GideonDB no Windows ou defina GIDEONDB_DATA_DIR.");
  return path.join(appData, "com.gideondb.desktop");
}

function hostFile(name) {
  const root = process.env.GIDEONDB_HOST_ROOT?.trim();
  if (!root) throw new Error("O host de drivers do GideonDB não foi encontrado.");
  const file = path.join(root, "dist", name);
  if (!existsSync(file)) {
    throw new Error("O host de drivers desta instalação do GideonDB está incompleto. Atualize o aplicativo.");
  }
  return pathToFileURL(file).href;
}

async function loadTools() {
  if (tools) return tools;
  const registryModule = await import(hostFile("adapters/registry.js"));
  const credentialModule = await import(hostFile("mcp/credential.js"));
  const sqlModule = await import(hostFile("safety/sql.js"));
  tools = {
    registry: registryModule.createRegistry(),
    readWindowsPassword: credentialModule.readWindowsPassword,
    readOnlyStatement: sqlModule.readOnlyStatement,
    singleStatement: sqlModule.singleStatement,
    leadingKeyword: sqlModule.leadingKeyword,
  };
  return tools;
}

function hide(error, secret) {
  const message = error instanceof Error ? error.message : "Falha ao consultar.";
  if (secret && message.includes(secret)) return message.split(secret).join("••••");
  return message;
}

function asText(value) {
  return typeof value === "string" && value !== "" ? value : null;
}

function asNumber(value, fallback) {
  if (typeof value === "bigint") return Number(value);
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function asFlag(value) {
  return value === true || value === 1 || value === 1n;
}

function loadSqlite() {
  const getter = process.getBuiltinModule;
  const sqlite = getter?.("node:sqlite");
  if (!sqlite?.DatabaseSync) throw new Error("O Node do GideonDB não inclui node:sqlite.");
  return sqlite;
}

function withDatabase(read) {
  const file = path.join(dataDir(), "gideondb.sqlite");
  if (!existsSync(file)) throw new Error("Abra o GideonDB ao menos uma vez para criar as conexões locais.");
  const sqlite = loadSqlite();
  let db;
  try {
    db = new sqlite.DatabaseSync(file, { readOnly: true, timeout: 3000 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (/busy|locked/i.test(message)) {
      throw new Error("O arquivo local do GideonDB está ocupado. Tente de novo em alguns segundos.");
    }
    throw new Error("Não foi possível ler as conexões salvas do GideonDB.");
  }
  try {
    return read(db);
  } finally {
    db.close();
  }
}

const CONNECTION_SQL = `
  SELECT id, name, engine, host, port, database_name, schema_name, service_name, sid,
         connection_mode, username, ssl_mode, auth_mode, encrypt, trust_server_certificate,
         read_only, connect_timeout_secs, statement_timeout_secs, password_stored
  FROM connections
`;

function mapRow(record) {
  const engine = record.engine;
  if (typeof record.id !== "string" || typeof record.name !== "string" || typeof engine !== "string" || !ENGINES.has(engine)) {
    return null;
  }
  return {
    id: record.id,
    name: record.name,
    engine,
    host: typeof record.host === "string" ? record.host : "",
    port: asNumber(record.port, 0),
    databaseName: asText(record.database_name),
    schemaName: asText(record.schema_name),
    serviceName: asText(record.service_name),
    sid: asText(record.sid),
    connectionMode: asText(record.connection_mode),
    username: typeof record.username === "string" ? record.username : "",
    sslMode: asText(record.ssl_mode),
    authMode: asText(record.auth_mode),
    encrypt: asFlag(record.encrypt),
    trustServerCertificate: asFlag(record.trust_server_certificate),
    readOnly: asFlag(record.read_only),
    connectTimeoutSecs: asNumber(record.connect_timeout_secs, 15),
    statementTimeoutSecs: asNumber(record.statement_timeout_secs, 30),
    passwordStored: asFlag(record.password_stored),
  };
}

function listRows() {
  return withDatabase((db) => {
    const rows = db.prepare(`${CONNECTION_SQL} ORDER BY name COLLATE NOCASE`).all();
    return rows.flatMap((row) => {
      const mapped = mapRow(row);
      return mapped ? [mapped] : [];
    });
  });
}

function requireRow(id) {
  if (typeof id !== "string" || id === "") throw new Error("Identificador da conexão ausente.");
  const remembered = owned.get(id);
  if (remembered) return remembered;
  const row = withDatabase((db) => db.prepare(`${CONNECTION_SQL} WHERE id = ?`).get(id));
  const mapped = row ? mapRow(row) : null;
  if (!mapped) throw new Error("Esta conexão não está mais salva no GideonDB.");
  return mapped;
}

function inlineRow(raw) {
  if (!raw || typeof raw !== "object") throw new Error("Conexão da extensão inválida.");
  const mapped = mapRow({
    ...raw,
    database_name: raw.databaseName ?? raw.database_name,
    schema_name: raw.schemaName ?? raw.schema_name,
    service_name: raw.serviceName ?? raw.service_name,
    connection_mode: raw.connectionMode ?? raw.connection_mode,
    ssl_mode: raw.sslMode ?? raw.ssl_mode,
    auth_mode: raw.authMode ?? raw.auth_mode,
    trust_server_certificate: raw.trustServerCertificate ?? raw.trust_server_certificate,
    read_only: raw.readOnly ?? raw.read_only,
    connect_timeout_secs: raw.connectTimeoutSecs ?? raw.connect_timeout_secs,
    statement_timeout_secs: raw.statementTimeoutSecs ?? raw.statement_timeout_secs,
    password_stored: false,
  });
  if (!mapped) throw new Error("Conexão da extensão inválida.");
  owned.set(mapped.id, mapped);
  return mapped;
}

function resolveRow(params) {
  if (params && typeof params.connection === "object" && params.connection) return inlineRow(params.connection);
  return requireRow(params?.id);
}

function published(row) {
  return {
    id: row.id,
    name: row.name,
    engine: row.engine,
    host: row.host,
    port: row.port,
    database: row.databaseName ?? row.serviceName ?? row.sid,
    username: row.username,
    readOnly: row.readOnly,
    passwordStored: row.passwordStored,
    authMode: row.authMode,
  };
}

function buildConfig(row, password) {
  const shared = {
    host: row.host,
    port: row.port,
    username: row.username,
    password,
    connectTimeoutMs: Math.max(1, row.connectTimeoutSecs) * 1000,
    statementTimeoutMs: Math.max(1, row.statementTimeoutSecs) * 1000,
    readOnly: row.readOnly,
  };
  if (row.engine === "oracle") {
    return {
      ...shared,
      connectionMode: row.connectionMode === "sid" ? "sid" : "service",
      serviceName: row.serviceName ?? "",
      sid: row.sid ?? "",
      schema: row.schemaName ?? "",
    };
  }
  if (row.engine === "sqlserver") {
    return {
      ...shared,
      database: row.databaseName ?? "",
      authMode: row.authMode === "windows" ? "windows" : "sql",
      encrypt: row.encrypt,
      trustServerCertificate: row.trustServerCertificate,
    };
  }
  const sslMode = row.sslMode === "require" || row.sslMode === "verify-full" ? row.sslMode : "disable";
  return { ...shared, database: row.databaseName ?? "", sslMode };
}

const opening = new Map();

async function ensure(row, params) {
  if (sessions.has(row.id)) return loadTools();
  const pending = opening.get(row.id);
  if (pending) return pending;
  const job = (async () => {
    const current = await loadTools();
    if (sessions.has(row.id)) return current;
    return openSession(current, row, params);
  })();
  opening.set(row.id, job);
  try {
    return await job;
  } finally {
    opening.delete(row.id);
  }
}

async function openSession(current, row, params) {
  if (sessions.has(row.id)) return current;
  let password = "";
  if (params && typeof params.connection === "object" && params.connection) {
    password = typeof params.password === "string" ? params.password : "";
    if (row.authMode !== "windows" && password === "") throw new Error("Informe a senha desta conexão.");
  } else if (row.passwordStored) password = current.readWindowsPassword(row.id);
  else if (row.authMode !== "windows") throw new Error("Salve a senha desta conexão no GideonDB.");
  try {
    await current.registry.call("connect", {
      engine: row.engine,
      connectionId: row.id,
      config: buildConfig(row, password),
    });
    sessions.add(row.id);
    return current;
  } catch (error) {
    throw new Error(hide(error, password));
  }
}

function publicPage(page) {
  if (!page || typeof page !== "object" || !("columns" in page) || !("rows" in page)) {
    throw new Error("O host não devolveu o resultado.");
  }
  return {
    queryId: page.queryId,
    columns: page.columns,
    rows: page.rows,
    rowCount: page.rowCount,
    fetched: page.fetched,
    done: page.done,
    truncated: page.truncated,
    durationMs: page.durationMs,
    command: page.command,
  };
}

function databaseParam(row, database) {
  if (row.engine !== "sqlserver") return undefined;
  return typeof database === "string" && database !== "" ? database : undefined;
}

async function execute(params) {
  const row = resolveRow(params);
  const current = await loadTools();
  const dialect = row.engine === "mysql" ? "mysql" : undefined;
  const sql = typeof params?.sql === "string" ? params.sql : "";
  let statement;
  try {
    statement = row.readOnly ? current.readOnlyStatement(sql, dialect) : current.singleStatement(sql, dialect);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Falha ao consultar.";
    throw new Error(row.readOnly && /agente/.test(message)
      ? "Esta conexão está marcada como somente leitura no GideonDB."
      : message);
  }
  const keyword = current.leadingKeyword(statement, dialect);
  if (!row.readOnly && params?.confirm !== true && DESTRUCTIVE.has(keyword)) {
    return { needsConfirm: true, keyword: keyword.toUpperCase() };
  }
  const ready = await ensure(row, params);
  const database = databaseParam(row, params?.database);
  const requested = typeof params?.queryId === "string" ? params.queryId : "";
  const query = {
    engine: row.engine,
    connectionId: row.id,
    queryId: /^vscode-[A-Za-z0-9-]{1,80}$/.test(requested) ? requested : `vscode-${randomUUID()}`,
    sql: statement,
    pageSize: PAGE_SIZE,
  };
  if (database) query.database = database;
  return publicPage(await ready.registry.call("executeQuery", query));
}

async function handle(method, params) {
  if (method === "ping") return { pong: true };
  if (method === "listConnections") return listRows().map(published);
  if (method === "listCatalog") {
    const row = resolveRow(params);
    const ready = await ensure(row, params);
    const database = databaseParam(row, params?.database);
    if (row.engine === "sqlserver" && database) {
      return ready.registry.call("listDatabaseCatalog", { engine: row.engine, connectionId: row.id, database });
    }
    return ready.registry.call("listCatalog", { engine: row.engine, connectionId: row.id });
  }
  if (method === "listColumns") {
    const row = resolveRow(params);
    const ready = await ensure(row, params);
    const database = databaseParam(row, params?.database);
    const call = {
      engine: row.engine,
      connectionId: row.id,
      schema: params?.schema,
      table: params?.table,
    };
    if (database) call.database = database;
    return ready.registry.call("listTableColumns", call);
  }
  if (method === "execute") return execute(params);
  if (method === "fetch") {
    const row = resolveRow(params);
    const ready = await loadTools();
    return publicPage(await ready.registry.call("fetchPage", {
      engine: row.engine,
      connectionId: row.id,
      queryId: params?.queryId,
      offset: params?.offset,
    }));
  }
  if (method === "cancel") {
    const row = resolveRow(params);
    const ready = await loadTools();
    await ready.registry.call("cancelQuery", {
      engine: row.engine,
      connectionId: row.id,
      queryId: params?.queryId,
    });
    return { cancelled: true };
  }
  throw new Error(`Operação desconhecida: ${method}`);
}

function frame(id, ok, payload) {
  return JSON.stringify(ok ? { id, ok: true, result: payload } : { id, ok: false, error: { message: payload } });
}

let output = Promise.resolve();
function writeLine(line) {
  output = output.then(() => {
    process.stdout.write(`${line}\n`);
  });
}

let chain = Promise.resolve();

function accept(line) {
  let parsed;
  try {
    parsed = JSON.parse(line);
  } catch {
    writeLine(frame("", false, "Mensagem inválida."));
    return;
  }
  const id = typeof parsed.id === "string" ? parsed.id : "";
  const method = typeof parsed.method === "string" ? parsed.method : "";
  const run = () => handle(method, parsed.params).then(
    (result) => writeLine(frame(id, true, result)),
    (error) => writeLine(frame(id, false, error instanceof Error ? error.message : "Falha ao consultar.")),
  );
  if (method === "cancel" || method === "execute" || method === "fetch" || method === "listCatalog" || method === "listColumns") {
    void run();
    return;
  }
  chain = chain.then(run, run);
}

const input = createInterface({ input: process.stdin, crlfDelay: Infinity, terminal: false });
input.on("line", (line) => {
  if (line.trim()) accept(line);
});
