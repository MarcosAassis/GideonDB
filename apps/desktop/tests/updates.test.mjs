import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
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

const entry = "/updates-fixture.mjs";
const fixture = `
  import { mockIPC } from "@tauri-apps/api/mocks";
  import { createElement as h, StrictMode } from "react";
  import { createRoot } from "react-dom/client";
  import { useAppUpdate, updateStatus } from "/src/app/updates.ts";

  const root = createRoot(document.querySelector("#fixture"));
  const pause = () => new Promise(resolve => setTimeout(resolve, 20));
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  let release = null, offline = false, proceed = false;
  let checks = 0, installs = 0, closed = 0, finish;
  let value;

  mockIPC(async (command, args) => {
    switch (command) {
      case "plugin:app|version":
        return "0.1.0";
      case "plugin:updater|check":
        checks++;
        await pause();
        if (offline) throw new Error("offline");
        return release;
      case "plugin:dialog|message":
        assert(args.message.includes("0.1.1") && args.message.includes("Salve"), "confirmação sem aviso");
        return proceed ? "Instalar" : "Agora não";
      case "plugin:updater|download_and_install": {
        installs++;
        assert(args.rid === 17, "recurso incorreto");
        const emit = (index, message) =>
          window.__TAURI_INTERNALS__.runCallback(args.onEvent.id, { index, message });
        emit(0, { event: "Started", data: { contentLength: 200 } });
        emit(1, { event: "Progress", data: { chunkLength: 100 } });
        await new Promise(resolve => { finish = resolve; });
        emit(2, { event: "Finished" });
        window.__TAURI_INTERNALS__.runCallback(args.onEvent.id, { index: 3, end: true });
        if (installs === 1) throw new Error("assinatura rejeitada");
        return;
      }
      case "plugin:resources|close":
        closed++;
        return;
      default:
        throw new Error("IPC inesperado: " + command);
    }
  });

  function Fixture() {
    value = useAppUpdate(true);
    return h("p", null, updateStatus(value.state));
  }
  const render = key => root.render(h(StrictMode, null, h(Fixture, { key })));
  async function expect(phase) {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (value?.state.phase === phase) return;
      await pause();
    }
    throw new Error("Esperava " + phase + "; estado: " + JSON.stringify(value?.state));
  }

  try {
    render(1);
    await expect("current");
    assert(checks === 1 && value.installedVersion === "0.1.0", "consulta duplicada ou versão ausente");

    offline = true;
    render(2);
    await expect("checking");
    await expect("idle");
    assert(document.querySelector("p").textContent === "", "falha automática deve ser discreta");
    await value.checkForUpdate(true);
    await expect("check-error");

    offline = false;
    release = { rid: 17, version: "0.1.1", currentVersion: "0.1.0", rawJson: {} };
    render(3);
    await expect("available");
    assert(value.canInstall && installs === 0, "instalação antecipada");
    await value.installUpdate();
    await expect("available");
    assert(installs === 0, "cancelar iniciou o download");

    proceed = true;
    const first = value.installUpdate();
    await expect("downloading");
    assert(value.state.percent === 50 && value.busy, "progresso incorreto");
    await value.installUpdate();
    assert(installs === 1, "instalação duplicada");
    finish();
    await first;
    await expect("install-error");
    assert(value.canInstall, "instalação não pode ser tentada novamente");

    const retry = value.installUpdate();
    await expect("downloading");
    finish();
    await retry;
    await expect("installing");
    root.unmount();
    await pause();
    assert(installs === 2 && closed === 1, "recurso do updater não foi liberado");
    await fetch("/updates-outcome", { method: "POST", body: "ok" });
  } catch (error) {
    await fetch("/updates-outcome", { method: "POST", body: error.stack || String(error) });
  }
`;

test("Updater: abertura, indisponibilidade, confirmação, progresso e nova tentativa", {
  skip: !chromePath && "Chrome/Edge não encontrado (defina CHROME_BIN)",
  timeout: 45_000,
}, async (t) => {
  const temp = await mkdtemp(join(tmpdir(), "gideon-updates-"));
  const result = Promise.withResolvers();
  let browser, closed, server, diagnostics = "";
  const requests = [];
  t.after(async () => {
    try {
      browser?.kill();
      await closed;
    } finally {
      await server?.close();
      await rm(temp, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
    }
  });
  server = await createServer({
    root: fileURLToPath(new URL("../", import.meta.url)),
    cacheDir: join(temp, "vite"),
    configFile: false,
    optimizeDeps: {
      noDiscovery: true,
      include: ["react", "react-dom", "react-dom/client", "@tauri-apps/api/mocks", "@tauri-apps/api/core",
        "@tauri-apps/api/app", "@tauri-apps/plugin-dialog", "@tauri-apps/plugin-updater"],
    },
    server: { host: "127.0.0.1", port: 0, hmr: false, watch: null },
    plugins: [{
      name: "updates-fixture",
      configureServer({ middlewares }) {
        middlewares.use((request, response, next) => {
          requests.push(request.url);
          if (request.url === "/") {
            response.setHeader("Content-Type", "text/html; charset=utf-8");
            response.end(`<!doctype html><meta charset="utf-8"><div id="fixture"></div>
              <script type="module">import("${entry}").catch(error =>
                fetch("/updates-outcome", { method: "POST", body: String(error) }));</script>`);
          } else if (request.url === "/updates-outcome" && request.method === "POST") {
            request.setEncoding("utf8");
            let outcome = "";
            request.on("data", (chunk) => { outcome += chunk; });
            request.on("end", () => {
              response.end();
              result.resolve(outcome);
            });
          } else next();
        });
      },
      resolveId: (id) => id === entry ? `\0${entry}` : undefined,
      load: (id) => id === `\0${entry}` ? fixture : undefined,
    }],
  });
  await server.listen();
  browser = spawn(chromePath, [
    "--headless", "--no-first-run", "--disable-background-networking",
    `--user-data-dir=${join(temp, "chrome")}`,
    ...(process.getuid?.() === 0 ? ["--no-sandbox"] : []),
    `http://127.0.0.1:${server.httpServer.address().port}/`,
  ], { stdio: ["ignore", "ignore", "pipe"] });
  browser.stderr.on("data", (chunk) => { diagnostics = (diagnostics + chunk).slice(-4_000); });
  closed = once(browser, "close").catch(() => undefined);
  browser.once("error", result.reject);
  browser.once("exit", (code) => result.reject(new Error(`Chromium encerrou (${code}): ${diagnostics}`)));
  const deadline = setTimeout(() => {
    result.reject(new Error(`Fixture sem resultado. Requisições: ${requests.join(", ")}\n${diagnostics}`));
  }, 30_000);
  try {
    assert.equal(await result.promise, "ok");
  } finally {
    clearTimeout(deadline);
  }
});
