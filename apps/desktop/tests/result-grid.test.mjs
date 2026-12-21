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
  const largeRows = Array.from({ length: 50001 }, (_, i) => ["linha " + i, i === 50000 ? "DEPOIS" : "comum"]);
  const columns = Array.from({ length: 2 }, () => ({ name: "repetido", dataType: "text" }));
  const root = createRoot(document.querySelector("#fixture"), {
    onUncaughtError: (error) => { window.fixtureError = error.stack ?? String(error); },
  });
  window.savedResults = [];
  window.mount = (queryId = "A", size = 1000, offset = 0) => {
    const data = (queryId === "A" ? rows : queryId === "L" ? largeRows : [["novo resultado", "outro valor"]]).slice(0, size);
    flushSync(() => root.render(h(ResultGrid, {
      page: { queryId, offset, columns, rows: data },
      onExport: (kind, result) => window.savedResults.push({ kind, rows: result.rows }),
    })));
  };
  window.grid = () => document.querySelector(".result-grid");
  window.active = () => document.getElementById(grid().getAttribute("aria-activedescendant"));
  window.rowNumbers = () => [...grid().querySelectorAll('tbody th[scope="row"]')].map((cell) => Number(cell.textContent));
  window.tool = (label) => document.querySelector('.result-grid-rail [aria-label="' + label + '"]');
  window.choose = (label) => [...document.querySelectorAll('[role=menuitem]')].find((item) => item.firstChild.textContent.trim() === label).click();
  window.openColumnFilter = (index = 0) => grid().querySelectorAll('.result-column-menu')[index].click();
  window.mountNumbers = () => {
    flushSync(() => root.render(h(ResultGrid, {
      page: {
        queryId: "nums",
        offset: 0,
        columns: [{ name: "valor", dataType: "numeric" }, { name: "nome", dataType: "text" }],
        rows: [["10.5", "a"], ["2", "b"], [null, "c"], ["texto", "d"]],
      },
      onExport: () => {},
    })));
  };
  window.filterPanel = () => document.querySelector('.result-column-filter');
  window.filterSearch = (text) => {
    const field = filterPanel().querySelector('input[type="search"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  };
  window.filterSelectVisible = (checked = true) => {
    const box = filterPanel().querySelector('.result-column-filter-option input[type="checkbox"]');
    if (checked) {
      if (box.indeterminate || box.checked) box.click();
      if (!box.checked) box.click();
    } else {
      if (box.indeterminate) box.click();
      if (box.checked) box.click();
    }
  };
  window.filterOnlySearch = (text) => {
    filterSearch(text);
    filterSelectVisible(true);
  };
  window.filterToggleLabel = (label) => {
    const option = [...filterPanel().querySelectorAll('.result-column-filter-option')].find((item) => item.querySelector('span')?.textContent === label);
    if (!option) throw new Error('Valor ausente no filtro: ' + label);
    option.querySelector('input').click();
  };
  window.filterApply = () => filterPanel().querySelector('[data-filter-action="replace"]').click();
  window.filterAdd = () => filterPanel().querySelector('[data-filter-action="add"]').click();
  window.filterLoadAll = () => filterPanel().querySelector('[data-filter-action="load-all"]').click();
  window.filterClear = () => [...filterPanel().querySelectorAll('button')].find((button) => button.textContent === "Limpar").click();
  window.filterSort = (label) => [...filterPanel().querySelectorAll('.result-column-filter-sort button')].find((button) => button.textContent.includes(label)).click();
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
    optimizeDeps: { noDiscovery: true, include: ["react", "react-dom", "react-dom/client", "react/jsx-runtime", "react/jsx-dev-runtime", "lucide-react", "fflate"] },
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
  const deadline = Date.now() + 20_000;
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

  await t.test("clique contextual e Shift+F10 focam o menu completo; Escape restaura a grade", async () => {
    const { x, y } = await evaluate("(() => { const r = grid().querySelector('td').getBoundingClientRect(); return { x: r.left + 5, y: r.top + 5 }; })()");
    await send("Input.dispatchMouseEvent", { type: "mousePressed", button: "right", clickCount: 1, x, y });
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "right", clickCount: 1, x, y });
    assert.equal(await evaluate("document.activeElement.firstChild.textContent.trim()"), "Selecionar tudo");
    assert.equal(await evaluate("grid().querySelector('[data-context]').textContent"), "  a primeira\nlinha  ");
    assert.deepEqual(await evaluate("[...document.querySelectorAll('[role=menuitem]')].map(item => item.firstChild.textContent.trim())"), [
      "Selecionar tudo", "Salvar como CSV", "Salvar como Excel", "Salvar como JSON", "Salvar como Markdown", "Salvar como XML",
      "Copiar", "Copiar com cabeçalhos", "Copiar cabeçalhos",
    ]);
    await key("End", 35);
    await key("ArrowUp", 38);
    await key("ArrowUp", 38);
    await key("Enter", 13);
    assert.equal(await evaluate("document.activeElement === grid()"), true);
    await copied("  a primeira\nlinha  ");
    await key("F10", 121, 8);
    assert.equal(await evaluate("document.activeElement.firstChild.textContent.trim()"), "Selecionar tudo");
    await key("Escape", 27);
    assert.equal(await evaluate("document.activeElement === grid() && !document.querySelector('.result-grid-context')"), true);
  });

  await t.test("# seleciona todas as linhas carregadas, inclusive as virtualizadas e de novos lotes", async () => {
    await evaluate("grid().querySelector('thead .row-index button').click()");
    assert.equal(await evaluate("grid().querySelector('thead .row-index button').getAttribute('aria-pressed')"), "true");
    assert.ok((await evaluate("grid().querySelectorAll('tbody tr[aria-selected=true]').length")) < 40);
    await key("c", 67, 2);
    const text = await clipboard();
    assert.ok(text.startsWith('"  a primeira\nlinha  "\tNULL\n\tNULL\n'));
    assert.ok(text.endsWith("linha 999\tcoluna 999"));
    await evaluate("mount('A', 1200)");
    await key("c", 67, 10);
    const withHeaders = await clipboard();
    assert.ok(withHeaders.startsWith("repetido\trepetido\n"));
    assert.ok(withHeaders.endsWith("linha 1199\tcoluna 1199"));
    await key("h", 72, 10);
    await copied("repetido\trepetido");
    await key("Escape", 27);
    assert.equal(await evaluate("grid().querySelector('thead .row-index button').getAttribute('aria-pressed')"), "false");
    await evaluate("grid().querySelector('tbody .row-index').click()");
    await key("c", 67, 2);
    await copied('"  a primeira\nlinha  "\tNULL');
    await key("a", 65, 2);
    assert.equal(await evaluate("grid().querySelector('thead .row-index button').getAttribute('aria-pressed')"), "true");
  });

  await t.test("filtro preserva a numeração, lotes e virtualização; novo resultado limpa o estado", async () => {
    assert.ok((await evaluate("rowNumbers().length")) < 40);
    await evaluate("mount('A', 1000); openColumnFilter(1)");
    assert.equal(await evaluate("filterPanel().querySelector('[data-filter-action=add]')"), null);
    await evaluate("filterSelectVisible(false); filterToggleLabel('NULL'); filterApply()");
    assert.deepEqual(await evaluate("rowNumbers()"), [2]);
    await evaluate("openColumnFilter(1)");
    assert.equal(await evaluate("filterPanel().querySelector('[data-filter-action=add]').disabled"), true);
    await evaluate("filterSearch('alvo')");
    assert.equal(await evaluate("filterPanel().querySelector('[aria-live=polite]').textContent"), "2 selecionado(s)");
    assert.equal(await evaluate("filterPanel().querySelector('[data-filter-action=add]').textContent"), "Adicionar (2)");
    assert.equal(await evaluate("filterPanel().querySelector('[data-filter-action=add]').disabled"), false);
    assert.equal(await evaluate("filterPanel().querySelector('[data-filter-action=replace]').textContent"), "Aplicar filtro");
    assert.equal(await evaluate("filterPanel().querySelector('.result-column-filter-filter [data-filter-action=add]') !== null"), true);
    await evaluate("filterAdd()");
    assert.deepEqual(await evaluate("rowNumbers()"), [2, 42, 913]);
    await evaluate("openColumnFilter(1)");
    await evaluate("filterSearch('alvo'); filterApply()");
    assert.deepEqual(await evaluate("rowNumbers()"), [42, 913]);
    await evaluate("mount('A', 1200)");
    assert.deepEqual(await evaluate("rowNumbers()"), [42, 913]);
    await evaluate("openColumnFilter(1)");
    await evaluate("filterOnlySearch('alvo'); filterApply()");
    assert.deepEqual(await evaluate("rowNumbers()"), [42, 913, 1112]);
    await evaluate("grid().focus()");
    await key("ArrowRight", 39);
    await key("c", 67, 2);
    await copied("ALVO 41");
    await evaluate("openColumnFilter(1)");
    await evaluate("filterSearch(''); filterSelectVisible(false); filterApply()");
    assert.deepEqual(await evaluate("rowNumbers()"), []);
    assert.equal(await evaluate("active()"), null);
    await evaluate("openColumnFilter(1)");
    await evaluate("filterClear()");
    await evaluate("grid().focus()");
    await key("End", 35, 2);
    assert.equal(await evaluate("active()?.textContent"), "coluna 1199");
    assert.ok((await evaluate("rowNumbers().length")) < 40);
    assert.equal(await evaluate("rowNumbers().at(-1)"), 1200);
    assert.ok((await evaluate("document.querySelector('.result-scroll').scrollTop")) > 1000);
    await evaluate("mount('L', 50001); openColumnFilter(1)");
    assert.equal(await evaluate("!!filterPanel().querySelector('[data-filter-action=load-all]')"), true);
    await evaluate("filterSearch('depois')");
    await delay(0);
    await evaluate("filterLoadAll()");
    await delay(0);
    await evaluate("filterApply()");
    assert.deepEqual(await evaluate("rowNumbers()"), [50001]);
    await key("F10", 121, 8);
    await evaluate("mount('B', 1, 25)");
    assert.deepEqual(await evaluate("rowNumbers()"), [26]);
    assert.equal(await evaluate("active()?.textContent"), "novo resultado");
    assert.equal(await evaluate("document.querySelector('.result-scroll').scrollTop"), 0);
    assert.equal(await evaluate("!!document.querySelector('.result-grid-context')"), false);
    assert.equal(await evaluate("document.querySelector('[role=status]').textContent"), "");
    assert.equal(await evaluate("!!document.querySelector('.result-column-filter')"), false);
    await evaluate("mount('A')");
    assert.equal(await evaluate("!!document.querySelector('.result-column-filter')"), false);
    assert.equal(await evaluate("rowNumbers()[0]"), 1);
  });

  await t.test("bloco de células copia para o lado e para baixo, pelo teclado, pelo arraste e pelo menu", async () => {
    await evaluate("mount('B'); mount('A'); grid().focus()");
    await key("Home", 36, 2);
    await key("ArrowRight", 39, 8);
    assert.equal(await evaluate("grid().querySelectorAll('td[data-selected]').length"), 2);
    await key("c", 67, 2);
    await copied('"  a primeira\nlinha  "\tNULL');
    await key("c", 67, 10);
    await copied('repetido\trepetido\n"  a primeira\nlinha  "\tNULL');
    await key("h", 72, 10);
    await copied("repetido\trepetido");
    await key("Escape", 27);
    await key("Home", 36, 2);
    await key("ArrowDown", 40, 8);
    await key("c", 67, 2);
    await copied('"  a primeira\nlinha  "\n');
    await key("h", 72, 10);
    await copied("repetido");
    await key("F10", 121, 8);
    await evaluate("choose('Copiar com cabeçalhos')");
    await copied('repetido\n"  a primeira\nlinha  "\n');
    await evaluate(`(() => {
      const cells = [...grid().querySelectorAll("td")];
      const from = cells[0].getBoundingClientRect();
      const to = cells[3].getBoundingClientRect();
      const fire = (type, el, x, y, buttons) => el.dispatchEvent(new PointerEvent(type, {
        bubbles: true, cancelable: true, composed: true, pointerId: 1, pointerType: "mouse",
        button: 0, buttons, clientX: x, clientY: y, view: window,
      }));
      fire("pointerdown", cells[0], from.left + 4, from.top + 4, 1);
      fire("pointermove", cells[3], to.left + 4, to.top + 4, 1);
      fire("pointerup", cells[3], to.left + 4, to.top + 4, 0);
      cells[3].dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: to.left + 4, clientY: to.top + 4, view: window }));
    })()`);
    assert.equal(await evaluate("grid().querySelectorAll('td[data-selected]').length"), 4);
    await evaluate("grid().focus()");
    await key("c", 67, 2);
    await copied('"  a primeira\nlinha  "\tNULL\n\tNULL');
    await evaluate(`(() => {
      const cell = grid().querySelectorAll("td")[1];
      cell.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true, view: window }));
    })()`);
    assert.equal(await evaluate("grid().querySelectorAll('td[data-selected]').length"), 2);
    await key("ArrowDown", 40);
    await key("c", 67, 2);
    await copied("NULL");
  });

  await t.test("menu, atalhos e ícones exportam a grade filtrada e ordenada", async () => {
    await evaluate("mount('B'); mount('A')");
    await evaluate("openColumnFilter(1)");
    await evaluate("filterOnlySearch('alvo'); filterApply()");
    await evaluate("openColumnFilter(1)");
    await evaluate("filterSort('decrescente')");
    assert.deepEqual(await evaluate("rowNumbers()"), [913, 42]);
    await evaluate("grid().focus()");
    await key("F10", 121, 8);
    await evaluate("choose('Selecionar tudo')");
    await key("F10", 121, 8);
    await evaluate("choose('Copiar com cabeçalhos')");
    await copied("repetido\trepetido\nlinha 912\tALVO 912\nlinha 41\tALVO 41");
    await key("F10", 121, 8);
    await evaluate("choose('Salvar como Markdown')");
    await key("k", 75, 2);
    await key("x", 88, 2);
    await evaluate("tool('Salvar como Excel').click()");
    assert.deepEqual(await evaluate("savedResults.map(({ kind, rows }) => [kind, rows.map(row => row[1])])"), [
      ["md", ["ALVO 912", "ALVO 41"]],
      ["xml", ["ALVO 912", "ALVO 41"]],
      ["xlsx", ["ALVO 912", "ALVO 41"]],
    ]);
  });

  await t.test("clicar no nome seleciona a coluna e a seta abre o menu", async () => {
    await evaluate("mountNumbers()");
    await evaluate("grid().querySelector('.result-column-select').click()");
    assert.equal(await evaluate("!!document.querySelector('.result-column-filter')"), false);
    assert.equal(await evaluate("grid().querySelectorAll('td[data-selected]').length"), 4);
    assert.equal(await evaluate("grid().querySelector('.result-column-select').getAttribute('aria-pressed')"), "true");
    assert.equal(await evaluate("document.querySelector('.result-grid-summary').textContent"), "4 linhas · Soma 12,5 · Média 6,25");
    await evaluate("grid().querySelectorAll('.result-column-select')[1].click()");
    assert.equal(await evaluate("document.querySelector('.result-grid-summary').textContent"), "4 linhas");
    await evaluate("grid().querySelector('.result-column-menu').click()");
    assert.equal(await evaluate("!!document.querySelector('.result-column-filter')"), true);
    assert.equal(await evaluate("grid().querySelectorAll('.result-column-select')[1].getAttribute('aria-pressed')"), "true");
  });
});
