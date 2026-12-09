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

const entry = "/result-grid-fixture.mjs";
const fixture = `
  import { createElement as h } from "react";
  import { createRoot } from "react-dom/client";
  import { flushSync } from "react-dom";
  import { ResultGrid } from "/src/features/query/ResultGrid.tsx";
  import "/src/app/styles.css";

  const rows = Array.from({ length: 1200 }, (_, i) => ["linha " + i, "coluna " + i]);
  rows[0] = ["  a primeira\\nlinha  ", null];
  rows[1] = ["", "NULL"];
  for (const i of [41, 912, 1111]) rows[i][1] = "ALVO " + i;
  const columns = Array.from({ length: 2 }, () => ({ name: "repetido", dataType: "text" }));
  const root = createRoot(document.querySelector("#fixture"));
  window.mount = (queryId = "A", size = 1000, offset = 0) => {
    const data = (queryId === "A" ? rows : [["novo resultado", "outro valor"]]).slice(0, size);
    flushSync(() => root.render(h(ResultGrid, { page: { queryId, offset, columns, rows: data } })));
  };
  window.grid = () => document.querySelector(".result-grid");
  window.active = () => document.getElementById(grid().getAttribute("aria-activedescendant"));
  window.rowNumbers = () => [...grid().querySelectorAll('tbody th[scope="row"]')].map((cell) => Number(cell.textContent));
  window.filterBy = (text) => {
    const field = document.querySelector('input[type="search"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  };
  window.mount();
`;

function connect(socket) {
  const pending = new Map();
  let id = 0;
  socket.addEventListener("message", ({ data }) => {
    const response = JSON.parse(data);
    const callbacks = pending.get(response.id);
    if (callbacks) {
      pending.delete(response.id);
      if (response.error) callbacks.reject(new Error(response.error.message));
      else callbacks.resolve(response.result);
    }
  });
  return (method, params = {}) => new Promise((resolve, reject) => {
    pending.set(++id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
}

test("cópia acessível e filtro na grade virtualizada, sem backend", {
  skip: !chromePath && "Chrome/Edge não encontrado (defina CHROME_BIN)",
  timeout: 45_000,
}, async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "gideon-result-grid-"));
  const server = await createServer({
    root: fileURLToPath(new URL("../", import.meta.url)),
    configFile: false,
    cacheDir: join(temporary, "vite"),
    esbuild: { jsx: "automatic" },
    optimizeDeps: { noDiscovery: true, include: ["react", "react-dom", "react-dom/client", "react/jsx-runtime", "react/jsx-dev-runtime"] },
    server: { host: "127.0.0.1", port: 0, hmr: false, watch: null },
    plugins: [{
      name: "result-grid-fixture",
      configureServer({ middlewares }) {
        middlewares.use((request, response, next) => {
          if (request.url !== "/") return next();
          response.setHeader("Content-Type", "text/html");
          response.end(`<meta charset="utf-8"><div id="fixture" style="height: 280px; display: flex"></div>
            <script type="module">import("${entry}").catch(error => { window.fixtureError = String(error); });</script>`);
        });
      },
      resolveId: (id) => id === entry ? `\0${entry}` : undefined,
      load: (id) => id === `\0${entry}` ? fixture : undefined,
    }],
  });
  let stopChrome;
  t.after(async () => {
    await stopChrome?.();
    await server.close();
    await rm(temporary, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  });
  await server.listen();
  const url = `http://127.0.0.1:${server.httpServer.address().port}`;
  const chrome = spawn(chromePath, [
    "--headless", "--no-first-run", "--disable-background-networking", "--remote-debugging-port=0",
    `--user-data-dir=${join(temporary, "chrome")}`,
    ...(process.getuid?.() === 0 ? ["--no-sandbox"] : []),
    "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  const chromeExit = once(chrome, "exit");
  let socket;
  stopChrome = async () => {
    socket?.close();
    chrome.kill();
    await chromeExit;
  };
  const port = await new Promise((resolve, reject) => {
    let output = "";
    chrome.once("error", reject);
    chrome.once("exit", () => reject(new Error(output)));
    chrome.stderr.on("data", (chunk) => {
      output += chunk;
      const match = output.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/);
      if (match) resolve(match[1]);
    });
  });
  const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json());
  socket = new WebSocket(targets.find((target) => target.type === "page").webSocketDebuggerUrl);
  await once(socket, "open");
  const send = connect(socket);
  const evaluate = async (expression) => {
    const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture: true });
    assert.ok(!result.exceptionDetails, result.exceptionDetails?.exception?.description);
    return result.result.value;
  };
  const key = async (key, windowsVirtualKeyCode, modifiers = 0) => {
    const params = { key, windowsVirtualKeyCode, modifiers };
    const down = key === "Enter" ? { type: "keyDown", code: "Enter", text: "\r" } : { type: "rawKeyDown" };
    await send("Input.dispatchKeyEvent", { ...params, ...down });
    await send("Input.dispatchKeyEvent", { ...params, type: "keyUp" });
  };
  const clipboard = async () => (await evaluate("navigator.clipboard.readText()")).replaceAll("\r\n", "\n");
  const copied = async (expected) => {
    for (let i = 0; i < 20; i++) {
      if (await clipboard() === expected) return;
      await delay(25);
    }
    assert.equal(await clipboard(), expected);
  };

  await send("Browser.grantPermissions", { origin: url, permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"] });
  await send("Page.navigate", { url });
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline && !await evaluate("!!window.active?.() || !!window.fixtureError")) await delay(50);
  assert.equal(await evaluate("!!window.active?.()"), true, await evaluate("window.fixtureError ?? 'Fixture não carregou'"));
  await send("Page.bringToFront");

  await t.test("Ctrl+C copia o valor da célula, preserva espaços e distingue NULL de vazio", async () => {
    await evaluate("grid().focus()");
    await key("c", 67, 2);
    await copied("  a primeira\nlinha  ");
    await key("ArrowRight", 39);
    await key("c", 67, 2);
    await copied("NULL");
    await key("ArrowDown", 40);
    await key("ArrowLeft", 37);
    await key("c", 67, 2);
    await copied("");
    await evaluate(`(() => {
      const range = document.createRange();
      const text = grid().querySelector("td").firstChild;
      range.setStart(text, 4);
      range.setEnd(text, 12);
      document.getSelection().addRange(range);
    })()`);
    await key("c", 67, 2);
    await copied("primeira");
    await key("ArrowRight", 39);
    await key("c", 67, 2);
    await copied("NULL");
  });

  await t.test("clique contextual e Shift+F10 focam a ação; Escape restaura a grade", async () => {
    const { x, y } = await evaluate("(() => { const r = grid().querySelector('td').getBoundingClientRect(); return { x: r.left + 5, y: r.top + 5 }; })()");
    await send("Input.dispatchMouseEvent", { type: "mousePressed", button: "right", clickCount: 1, x, y });
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "right", clickCount: 1, x, y });
    assert.equal(await evaluate("document.activeElement.textContent.trim()"), "Copiar célula");
    assert.equal(await evaluate("grid().querySelector('[data-context]').textContent"), "  a primeira\nlinha  ");
    await key("Enter", 13);
    assert.equal(await evaluate("document.activeElement === grid()"), true);
    await copied("  a primeira\nlinha  ");
    await key("F10", 121, 8);
    assert.equal(await evaluate("document.activeElement.textContent.trim()"), "Copiar célula");
    await key("Escape", 27);
    assert.equal(await evaluate("document.activeElement === grid() && !document.querySelector('.result-grid-context')"), true);
  });

  await t.test("filtro preserva a numeração, lotes e virtualização; novo resultado limpa o estado", async () => {
    assert.ok((await evaluate("rowNumbers().length")) < 40);
    await evaluate("filterBy('null')");
    assert.deepEqual(await evaluate("rowNumbers()"), [2]);
    await evaluate("filterBy('alvo')");
    assert.deepEqual(await evaluate("rowNumbers()"), [42, 913]);
    await evaluate("mount('A', 1200)");
    assert.deepEqual(await evaluate("rowNumbers()"), [42, 913, 1112]);
    await evaluate("grid().focus()");
    await key("ArrowRight", 39);
    await key("c", 67, 2);
    await copied("ALVO 41");
    await evaluate("filterBy('inexistente')");
    assert.deepEqual(await evaluate("rowNumbers()"), []);
    assert.equal(await evaluate("active()"), null);
    await evaluate("filterBy(''); grid().focus()");
    await key("End", 35, 2);
    assert.equal(await evaluate("active()?.textContent"), "coluna 1199");
    assert.ok((await evaluate("rowNumbers().length")) < 40);
    assert.equal(await evaluate("rowNumbers().at(-1)"), 1200);
    assert.ok((await evaluate("document.querySelector('.result-scroll').scrollTop")) > 1000);
    await key("F10", 121, 8);
    await evaluate("mount('B', 1, 25)");
    assert.deepEqual(await evaluate("rowNumbers()"), [26]);
    assert.equal(await evaluate("active()?.textContent"), "novo resultado");
    assert.equal(await evaluate("document.querySelector('.result-scroll').scrollTop"), 0);
    assert.equal(await evaluate("!!document.querySelector('.result-grid-context')"), false);
    assert.equal(await evaluate("document.querySelector('[role=status]').textContent"), "");
    await evaluate("filterBy('alvo'); mount('A')");
    assert.equal(await evaluate("document.querySelector('input[type=search]').value"), "");
    assert.equal(await evaluate("rowNumbers()[0]"), 1);
  });
});
