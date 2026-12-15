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

const entry = "/monaco-widget-fixture.mjs";
const catalogTable = "customer_autocomplete_fixture";
const fixture = `
  import { createElement as h } from "react";
  import { createRoot } from "react-dom/client";
  import { flushSync } from "react-dom";
  import { SqlEditor } from "/src/features/query/SqlEditor.tsx";
  import { ensureMonaco } from "/src/features/query/monaco.ts";
  import "/src/app/styles.css";

  const catalog = {
    currentDatabase: null,
    truncated: false,
    schemas: [{ name: "public", system: false, tables: [${JSON.stringify(catalogTable)}] }],
  };
  const root = createRoot(document.querySelector("#fixture"));
  let generation = 0;
  window.mount = (engine, value) => {
    window.sql = value;
    flushSync(() => root.render(h(SqlEditor, {
      key: ++generation,
      engine, value, database: null,
      catalog: engine === "postgres" ? catalog : null,
      onChange: (sql) => { window.sql = sql; },
      onRun: () => { throw new Error("O teste não deve executar SQL"); },
    })));
  };
  window.showModel = (modelId, value, retained) => {
    window.sql = value;
    flushSync(() => root.render(h(SqlEditor, {
      key: "held-editor",
      modelId,
      retainedModelIds: retained,
      engine: "sqlserver",
      value,
      database: null,
      catalog: null,
      onChange: (sql) => { window.sql = sql; },
      onRun: () => { throw new Error("O teste não deve executar SQL"); },
    })));
  };
  window.editorSql = () => ensureMonaco().editor.getEditors().at(-1).getValue();
  window.undoEditor = () => {
    const editor = ensureMonaco().editor.getEditors().at(-1);
    editor.focus();
    editor.trigger("keyboard", "undo", null);
    return editor.getValue();
  };
  window.typeChar = (text) => {
    const editor = ensureMonaco().editor.getEditors().at(-1);
    editor.trigger("keyboard", "type", { text });
  };
  window.wrapAll = (text) => {
    const editor = ensureMonaco().editor.getEditors().at(-1);
    const model = editor.getModel();
    editor.setSelection(model.getFullModelRange());
    editor.trigger("keyboard", "type", { text });
  };
  window.placeCursor = (sql, line, column) => {
    const editor = ensureMonaco().editor.getEditors().at(-1);
    editor.setValue(sql);
    editor.setPosition({ lineNumber: line, column });
    editor.focus();
  };
  window.cursorSql = () => {
    const editor = ensureMonaco().editor.getEditors().at(-1);
    const position = editor.getPosition();
    const raw = editor.getValue();
    const cr = String.fromCharCode(13);
    const value = raw.split(cr).join("");
    const offset = editor.getModel().getOffsetAt(position) - (raw.includes(cr) ? position.lineNumber - 1 : 0);
    return value.slice(0, offset) + "|" + value.slice(offset);
  };
  window.readWidget = () => {
    const widget = document.querySelector(".suggest-widget.visible");
    const visible = !!widget?.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
      widget.offsetWidth > 0 && widget.offsetHeight > 0;
    const labels = visible ? [...widget.querySelectorAll(".monaco-list-row .label-name")]
      .map((label) => label.textContent.trim()) : [];
    return { visible, labels };
  };
`;

function connect(socket) {
  const pending = new Map();
  let id = 0;
  socket.addEventListener("message", ({ data }) => {
    const response = JSON.parse(data);
    const callbacks = pending.get(response.id);
    if (!callbacks) return;
    pending.delete(response.id);
    if (response.error) callbacks.reject(new Error(response.error.message));
    else callbacks.resolve(response.result);
  });
  socket.addEventListener("close", () => {
    for (const { reject } of pending.values()) reject(new Error("Conexão com Chromium encerrada"));
    pending.clear();
  });
  return (method, params = {}) => new Promise((resolve, reject) => {
    assert.equal(socket.readyState, WebSocket.OPEN, `Conexão fechada: ${method}`);
    pending.set(++id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
}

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

test("SqlEditor: sugestões reais do Monaco em Chromium local, sem backend", {
  skip: !chromePath && "Chrome/Edge não encontrado (defina CHROME_BIN)",
  timeout: 45_000,
}, async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "gideon-monaco-widget-"));
  let server, chrome, chromeClosed, socket;
  t.after(async () => {
    try {
      socket?.close();
      chrome?.kill();
      await chromeClosed;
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
        "monaco-editor/editor/editor.api.js",
        "monaco-editor/editor/contrib/clipboard/browser/clipboard.js",
        "monaco-editor/editor/contrib/find/browser/findController.js",
        "monaco-editor/editor/contrib/suggest/browser/suggestController.js",
      ],
    },
    server: { host: "127.0.0.1", port: 0, hmr: false, watch: null },
    plugins: [{
      name: "monaco-widget-fixture",
      configureServer({ middlewares }) {
        middlewares.use((request, response, next) => {
          if (request.url !== "/") return next();
          response.setHeader("Content-Type", "text/html; charset=utf-8");
          response.setHeader("Content-Security-Policy", "connect-src 'self'");
          response.end(`<!doctype html><meta charset="utf-8"><div id="fixture" style="width: 800px; height: 300px"></div>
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
  chromeClosed = new Promise((resolve) => chrome.once("close", resolve));
  let chromeOutput = "";
  let chromeError;
  chrome.once("error", (error) => { chromeError = error; });
  chrome.stderr.on("data", (chunk) => { chromeOutput = (chromeOutput + chunk).slice(-8_000); });
  const { port } = await waitFor(() => {
    if (chromeError) throw chromeError;
    assert.equal(chrome.exitCode, null, chromeOutput);
    return { port: chromeOutput.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/)?.[1], chromeOutput };
  }, ({ port }) => !!port, "Chromium não abriu a porta DevTools");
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
  const key = async (key, code, windowsVirtualKeyCode, { text, modifiers = 0 } = {}) => {
    const params = { key, code, windowsVirtualKeyCode, modifiers };
    await send("Input.dispatchKeyEvent", { ...params, ...(text ? { type: "keyDown", text } : { type: "rawKeyDown" }) });
    await send("Input.dispatchKeyEvent", { ...params, type: "keyUp" });
  };
  const readWidget = () => evaluate("window.readWidget()");
  const expectSuggestion = (label) => waitFor(readWidget,
    ({ visible, labels }) => visible && labels.includes(label), `Sugestão visível esperada: ${label}`);
  const expectSql = (expected) => waitFor(() => evaluate("window.sql"),
    (value) => value === expected, `SQL esperado no onChange: ${expected}`);
  const openEditor = async (engine, value) => {
    await evaluate(`window.mount(${JSON.stringify(engine)}, ${JSON.stringify(value)})`);
    const { x, y } = await waitFor(() => evaluate(`(() => {
      const line = document.querySelector(".sql-editor .view-line")?.getBoundingClientRect();
      return line?.height > 0 ? { x: line.left + 5, y: line.top + line.height / 2 } : null;
    })()`), Boolean, "Linha do editor não renderizada");
    await send("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, x, y });
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, x, y });
    await key("End", "End", 35);
    assert.equal((await readWidget()).visible, false, "Widget já estava aberto antes da interação");
  };

  await send("Page.navigate", { url });
  await waitFor(() => evaluate(`(() => {
    if (window.fixtureError) throw new Error(window.fixtureError);
    return typeof window.mount === "function";
  })()`), Boolean, "Fixture do SqlEditor não carregou", 20_000);
  await send("Page.bringToFront");

  await t.test("digitar um prefixo abre o widget com a tabela do catálogo local", async () => {
    const prefix = "SELECT * FROM public.";
    await openEditor("postgres", prefix);
    for (const letter of "cus") {
      const upper = letter.toUpperCase();
      await key(letter, `Key${upper}`, upper.charCodeAt(0), { text: letter });
    }
    await expectSql(`${prefix}cus`);
    await expectSuggestion(catalogTable);
    await key("Enter", "Enter", 13, { text: "\r" });
    await expectSql(`${prefix}${catalogTable}`);
  });

  await t.test("Ctrl+Espaço abre o widget com a palavra-chave do dialeto desconectado", async () => {
    await openEditor("sqlserver", "SELECT to");
    await key(" ", "Space", 32, { modifiers: 2 });
    await expectSuggestion("TOP");
    assert.equal(await evaluate("window.sql"), "SELECT to", "Atalho alterou o conteúdo do editor");
    await key("Enter", "Enter", 13, { text: "\r" });
    await expectSql("SELECT TOP");
  });

  await t.test("aspas, parênteses e colchetes fecham sozinhos e envolvem a seleção", async () => {
    await openEditor("sqlserver", "");
    await evaluate("window.typeChar('(')");
    await expectSql("()");
    await evaluate("window.typeChar(')')");
    await expectSql("()");
    await evaluate("window.mount('sqlserver', '')");
    await evaluate("window.typeChar('[')");
    await expectSql("[]");
    await evaluate("window.typeChar(']')");
    await expectSql("[]");
    await evaluate("window.mount('sqlserver', '')");
    await evaluate("window.typeChar('{')");
    await expectSql("{}");
    await evaluate("window.mount('sqlserver', '')");
    await evaluate("window.typeChar(\"'\")");
    await evaluate("window.typeChar('a')");
    await evaluate("window.typeChar(\"'\")");
    await expectSql("'a'");
    await evaluate("window.mount('sqlserver', 'nome')");
    await evaluate("window.wrapAll('(')");
    await expectSql("(nome)");
    await evaluate("window.wrapAll('\\'')");
    await expectSql("'(nome)'");
  });

  await t.test("Enter segue o recuo da linha e dos parênteses abertos", async () => {
    await evaluate("window.mount('sqlserver', '')");
    const pressEnter = async (sql, line, column) => {
      await evaluate(`window.placeCursor(${JSON.stringify(sql)}, ${line}, ${column})`);
      await key("Enter", "Enter", 13);
      return evaluate("window.cursorSql()");
    };
    assert.equal(await pressEnter("    select 1", 1, 13), "    select 1\n    |");
    assert.equal(await pressEnter("with q as (\nselect 1", 2, 9), "with q as (\nselect 1\n  |");
    assert.equal(await pressEnter("    select ()", 1, 13), "    select (\n      |\n    )");
  });

  await t.test("desfazer fica na aba em que o texto foi alterado", async () => {
    await evaluate("window.showModel('a', '', 'a\\nb')");
    await evaluate("window.typeChar('nota')");
    const first = await evaluate("window.editorSql()");
    await evaluate(`window.showModel('b', 'outra', 'a\\nb')`);
    await evaluate("window.typeChar('x')");
    const second = await evaluate("window.editorSql()");
    await evaluate(`window.showModel('a', ${JSON.stringify(first)}, 'a\\nb')`);
    const undone = await evaluate("window.undoEditor()");
    assert.notEqual(undone, first, "Ctrl+Z não desfez a consulta que voltou a ficar ativa");
    await evaluate(`window.showModel('b', ${JSON.stringify(second)}, 'a\\nb')`);
    assert.equal(await evaluate("window.editorSql()"), second, "Desfazer a primeira consulta alterou a segunda");
    const otherUndone = await evaluate("window.undoEditor()");
    assert.notEqual(otherUndone, second, "Ctrl+Z não desfez a segunda consulta");
    await evaluate(`window.showModel('a', ${JSON.stringify(undone)}, 'a\\nb')`);
    assert.equal(await evaluate("window.editorSql()"), undone, "Desfazer a segunda consulta alterou a primeira");
  });

  await t.test("cada nível de parêntese, colchete e chave tem uma cor e o que sobra fica vermelho", async () => {
    await evaluate(`window.mount("sqlserver", ${JSON.stringify("select (a[b{c}])\n)")})`);
    const painted = await waitFor(() => evaluate(`(() => {
      const spans = [...document.querySelectorAll(".view-lines span")].filter((span) =>
        /bracket-highlighting-|unexpected-closing-bracket/.test(span.className));
      const colorOf = (span) => getComputedStyle(span).color;
      const levels = [...new Set(spans.filter((span) => span.className.includes("bracket-highlighting-")).map(colorOf))];
      const missing = spans.some((span) => span.className.includes("unexpected-closing-bracket") && colorOf(span) !== levels[0]);
      return { glyphs: spans.map((span) => span.textContent).join(""), levels: levels.length, missing };
    })()`), ({ glyphs, levels, missing }) => glyphs.includes("(") && glyphs.includes("[") && glyphs.includes("{") && levels >= 3 && missing,
    "Os pares não ganharam cores distintas");
    assert.ok(painted.levels >= 3);
  });
});
