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
    if (command === "get_settings") return { theme: "dark", sidebarWidth: 300, connectTimeoutSecs: 15, statementTimeoutSecs: 30 };
    if (command === "list_connections") return connections;
    if (command === "plugin:app|version") return "0.1.3";
    if (["list_groups", "list_favorites", "active_sessions", "list_history", "list_scripts"].includes(command)) return [];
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
      onStatus: setStatus, onTabDatabase: () => {}, shortcutsActive: true,
    });
  }
  const root = createRoot(document.getElementById("fixture"), {
    onUncaughtError: (error) => { window.fixtureError = error.stack ?? String(error); },
  });
  window.flushMenu = (button) => flushSync(() => button.click());
  root.render(h(Fixture));
  window.mountShell = async () => {
    const { App } = await import("/src/app/App.tsx");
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
        "monaco-editor/editor/contrib/find/browser/findController.js",
        "monaco-editor/editor/contrib/suggest/browser/suggestController.js",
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
  const blocked = "Aguarde a consulta da outra aba terminar nesta conexão.";
  await click("Executar");
  assert.equal((await state()).error, blocked);
  assert.equal((await calls()).length, 3);

  await click("Primeira A");
  await click("Cancelar");
  assert.deepEqual((await expectCalls(4))[3], {
    command: "cancel_sql", input: { connectionId: "a", queryId: a },
  });
  await replyPage(1, a, "resposta tardia A", { offset: 1 });
  await click("Consulta B");
  assert.match((await state()).tab, /^Executando · Consulta B/);
  await replyPage(2, b, "resultado B");
  await waitFor(state, ({ tab, rows }) => tab?.startsWith("Consulta B") && rows.includes("resultado B"),
    "B não terminou normalmente enquanto A aguardava o cancelamento");

  await click("Script em A");
  await click("Executar");
  assert.equal((await state()).error, blocked);
  assert.equal((await calls()).length, 4, "A não pode executar até a resposta de cancelamento");

  await invoke("reply", 3, null);
  await click("Primeira A");
  const canceled = await waitFor(state, ({ tab, status }) => tab?.startsWith("Primeira A") && status === "Consulta cancelada.",
    "Cancelamento de A não foi concluído");
  assert.deepEqual(canceled.rows, ["primeira página A"], "A resposta tardia não deve aparecer após cancelar");

  await click("Script em A");
  await click("Executar");
  const retry = expectExecute((await expectCalls(5))[4], "a", "SELECT 303", "base_salva");
  assert.notEqual(retry, a);
  await replyPage(4, retry, "resultado do script");
  const finished = await waitFor(state, ({ rows }) => rows.includes("resultado do script"), "Novo resultado de A não apareceu");
  assert.equal(finished.error, null);
  await click("Consulta B");
  assert.deepEqual((await state()).rows, ["resultado B"]);
  assert.equal((await calls()).length, 5);

  await click("Mensagens");
  assert.deepEqual((await state()).rows, []);
  assert.equal((await state()).messages, "SELECT · 1 ms · 1 linha");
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
  await evaluate("document.querySelector('.result-grid-rail [aria-label=\"Salvar como XML\"]').click()");
  const [dialog, written] = await waitFor(() => evaluate("queryFixture.fileCalls"), (all) => all.length === 2, "A exportação XML não chegou à API");
  assert.deepEqual(dialog.options.filters, [{ name: "XML", extensions: ["xml"] }]);
  assert.equal(written.path, "C:/fake/resultado.xml");
  assert.ok(written.text.includes("<row><cell>resultado B</cell></row>"));
  assert.match(await evaluate("document.querySelector('.query-pager').textContent"), /SELECT · 1 ms/);
  await click("Exibir resultado");
  assert.equal(await evaluate("document.querySelector('.query-result') === null"), true);
  await evaluate("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', ctrlKey: true, cancelable: true }))");
  await waitFor(state, ({ rows }) => rows.includes("resultado B"), "Ctrl+R não restaurou os resultados");
  await click("Desconectar");
  assert.deepEqual((await toolbar()).controls, [["Executar", true], ["Cancelar", true], ["Conectar", false]]);
  assert.match((await state()).tab, /— desconectado$/);
  assert.equal(await evaluate("document.querySelector('.query-tab.active .query-tab-dot').dataset.state"), "disconnected");
  await click("Conectar");
  assert.deepEqual(await evaluate("queryFixture.sessionCalls"), [["disconnect", "b"], ["connect", "b"]]);
  assert.deepEqual((await state()).rows, ["resultado B"]);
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
  await waitFor(() => evaluate("!!document.querySelector('[role=dialog][aria-label=\"Salvar script\"]')"), Boolean, "Ctrl+S não abriu o diálogo de script");
  await evaluate("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))");
  await menuClick("Ajuda", "Sobre o GideonDB");
  await waitFor(() => evaluate("document.querySelector('[role=dialog][aria-label=\"Sobre o GideonDB\"]')?.textContent"), (text) => text?.includes("Versão 0.1.3"), "Sobre não exibiu a versão corrente");
  await evaluate("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))");

  await evaluate("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', ctrlKey: true, shiftKey: true, cancelable: true }))");
  await waitFor(() => evaluate("document.activeElement?.getAttribute('role')"), (role) => role === "combobox", "Ctrl+Shift+P não focou a paleta");
  await evaluate("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', ctrlKey: true, cancelable: true }))");
  assert.equal(await evaluate("!!document.querySelector('.query-result')"), true, "Atalhos do editor não devem atuar com a paleta aberta");
  await send("Input.insertText", { text: "historico" });
  await waitFor(() => evaluate("[...document.querySelectorAll('.top-palette [role=option]')].map(button => button.textContent)"),
    (items) => items.length === 1 && items[0].includes("Histórico de consultas"), "A paleta não encontrou a ação sem acento");
  await evaluate("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))");
  await waitFor(() => evaluate("document.querySelector('.history-view h1')?.textContent === 'Histórico' && !document.querySelector('.top-palette')"), Boolean, "A paleta não abriu o histórico");
});
