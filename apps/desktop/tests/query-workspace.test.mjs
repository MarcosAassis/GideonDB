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
  }));
  const calls = [];
  const replies = new Map();
  mockIPC((command, { input } = {}) => {
    const index = calls.push({ command, input }) - 1;
    if (!["execute_sql", "fetch_page", "cancel_sql"].includes(command)) {
      throw new Error("IPC inesperado: " + command);
    }
    return new Promise((resolve) => replies.set(index, resolve));
  });

  function Fixture() {
    const [pendingSql, setPendingSql] = useState(null);
    const [status, setStatus] = useState("");
    window.queryFixture = {
      calls,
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
            : node.textContent.trim() === name);
        if (!button || button.disabled) throw new Error("Botão indisponível: " + name);
        flushSync(() => button.click());
      },
      state() {
        return {
          tab: document.querySelector("[role=tab][aria-selected=true]")?.textContent,
          database: document.querySelector("select[aria-label='Base de dados da consulta']")?.value,
          error: document.querySelector(".query-workspace .banner")?.textContent ?? null,
          rows: [...document.querySelectorAll(".result-grid tbody td")].map((cell) => cell.textContent),
          status,
        };
      },
    };
    return h(QueryWorkspace, {
      connections, initialConnectionId: "a", selectedId: "a", activeIds: ["a", "b"],
      versions: {}, catalogs: {}, catalogScopes: {}, catalogStatus: {},
      pending: null, pendingSql, onPendingConsumed: () => setPendingSql(null),
      onStatus: setStatus, onTabDatabase: () => {}, shortcutsActive: true,
    });
  }
  createRoot(document.getElementById("fixture"), {
    onUncaughtError: (error) => { window.fixtureError = error.stack ?? String(error); },
  }).render(h(Fixture));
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
    const { result, exceptionDetails } = await send("Runtime.evaluate", { expression, returnByValue: true });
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

  await open("a", "Primeira A", "SELECT 101");
  await click("Executar");
  const a = expectExecute((await expectCalls(1))[0], "a", "SELECT 101", "base_a");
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
});
