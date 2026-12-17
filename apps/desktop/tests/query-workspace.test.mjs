import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const chromePath = [
  process.env.CHROME_BIN,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "/usr/bin/chromium",
  "/usr/bin/google-chrome",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].find((path) => path && existsSync(path));

const entry = "/query-workspace-fixture.mjs";
const fixture = `
  import { mockIPC } from "@tauri-apps/api/mocks";
  import { createElement as h, useState } from "react";
  import { createRoot } from "react-dom/client";
  import { flushSync } from "react-dom";
  import { QueryWorkspace } from "/src/features/query/QueryWorkspace.tsx";
  import { ensureMonaco } from "/src/features/query/monaco.ts";
  import "/src/app/styles.css";

  const connections = ["a", "b"].map((id) => ({
    id, name: "Conexão " + id, engine: "sqlserver", databaseName: "base_" + id,
    host: "localhost", username: "teste", port: 1433,
  }));
  const calls = [];
  const fileCalls = [];
  const sessionCalls = [];
  const replies = new Map();
  mockIPC((command, args = {}) => {
    if (command === "get_settings") return { theme: "dark", sidebarWidth: 300, connectTimeoutSecs: 15, statementTimeoutSecs: 30, newsSeenVersion: "1.0.15", mcpConnectionIds: [] };
    if (command === "list_connections") return connections;
    if (command === "mcp_clients") return [
      { client: "cursor", installed: true, path: "C:/Users/ana/.cursor/mcp.json" },
      { client: "vscode", installed: false, path: "C:/Users/ana/AppData/Roaming/Code/User/mcp.json" },
      { client: "claude", installed: false, path: "C:/Users/ana/AppData/Roaming/Claude/claude_desktop_config.json" },
      { client: "windsurf", installed: false, path: "C:/Users/ana/.codeium/windsurf/mcp_config.json" },
    ];
    if (command === "plugin:app|version") return "1.0.15";
    if (["list_groups", "list_favorites", "active_sessions", "list_history", "list_scripts", "list_script_groups"].includes(command)) return [];
    if (command === "plugin:dialog|open") return "C:/outras/consultas/pedidos.sql";
    if (command === "read_sql_file") return { name: "pedidos", sql: "SELECT arquivo", path: "C:/outras/consultas/pedidos.sql" };
    if (command === "create_script_group") {
      calls.push({ command, name: args.name });
      return { id: "grupo-1", name: args.name, sortOrder: 1, createdAt: "2026-12-10T00:00:00.000Z" };
    }
    if (command === "plugin:dialog|save") {
      fileCalls.push({ command, options: args.options });
      return "C:/fake/resultado." + args.options.filters[0].extensions[0];
    }
    if (command === "write_export_file") {
      fileCalls.push({ command, path: args.path, text: new TextDecoder().decode(Uint8Array.from(atob(args.contentsBase64), (char) => char.charCodeAt(0))) });
      return;
    }
    const { input } = args;
    const index = calls.push({ command, input }) - 1;
    if (!["execute_sql", "fetch_page", "cancel_sql"].includes(command)) {
      throw new Error("IPC inesperado: " + command);
    }
    return new Promise((resolve) => replies.set(index, resolve));
  });

  function Fixture() {
    const [pendingSql, setPendingSql] = useState(null);
    const [status, setStatus] = useState("");
    const [activeIds, setActiveIds] = useState(["a", "b"]);
    window.queryFixture = {
      calls,
      fileCalls,
      sessionCalls,
      reply(index, value) {
        const resolve = replies.get(index);
        if (!replies.delete(index)) throw new Error("IPC não pendente: " + index);
        resolve(value);
      },
      open(connectionId, scriptName, sql, database = null) {
        setPendingSql({ connectionId, scriptName, sql, database, token: performance.now() });
      },
      blank(connectionId) {
        setPendingSql({ connectionId, sql: "", token: performance.now(), forceNewTab: true });
      },
      click(name) {
        const button = [...document.querySelectorAll("button")].find((node) =>
          node.matches("[role=tab]")
            ? node.textContent.replace(/^Executando · /, "").startsWith(name)
            : node.textContent.trim() === name || node.getAttribute("aria-label") === name);
        if (!button || button.disabled) throw new Error("Botão indisponível: " + name);
        flushSync(() => button.click());
      },
      state() {
        return {
          tab: document.querySelector("[role=tab][aria-selected=true]")?.textContent,
          database: document.querySelector("select[aria-label='Base de dados da consulta']")?.value,
          error: document.querySelector(".query-result-content:not([hidden]) .banner, .query-result-messages:not([hidden]) .banner")?.textContent ?? null,
          rows: [...document.querySelectorAll(".query-result-content:not([hidden]) .result-grid tbody td")].map((cell) => cell.textContent),
          messages: document.querySelector(".query-result-messages:not([hidden])")?.textContent ?? null,
          status,
        };
      },
    };
    return h(QueryWorkspace, {
      connections, initialConnectionId: "a", selectedId: "a", activeIds,
      versions: {}, catalogs: {}, catalogScopes: {}, catalogStatus: {},
      pending: null, pendingSql, onPendingConsumed: () => setPendingSql(null),
      onConnect: ({ id }) => { sessionCalls.push(["connect", id]); setActiveIds([...activeIds, id]); },
      onDisconnect: ({ id }) => { sessionCalls.push(["disconnect", id]); setActiveIds(activeIds.filter((current) => current !== id)); },
      onStatus: setStatus, onTabDatabase: () => {}, shortcutsActive: true, persistTabs: false,
    });
  }
  const root = createRoot(document.getElementById("fixture"), {
    onUncaughtError: (error) => { window.fixtureError = error.stack ?? String(error); },
  });
  window.queryMonaco = ensureMonaco;
  window.flushMenu = (button) => flushSync(() => button.click());
  root.render(h(Fixture));
  window.mountShell = async (seed) => {
    const { App } = await import("/src/app/App.tsx");
    root.render(null);
    await new Promise((resolve) => {
      const waitGone = () => {
        if (document.querySelector(".shell, .query-workspace, .boot-skeleton")) requestAnimationFrame(waitGone);
        else requestAnimationFrame(resolve);
      };
      requestAnimationFrame(waitGone);
    });
    if (typeof seed === "string") localStorage.setItem("gideondb-open-tabs", seed);
    root.render(h(App));
  };
`;

async function waitFor(read, matches, description, timeout = 5_000) {
  const deadline = Date.now() + timeout;
  let actual;
  do {
    actual = await read();
    if (matches(actual)) return actual;
    await delay(50);
  } while (Date.now() < deadline);
  assert.fail(`${description}; último estado: ${JSON.stringify(actual)}`);
}

function connect(socket) {
  const requests = new Map();
  let id = 0;
  socket.addEventListener("message", ({ data }) => {
    const response = JSON.parse(data);
    const request = requests.get(response.id);
    if (!request) return;
    requests.delete(response.id);
    if (response.error) request.reject(new Error(response.error.message));
    else request.resolve(response.result);
  });
  socket.addEventListener("close", () => {
    for (const { reject } of requests.values()) reject(new Error("Chromium desconectado"));
    requests.clear();
  });
  return (method, params) => new Promise((resolve, reject) => {
    assert.equal(socket.readyState, WebSocket.OPEN);
    requests.set(++id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
}

test("QueryWorkspace: execução e cancelamento isolados por conexão", {
  skip: !chromePath && "Chrome/Edge não encontrado (defina CHROME_BIN)",
  timeout: 45_000,
}, async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "gideon-query-workspace-"));
  let server, chrome, closed, socket;
  t.after(async () => {
    try {
      socket?.close();
      chrome?.kill();
      await closed;
    } finally {
      await server?.close();
      await rm(temporary, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
    }
  });
  server = await createServer({
    root: fileURLToPath(new URL("../", import.meta.url)),
    configFile: false,
    cacheDir: join(temporary, "vite"),
    esbuild: { jsx: "automatic" },
    optimizeDeps: {
      noDiscovery: true,
      include: [
        "react", "react-dom", "react-dom/client", "react/jsx-dev-runtime",
        "lucide-react", "fflate", "@tauri-apps/api/core", "@tauri-apps/api/mocks", "@tauri-apps/plugin-dialog",
        "monaco-editor/editor/editor.api.js",
        "monaco-editor/editor/contrib/clipboard/browser/clipboard.js",
        "monaco-editor/editor/contrib/comment/browser/comment.js",
        "monaco-editor/editor/contrib/find/browser/findController.js",
        "monaco-editor/editor/contrib/multicursor/browser/multicursor.js",
        "monaco-editor/editor/contrib/suggest/browser/suggestController.js",
        "monaco-editor/editor/contrib/wordOperations/browser/wordOperations.js",
      ],
    },
    server: { host: "127.0.0.1", port: 0, hmr: false, watch: null },
    plugins: [{
      name: "query-workspace-fixture",
      configureServer({ middlewares }) {
        middlewares.use((request, response, next) => {
          if (request.url !== "/") return next();
          response.setHeader("Content-Type", "text/html; charset=utf-8");
          response.setHeader("Content-Security-Policy", "connect-src 'self'");
          response.end(`<!doctype html><meta charset="utf-8">
            <div id="fixture" style="height: 640px; display: flex"></div>
            <script type="module">import("${entry}").catch(error => { window.fixtureError = String(error); });</script>`);
        });
      },
      resolveId: (id) => id === entry ? `\0${entry}` : undefined,
      load: (id) => id === `\0${entry}` ? fixture : undefined,
    }],
  });
  await server.listen();
  const url = `http://127.0.0.1:${server.httpServer.address().port}`;
  chrome = spawn(chromePath, [
    "--headless", "--no-first-run", "--disable-background-networking", "--remote-debugging-port=0",
    `--user-data-dir=${join(temporary, "chrome")}`,
    ...(process.getuid?.() === 0 ? ["--no-sandbox"] : []),
    "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  closed = new Promise((resolve) => chrome.once("close", resolve));
  let output = "";
  let launchError;
  chrome.once("error", (error) => { launchError = error; });
  chrome.stderr.on("data", (chunk) => { output = (output + chunk).slice(-8_000); });
  const port = await waitFor(() => {
    if (launchError) throw launchError;
    assert.equal(chrome.exitCode, null, output);
    return output.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/)?.[1];
  }, Boolean, "Chromium não abriu a porta DevTools");
  const targets = await fetch(`http://127.0.0.1:${port}/json/list`, {
    signal: AbortSignal.timeout(5_000),
  }).then((response) => response.json());
  const page = targets.find((target) => target.type === "page");
  assert.ok(page, "Chromium não abriu uma página");
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await once(socket, "open");
  const send = connect(socket);
  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture: true });
    assert.ok(!exceptionDetails, exceptionDetails?.exception?.description ?? exceptionDetails?.text);
    return result.value;
  };
  const invoke = (method, ...args) => evaluate(`window.queryFixture.${method}(${args.map((arg) => JSON.stringify(arg)).join(",")})`);
  const calls = () => evaluate("window.queryFixture.calls");
  const expectCalls = (count) => waitFor(calls, (all) => all.length === count, `${count} chamadas IPC esperadas`);
  const state = () => invoke("state");
  const open = async (connectionId, name, sql, database) => {
    await invoke("open", connectionId, name, sql, database ?? null);
    return waitFor(state, ({ tab }) => tab?.startsWith(name), `Aba ${name} não abriu`);
  };
  const click = (name) => invoke("click", name);
  const replyPage = (index, queryId, value, { done = true, offset = 0 } = {}) => invoke("reply", index, {
    queryId, columns: [{ name: "valor", dataType: "text" }], rows: [[value]],
    rowCount: done ? offset + 1 : null, fetched: offset + 1, pageSize: 1_000, offset,
    truncated: false, done, durationMs: 1, command: "SELECT",
  });
  const expectExecute = ({ command, input }, connectionId, sql, database) => {
    assert.equal(command, "execute_sql");
    const { queryId, ...rest } = input;
    assert.ok(queryId);
    assert.deepEqual(rest, { connectionId, sql, database, pageSize: 1_000 });
    return queryId;
  };

  await send("Page.navigate", { url });
  await waitFor(() => evaluate(`(() => {
    if (window.fixtureError) throw new Error(window.fixtureError);
    return {
      tab: window.queryFixture?.state().tab,
      url: location.href,
      modules: performance.getEntriesByType("resource").slice(-5).map((entry) => entry.name),
    };
  })()`), ({ tab }) => Boolean(tab), "Fixture do QueryWorkspace não carregou", 20_000);

  const toolbar = () => evaluate(`(() => {
    const bar = document.querySelector(".query-toolbar");
    const editor = document.querySelector(".sql-editor-slot");
    const buttons = [...bar.querySelectorAll("button")];
    return {
      bars: document.querySelectorAll(".query-toolbar").length,
      aboveEditor: bar.nextElementSibling === editor,
      height: bar.offsetHeight,
      width: bar.clientWidth,
      contentWidth: bar.scrollWidth,
      controls: buttons.slice(0, 3).map((button) => [button.textContent.trim(), button.disabled]),
      selects: [...bar.querySelectorAll("select")].map((select) => select.getAttribute("aria-label")),
    };
  })()`);
  const initialToolbar = await toolbar();
  assert.equal(initialToolbar.bars, 1);
  assert.ok(initialToolbar.aboveEditor && initialToolbar.height <= 36, JSON.stringify(initialToolbar));
  assert.deepEqual(initialToolbar.controls, [["Executar", false], ["Cancelar", true], ["Desconectar", false]]);
  assert.deepEqual(initialToolbar.selects, ["Conexão da consulta", "Base de dados da consulta"]);
  const tabStrip = await evaluate(`(() => {
    const strip = document.querySelector(".query-tabs");
    const tab = strip.querySelector("[role=tab]");
    return {
      height: strip.offsetHeight,
      icon: !!tab.querySelector("svg.query-tab-symbol"),
      state: tab.querySelector(".query-tab-dot").dataset.state,
    };
  })()`);
  assert.ok(tabStrip.height <= 32);
  assert.deepEqual([tabStrip.icon, tabStrip.state], [true, "connected"]);

  const editorFocused = () => evaluate("document.querySelector('.sql-editor')?.contains(document.activeElement) ?? false");
  const queryContext = () => evaluate(`(() => {
    const value = (label) => document.querySelector("select[aria-label='" + label + "']")?.value ?? "";
    return { connection: value("Conexão da consulta"), database: value("Base de dados da consulta") };
  })()`);
  await waitFor(editorFocused, Boolean, "O editor não recebeu o cursor ao abrir");
  await evaluate(`(() => {
    const select = document.querySelector("select[aria-label='Conexão da consulta']");
    const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, "value").set;
    setter.call(select, "b");
    select.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  await waitFor(queryContext, ({ connection, database }) => connection === "b" && database === "base_b", "A consulta atual não passou para a conexão b");
  await click("Nova aba");
  await waitFor(
    async () => ({ ...(await queryContext()), tab: (await state()).tab, focused: await editorFocused() }),
    ({ connection, database, tab, focused }) => connection === "b" && database === "base_b" && tab?.startsWith("Consulta 2") && focused,
    "A nova aba não herdou a conexão da consulta atual nem o cursor",
  );
  await click("Fechar Consulta 2");
  await invoke("blank", "a");
  await waitFor(
    async () => ({ ...(await queryContext()), tab: (await state()).tab, focused: await editorFocused() }),
    ({ connection, database, tab, focused }) => connection === "b" && database === "base_b" && tab?.startsWith("Consulta 2") && focused,
    "Nova consulta pedida para outra conexão não acompanhou a aba atual",
  );
  await click("Fechar Consulta 2");
  await evaluate(`(() => {
    const select = document.querySelector("select[aria-label='Conexão da consulta']");
    const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, "value").set;
    setter.call(select, "a");
    select.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  await waitFor(queryContext, ({ connection }) => connection === "a", "A consulta não voltou para a conexão a");

  await open("a", "Primeira A", "SELECT 101");
  await click("Executar");
  const a = expectExecute((await expectCalls(1))[0], "a", "SELECT 101", "base_a");
  assert.deepEqual((await toolbar()).controls, [["Executar", true], ["Cancelar", false], ["Desconectar", true]]);
  await replyPage(0, a, "primeira página A", { done: false });
  assert.deepEqual((await expectCalls(2))[1], {
    command: "fetch_page", input: { connectionId: "a", queryId: a, offset: 1 },
  });

  await open("b", "Consulta B", "SELECT 202");
  await click("Executar");
  const b = expectExecute((await expectCalls(3))[2], "b", "SELECT 202", "base_b");
  assert.notEqual(a, b);

  // Simula abrir um script salvo cujo banco difere do padrão da conexão.
  const reopened = await open("a", "Script em A", "SELECT 303", "base_salva");
  assert.equal(reopened.database, "base_salva");
  const selectedTab = () => evaluate("document.querySelector('.query-tabs [role=tab][aria-selected=true]')?.textContent ?? ''");
  await evaluate("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', ctrlKey: true, bubbles: true, cancelable: true }))");
  await waitFor(selectedTab, (text) => text.includes("Primeira A"), "Ctrl+Tab não foi para a próxima consulta");
  await evaluate("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))");
  await waitFor(selectedTab, (text) => text.includes("Script em A"), "Ctrl+Shift+Tab não voltou para a consulta anterior");
  await click("Executar");
  const script = expectExecute((await expectCalls(4))[3], "a", "SELECT 303", "base_salva");
  assert.notEqual(script, a, "A segunda consulta da mesma conexão não pode reutilizar a consulta em andamento");

  await click("Primeira A");
  await click("Cancelar");
  assert.deepEqual((await expectCalls(5))[4], {
    command: "cancel_sql", input: { connectionId: "a", queryId: a },
  });
  await replyPage(1, a, "resposta tardia A", { offset: 1 });
  await click("Consulta B");
  assert.match((await state()).tab, /^Executando · Consulta B/);
  await replyPage(2, b, "resultado B");
  await waitFor(state, ({ tab, rows }) => tab?.startsWith("Consulta B") && rows.includes("resultado B"),
    "B não terminou normalmente enquanto outra consulta da conexão A seguia");

  await invoke("reply", 4, null);
  await click("Primeira A");
  const canceled = await waitFor(state, ({ tab, status }) => tab?.startsWith("Primeira A") && status === "Consulta cancelada.",
    "Cancelamento de A não foi concluído");
  assert.deepEqual(canceled.rows, ["primeira página A"], "A resposta tardia não deve aparecer após cancelar");

  await replyPage(3, script, "resultado do script");
  await click("Script em A");
  const finished = await waitFor(state, ({ rows }) => rows.includes("resultado do script"), "A consulta paralela de A não apareceu");
  assert.equal(finished.error, null);
  await click("Consulta B");
  assert.deepEqual((await state()).rows, ["resultado B"]);
  assert.equal((await calls()).length, 5);

  await click("Mensagens");
  assert.deepEqual((await state()).rows, []);
  assert.equal((await state()).messages, "SELECT · 0,001 s · 1 linha");
  await click("Resultados");
  assert.deepEqual((await state()).rows, ["resultado B"]);
  const layout = await evaluate(`(() => {
    const grid = document.querySelector(".result-grid");
    const rail = document.querySelector(".result-grid-rail");
    const tabs = document.querySelector(".query-result-tabs");
    return {
      contentWidth: grid.offsetWidth, scrollWidth: grid.parentElement.offsetWidth,
      railRight: rail.getBoundingClientRect().left >= grid.getBoundingClientRect().right,
      railBelow: rail.getBoundingClientRect().top >= tabs.getBoundingClientRect().bottom,
    };
  })()`);
  assert.ok(layout.contentWidth < layout.scrollWidth);
  assert.ok(layout.railRight && layout.railBelow);
  assert.match((await state()).status, /SELECT · 1 linha · 0,001 s/);
  await waitFor(
    () => evaluate("document.querySelector('.query-elapsed-bar')?.textContent ?? ''"),
    (text) => /^\d+(,\d)? s$/.test(text),
    "O tempo da consulta não permaneceu abaixo da grade",
  );
  assert.equal(await evaluate("document.querySelector('.query-pager')"), null);
  await evaluate("document.querySelector('.result-grid-rail [aria-label=\"Salvar como XML\"]').click()");
  const [dialog, written] = await waitFor(() => evaluate("queryFixture.fileCalls"), (all) => all.length === 2, "A exportação XML não chegou à API");
  assert.deepEqual(dialog.options.filters, [{ name: "XML", extensions: ["xml"] }]);
  assert.equal(written.path, "C:/fake/resultado.xml");
  assert.ok(written.text.includes("<row><cell>resultado B</cell></row>"));
  await click("Exibir resultado");
  assert.equal(await evaluate("document.querySelector('.query-result') === null"), true);
  await evaluate("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', ctrlKey: true, cancelable: true }))");
  await waitFor(state, ({ rows }) => rows.includes("resultado B"), "Ctrl+R não restaurou os resultados");
  await click("Exibir resultado");
  await click("Primeira A");
  await waitFor(state, ({ rows }) => rows.includes("primeira página A"), "Ocultar a grade de uma aba também ocultou a da outra");
  await click("Consulta B");
  assert.equal(await evaluate("document.querySelector('.query-result') === null"), true, "A grade oculta voltou ao trocar de aba");
  await click("Executar");
  const shownAgain = expectExecute((await expectCalls(6))[5], "b", "SELECT 202", "base_b");
  await replyPage(5, shownAgain, "resultado B de novo");
  await waitFor(state, ({ rows }) => rows.includes("resultado B de novo"), "Executar não reabriu a grade oculta");

  await open("b", "Lote B", "SELECT 501;\nSELECT 502");
  await click("Executar");
  const firstBatch = expectExecute((await expectCalls(7))[6], "b", "SELECT 501", "base_b");
  await replyPage(6, firstBatch, "lote 1");
  const secondBatch = expectExecute((await expectCalls(8))[7], "b", "SELECT 502", "base_b");
  await replyPage(7, secondBatch, "lote 2");
  await waitFor(
    () => evaluate("[...document.querySelectorAll('.result-sets .result-grid')].length"),
    (count) => count === 2,
    "Os dois resultados não apareceram empilhados",
  );
  assert.deepEqual((await state()).rows, ["lote 1", "lote 2"]);
  assert.equal(await evaluate(`(() => {
    const grids = [...document.querySelectorAll(".result-sets .result-grid")];
    const tops = grids.map((grid) => grid.getBoundingClientRect().top);
    return tops.length === 2 && tops[1] > tops[0];
  })()`), true);
  await click("Maximizar grade");
  await waitFor(
    () => evaluate("[...document.querySelectorAll('.result-sets .result-grid')].length"),
    (count) => count === 1,
    "Maximizar não ocultou o outro resultado",
  );
  assert.deepEqual((await state()).rows, ["lote 1"]);
  await click("Mostrar os outros resultados");
  await waitFor(
    () => evaluate("[...document.querySelectorAll('.result-sets .result-grid')].map((grid) => grid.textContent)"),
    (grids) => grids.length === 2 && grids[0].includes("lote 1") && grids[1].includes("lote 2"),
    "O segundo clique não devolveu os resultados empilhados",
  );
  await evaluate(`(() => {
    const editor = window.queryMonaco().editor.getEditors()[0];
    editor.setSelection({ startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: editor.getModel().getLineMaxColumn(1) });
    editor.focus();
  })()`);
  await click("Executar");
  const selectedOnly = expectExecute((await expectCalls(9))[8], "b", "SELECT 501", "base_b");
  await replyPage(8, selectedOnly, "só a seleção");
  await waitFor(state, ({ rows }) => rows.includes("só a seleção"), "A seleção não foi a única consulta executada");
  assert.equal(await evaluate("document.querySelectorAll('.query-result-content .result-grid').length"), 1);
  await evaluate(`(() => {
    const editor = window.queryMonaco().editor.getEditors()[0];
    editor.focus();
    editor.setPosition({ lineNumber: 1, column: 8 });
  })()`);
  await send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37, modifiers: 2 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37, modifiers: 2 });
  await waitFor(
    () => evaluate("window.queryMonaco().editor.getEditors()[0].getPosition().column"),
    (column) => column === 1,
    "Ctrl+seta não pulou a palavra",
  );
  await evaluate(`(() => {
    const editor = window.queryMonaco().editor.getEditors()[0];
    editor.focus();
    editor.setPosition({ lineNumber: 1, column: 1 });
  })()`);
  await send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40, modifiers: 9 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40, modifiers: 9 });
  await waitFor(
    () => evaluate("window.queryMonaco().editor.getEditors()[0].getSelections().length"),
    (count) => count === 2,
    "Shift+Alt+seta não marcou outro ponto de edição",
  );
  await evaluate(`(() => {
    const editor = window.queryMonaco().editor.getEditors()[0];
    editor.focus();
    editor.setSelection(editor.getModel().getFullModelRange());
  })()`);
  await send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "k", code: "KeyK", windowsVirtualKeyCode: 75, modifiers: 2 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "k", code: "KeyK", windowsVirtualKeyCode: 75, modifiers: 2 });
  await send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "c", code: "KeyC", windowsVirtualKeyCode: 67, modifiers: 2 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "c", code: "KeyC", windowsVirtualKeyCode: 67, modifiers: 2 });
  await waitFor(
    () => evaluate("window.queryMonaco().editor.getEditors()[0].getModel().getLineContent(1)"),
    (line) => line.startsWith("--"),
    "Ctrl+K+C não comentou a linha",
  );
  await send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "k", code: "KeyK", windowsVirtualKeyCode: 75, modifiers: 2 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "k", code: "KeyK", windowsVirtualKeyCode: 75, modifiers: 2 });
  await send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "u", code: "KeyU", windowsVirtualKeyCode: 85, modifiers: 2 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "u", code: "KeyU", windowsVirtualKeyCode: 85, modifiers: 2 });
  await waitFor(
    () => evaluate("window.queryMonaco().editor.getEditors()[0].getModel().getLineContent(1)"),
    (line) => line.startsWith("SELECT"),
    "Ctrl+K+U não retirou o comentário",
  );
  await click("Consulta B");

  await click("Desconectar");
  assert.deepEqual((await toolbar()).controls, [["Executar", false], ["Cancelar", true], ["Conectar", false]]);
  assert.match((await state()).tab, /— desconectado$/);
  assert.equal(await evaluate("document.querySelector('.query-tab.active .query-tab-dot').dataset.state"), "disconnected");
  await click("Conectar");
  assert.deepEqual(await evaluate("queryFixture.sessionCalls"), [["disconnect", "b"], ["connect", "b"]]);
  assert.deepEqual((await state()).rows, ["resultado B de novo"]);
  await evaluate(`(() => {
    const active = document.querySelector(".query-tabs [aria-selected=true]");
    active.focus();
    active.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true }));
  })()`);
  await waitFor(state, ({ tab }) => tab?.startsWith("Primeira A"), "Home não ativou a primeira aba");
  assert.equal(await evaluate("document.activeElement.getAttribute('aria-selected')"), "true");

  await evaluate("window.mountShell()");
  const shellState = () => evaluate(`(() => {
    if (window.fixtureError) throw new Error(window.fixtureError);
    const nav = document.querySelector(".activity");
    return nav && {
      first: nav.firstElementChild.getAttribute("aria-label"),
      images: nav.querySelectorAll("img").length,
      columns: getComputedStyle(nav.parentElement).gridTemplateColumns.split(" "),
    };
  })()`);
  const shell = await waitFor(shellState, Boolean, "Aplicativo não carregou a navegação", 15_000);
  assert.deepEqual([shell.first, shell.images, ...shell.columns.slice(0, 2)], ["Conexões", 0, "40px", "300px"]);
  await evaluate("document.querySelector('.activity button[aria-label=\"Conexões\"]').click()");
  const collapsed = await waitFor(shellState, ({ columns }) => columns.length === 2, "Navegação não recolheu o painel");
  assert.equal(collapsed.columns[0], "40px");
  await evaluate("document.querySelector('.activity button[aria-label=\"Agente\"]').click()");
  const agent = await waitFor(shellState, ({ columns }) => columns.length === 3, "O painel do agente não abriu");
  assert.equal(agent.columns[1], "300px");
  assert.equal(await evaluate("document.querySelector('.panel-title span').textContent"), "Agente");
  assert.equal(await evaluate("!!document.querySelector('.workspace .query-workspace, .workspace')"), true);
  await waitFor(
    () => evaluate("document.querySelector('.agent-client-head .agent-badge')?.textContent"),
    (text) => text === "Adicionado",
    "O Cursor não mostrou que o GideonDB já está adicionado",
  );
  await evaluate("document.querySelector('.agent-client button').click()");
  await waitFor(
    () => evaluate("document.querySelector('.dialog h2')?.textContent"),
    (title) => title === "Editar Cursor",
    "O diálogo de edição não abriu",
  );
  await evaluate("[...document.querySelectorAll('.dialog button')].find((button) => button.textContent === 'Cancelar').click()");
  await waitFor(
    () => evaluate("document.querySelector('[role=dialog], .dialog') === null"),
    Boolean,
    "O diálogo de edição não fechou",
  );
  await evaluate("document.querySelector('.activity button[aria-label=\"Conexões\"]').click()");
  await waitFor(
    () => evaluate("document.querySelector('.panel-title span')?.textContent"),
    (title) => title === "Conexões",
    "O painel de conexões não voltou",
  );

  const menuClick = (name, action) => evaluate(`(() => {
    const root = document.querySelector(".top-menu");
    const selected = [...root.querySelectorAll(".top-menu-section > button")].find((button) => button.textContent === ${JSON.stringify(name)});
    if (selected.getAttribute("aria-expanded") !== "true") flushMenu(selected);
    if (${JSON.stringify(action ?? null)} === null) return;
    const choice = [...root.querySelectorAll('[role=menuitem]')].find((button) => button.firstElementChild.textContent === ${JSON.stringify(action ?? null)});
    if (!choice || choice.disabled) throw new Error("Comando indisponível: " + ${JSON.stringify(action ?? null)});
    flushMenu(choice);
  })()`);
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.top-menu-section > button')].map(button => button.textContent)"), ["Arquivo", "Editar", "Ver", "Ajuda"]);
  assert.equal(await evaluate("!!document.querySelector('.top-menu .top-mark')"), true);
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.window-controls button')].map(button => button.getAttribute('aria-label'))"), ["Minimizar", "Maximizar", "Fechar"]);
  assert.equal(await evaluate("getComputedStyle(document.querySelector('.top-menu')).gridTemplateColumns.split(' ').length"), 4);
  await menuClick("Editar");
  assert.equal(await evaluate("[...document.querySelectorAll('[role=menuitem]')].every(button => button.disabled)"), true);
  await menuClick("Arquivo", "Nova consulta");
  const queryCount = () => evaluate("document.querySelectorAll('.query-tabs [role=tab]').length");
  await waitFor(queryCount, (count) => count === 1, "Arquivo → Nova consulta não abriu o editor");
  await menuClick("Arquivo", "Nova consulta");
  await waitFor(queryCount, (count) => count === 2, "A segunda consulta não abriu uma nova aba");
  await menuClick("Arquivo", "Fechar aba");
  await waitFor(queryCount, (count) => count === 1, "Arquivo → Fechar aba não funcionou");
  await menuClick("Arquivo", "Nova consulta");
  await waitFor(queryCount, (count) => count === 2, "A consulta para o teste de Ctrl+W não abriu");
  await evaluate("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', code: 'KeyW', ctrlKey: true, bubbles: true, cancelable: true }))");
  await waitFor(queryCount, (count) => count === 1, "Ctrl+W não fechou a aba atual");
  await menuClick("Editar", "Localizar no editor");
  await waitFor(() => evaluate("!!document.querySelector('.find-widget.visible')"), Boolean, "O comando Localizar não abriu a busca do editor");
  await send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await menuClick("Editar", "Selecionar tudo no editor");
  await send("Input.insertText", { text: "SELECT 1" });
  const editorText = () => evaluate("document.querySelector('.view-lines').textContent.replaceAll('\\u00a0', ' ').trim()");
  await waitFor(editorText, (text) => text === "SELECT 1", "A edição do SQL não foi registrada");
  await menuClick("Editar", "Desfazer");
  await waitFor(editorText, (text) => text !== "SELECT 1", "Editar → Desfazer não funcionou");
  await menuClick("Editar", "Refazer");
  await waitFor(editorText, (text) => text === "SELECT 1", "Editar → Refazer não funcionou");
  await send("Browser.grantPermissions", { origin: url, permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"] });
  await menuClick("Editar", "Selecionar tudo no editor");
  await menuClick("Editar", "Copiar");
  await waitFor(() => evaluate("navigator.clipboard.readText()"), (text) => text.trim() === "SELECT 1", "Editar → Copiar não colocou o SQL na área de transferência");
  await menuClick("Editar", "Recortar");
  await waitFor(editorText, (text) => !text, "Editar → Recortar não retirou o SQL selecionado");
  await menuClick("Editar", "Colar");
  await waitFor(editorText, (text) => text === "SELECT 1", "Editar → Colar não restaurou o SQL");
  await menuClick("Ver", "Ocultar resultados");
  await waitFor(() => evaluate("!document.querySelector('.query-result')"), Boolean, "Ver não ocultou os resultados");
  await menuClick("Ver", "Mostrar resultados");
  await waitFor(() => evaluate("!!document.querySelector('.query-result')"), Boolean, "Ver não reabriu os resultados");
  await evaluate("window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, cancelable: true }))");
  await waitFor(() => evaluate("document.querySelector('[role=dialog][aria-label=\"Salvar script\"]')?.textContent ?? ''"), (text) => text.includes("Escolher pasta") && text.includes("Novo grupo"), "Ctrl+S não abriu o diálogo de script com pasta e grupo");
  await evaluate("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))");
  await menuClick("Arquivo", "Abrir arquivo SQL…");
  await waitFor(editorText, (text) => text.includes("SELECT arquivo"), "O arquivo SQL de outra pasta não abriu no editor");
  assert.match(await evaluate("document.querySelector('.query-tabs [aria-selected=true]')?.textContent ?? ''"), /pedidos/);
  await menuClick("Ajuda", "Sobre o GideonDB");
  await waitFor(() => evaluate("document.querySelector('[role=dialog][aria-label=\"Sobre o GideonDB\"]')?.textContent"), (text) => text?.includes("Versão 1.0.15"), "Sobre não exibiu a versão corrente");
  await evaluate("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))");
  await evaluate(`(() => {
    const editor = document.querySelector(".sql-editor");
    const rect = editor.getBoundingClientRect();
    editor.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: rect.left + 24, clientY: rect.top + 24, button: 2 }));
  })()`);
  await waitFor(
    () => evaluate("document.querySelector('.workspace-menu')?.textContent ?? ''"),
    (text) => text.includes("Recortar") && text.includes("Paleta de comandos") && !text.includes("Inspecionar"),
    "O clique direito na consulta abriu o menu do navegador",
  );
  await evaluate("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))");
  await waitFor(() => evaluate("!document.querySelector('.workspace-menu')"), Boolean, "Escape não fechou o menu da consulta");
  await evaluate("document.querySelector('.activity button[aria-label=\"Favoritos\"]').click()");
  await waitFor(() => evaluate("document.querySelector('.history-view h1')?.textContent"), (text) => text === "Favoritos", "A tela de favoritos não abriu");
  await evaluate("[...document.querySelectorAll('button')].find((button) => button.textContent.trim() === 'Novo grupo').click()");
  await waitFor(() => evaluate("document.querySelector('[role=dialog][aria-label=\"Novo grupo\"] input') === document.activeElement"), Boolean, "O nome do grupo não ficou em foco");
  await evaluate(`new Promise((resolve) => {
    const input = document.querySelector('[role=dialog][aria-label="Novo grupo"] input');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(input, "Corpore");
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    setTimeout(() => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }));
      resolve(input.value);
    }, 0);
  })`);
  await waitFor(
    () => evaluate("window.queryFixture.calls.some((call) => call.command === 'create_script_group' && call.name === 'Corpore') && !document.querySelector('[role=dialog][aria-label=\"Novo grupo\"]')"),
    Boolean,
    "Enter não criou o grupo",
  );

  await menuClick("Ajuda", "Configurar atalhos de teclado");
  await waitFor(
    () => evaluate("document.querySelector('[role=dialog][aria-label=\"Atalhos de teclado\"]')?.textContent ?? ''"),
    (text) => text.includes("F5") && text.includes("Ctrl+Enter") && text.includes("Ctrl+Espaço") && text.includes("Comentar linha") && text.includes("Salvar grade como CSV"),
    "A configuração não listou os atalhos existentes",
  );
  await evaluate("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))");
  await waitFor(
    () => evaluate("document.querySelector('[role=dialog][aria-label=\"Atalhos de teclado\"]') === null"),
    Boolean,
    "O diálogo de atalhos não fechou",
  );

  await evaluate("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', ctrlKey: true, shiftKey: true, cancelable: true }))");
  await waitFor(() => evaluate("document.activeElement?.getAttribute('role')"), (role) => role === "combobox", "Ctrl+Shift+P não focou a paleta");
  await waitFor(
    () => evaluate("[...document.querySelectorAll('.top-palette [role=option]')].map((button) => button.textContent).join('\\n')"),
    (text) => text.includes("Executar consulta") && text.includes("F5") && text.includes("Ctrl+Enter") && text.includes("Ctrl+K Ctrl+C"),
    "A paleta não listou os atalhos existentes",
  );
  await evaluate("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', ctrlKey: true, cancelable: true }))");
  assert.equal(await evaluate("!!document.querySelector('.query-result')"), true, "Atalhos do editor não devem atuar com a paleta aberta");
  await send("Input.insertText", { text: "historico" });
  await waitFor(() => evaluate("[...document.querySelectorAll('.top-palette [role=option]')].map(button => button.textContent)"),
    (items) => items.length === 1 && items[0].includes("Histórico de consultas"), "A paleta não encontrou a ação sem acento");
  await evaluate("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))");
  await waitFor(() => evaluate("document.querySelector('.history-view h1')?.textContent === 'Histórico' && !document.querySelector('.top-palette')"), Boolean, "A paleta não abriu o histórico");
  await evaluate("document.querySelector('.activity button[aria-label=\"Conexões\"]').click()");
  await waitFor(queryCount, (count) => count >= 1, "As consultas não voltaram com a tela de conexões");
  for (let guard = 0; guard < 6 && await queryCount() > 0; guard += 1) {
    const before = await queryCount();
    await evaluate("document.querySelector('.tab-close')?.click()");
    await waitFor(queryCount, (count) => count === before - 1, "Não foi possível fechar todas as consultas");
  }
  assert.equal(await queryCount(), 0, "Ainda restou uma consulta aberta");
  await evaluate(`(() => {
    const blank = document.querySelector(".query-blank");
    const rect = blank.getBoundingClientRect();
    blank.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: rect.left + 30, clientY: rect.top + 40, button: 2 }));
  })()`);
  await waitFor(
    () => evaluate("document.querySelector('.workspace-menu')?.textContent ?? ''"),
    (text) => text.includes("Nova consulta") && text.includes("Novo arquivo de texto") && text.includes("Abrir arquivo SQL") && text.includes("Dividir à direita") && !text.includes("Inspecionar"),
    "A área sem consultas não abriu o menu esperado",
  );
  assert.match(await evaluate("document.querySelector('.query-welcome')?.textContent ?? ''"), /Mostrar todos os comandos/);
  assert.match(await evaluate("document.querySelector('.query-welcome')?.textContent ?? ''"), /Abrir a pasta/);
  assert.match(await evaluate("document.querySelector('.query-welcome')?.textContent ?? ''"), /Não Associado/);
  await evaluate("[...document.querySelectorAll('.workspace-menu [role=menuitem]')].find((button) => button.textContent.includes('Dividir à direita')).click()");
  await waitFor(
    () => evaluate(`(() => {
      const panes = [...document.querySelectorAll(".query-pane")];
      const editors = panes.map((pane) => pane.querySelector(".sql-editor")?.getBoundingClientRect());
      return {
        panes: panes.length,
        toolbars: document.querySelectorAll(".query-toolbar").length,
        sideBySide: editors.length === 2 && editors[1].left >= editors[0].right - 8,
      };
    })()`),
    (value) => value.panes === 2 && value.toolbars === 2 && value.sideBySide,
    "Dividir à direita não mostrou duas consultas lado a lado",
  );
  await evaluate(`(() => {
    const editors = [...window.queryMonaco().editor.getEditors()].sort((left, right) =>
      left.getContainerDomNode().getBoundingClientRect().left - right.getContainerDomNode().getBoundingClientRect().left);
    editors[0].setValue("esquerda");
    editors[1].setValue("direita");
    editors[0].focus();
    editors[0].setPosition({ lineNumber: 1, column: 9 });
  })()`);
  await send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await waitFor(
    () => evaluate(`(() => {
      const editors = [...window.queryMonaco().editor.getEditors()].sort((left, right) =>
        left.getContainerDomNode().getBoundingClientRect().left - right.getContainerDomNode().getBoundingClientRect().left);
      return { left: editors[0].getValue(), right: editors[1].getValue(), focus: editors[0].hasTextFocus() };
    })()`),
    (value) => value.left.replaceAll("\r\n", "\n") === "esquerda\n" && value.right === "direita" && value.focus,
    "Enter na consulta da esquerda foi para a outra aba",
  );
  await evaluate("document.querySelector('.query-pane [aria-label=\"Juntar telas\"]').click()");
  await waitFor(() => evaluate("document.querySelectorAll('.query-pane').length"), (count) => count === 1, "Juntar telas não voltou para uma consulta");
  await evaluate(`(() => {
    const tab = document.querySelector(".query-tabs [role=tab]");
    const pane = document.querySelector(".query-pane");
    const start = tab.getBoundingClientRect();
    const rect = pane.getBoundingClientRect();
    const point = (type, x, y, buttons) => tab.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 1, button: 0, buttons, clientX: x, clientY: y,
    }));
    point("pointerdown", start.left + 12, start.top + 8, 1);
    point("pointermove", rect.right - 20, rect.top + rect.height / 2, 1);
    point("pointerup", rect.right - 20, rect.top + rect.height / 2, 0);
  })()`);
  await waitFor(() => evaluate("document.querySelectorAll('.query-pane').length"), (count) => count === 2, "Arrastar a aba para a borda direita não dividiu a tela");
  const restored = JSON.stringify({
    activeId: "restored",
    tabs: [{
      id: "restored", title: "Recuperada", sql: "SELECT recuperada",
      connectionId: "a", engine: "sqlserver", database: "base_a",
      scriptId: null, scriptName: null, favorite: false, filePath: null, groupId: null, plain: false,
    }],
  });
  await evaluate(`window.mountShell(${JSON.stringify(restored)})`);
  await waitFor(
    () => evaluate("document.querySelector('.view-lines')?.textContent.replaceAll('\\u00a0', ' ').trim() ?? ''"),
    (text) => text === "SELECT recuperada",
    "A aba não voltou depois de reabrir",
    15_000,
  );
  assert.match(await evaluate("document.querySelector('.query-tabs [aria-selected=true]')?.textContent ?? ''"), /Recuperada/);
});
