import { randomBytes, randomUUID } from "node:crypto";
import path from "node:path";
import { homedir } from "node:os";
import * as vscode from "vscode";
import {
  RESULT_FORMATS,
  exportFileName,
  resultToCsv,
  resultToJson,
  resultToMarkdown,
  resultToXlsx,
  resultToXml,
  type ResultFormat,
} from "../../desktop/src/features/query/exportResult";
import { dropCompletion, emptyCompletion, suggestSql, type CompletionCache } from "./complete";
import { gridClient } from "./resultGridClient";
import type { GideonHost } from "./host";
import type { QueryBinding, SavedConnection } from "./sql";

export interface ResultPage {
  queryId: string;
  columns: { name: string; dataType: string }[];
  rows: Array<Array<string | null>>;
  rowCount: number | null;
  fetched: number;
  done: boolean;
  truncated: boolean;
  durationMs: number;
  command: string;
}

interface Session {
  panel: vscode.WebviewPanel;
  binding: QueryBinding;
  connections: SavedConnection[];
  page: ResultPage | null;
  generation: number;
  queryId: string | null;
  completion: CompletionCache;
}

export class QueryPanels implements vscode.Disposable {
  private readonly sessions = new Map<vscode.WebviewPanel, Session>();
  private active: vscode.WebviewPanel | null = null;
  private readonly nonce = randomBytes(16).toString("hex");

  constructor(
    private readonly host: GideonHost,
    private readonly icon: vscode.Uri,
    private readonly onActive: (active: boolean) => void,
  ) {}

  dispose(): void {
    for (const panel of this.sessions.keys()) panel.dispose();
    this.sessions.clear();
  }

  async open(sql: string, binding: QueryBinding): Promise<void> {
    const connections = await this.host.listConnections();
    const panel = vscode.window.createWebviewPanel("gideondb.query", titleOf(binding), vscode.ViewColumn.Active, {
      enableScripts: true,
      retainContextWhenHidden: true,
    });
    panel.iconPath = this.icon;
    const session: Session = {
      panel, binding, connections, page: null, generation: 0, queryId: null, completion: emptyCompletion(),
    };
    this.sessions.set(panel, session);
    this.active = panel;
    this.onActive(true);
    panel.onDidChangeViewState(() => {
      if (panel.active) this.active = panel;
      this.onActive([...this.sessions.values()].some((item) => item.panel.active));
    });
    panel.onDidDispose(() => {
      this.sessions.delete(panel);
      if (this.active === panel) this.active = [...this.sessions.keys()].at(-1) ?? null;
      this.onActive(this.active !== null && this.sessions.get(this.active)?.panel.active === true);
    });
    panel.webview.onDidReceiveMessage((message: { type?: string; sql?: string; id?: string; offset?: number; requestId?: number; text?: string; notice?: string; format?: string; columns?: unknown; rows?: unknown }) => {
      if (message?.type === "ready") {
        void panel.webview.postMessage({ type: "init", sql, binding, connections });
        return;
      }
      if (message?.type === "run" && typeof message.sql === "string") {
        void this.execute(session, message.sql);
        return;
      }
      if (message?.type === "cancel") {
        this.cancel(session);
        return;
      }
      if (message?.type === "copy" && typeof message.text === "string") {
        void this.copyResult(session, message.text, message.notice);
        return;
      }
      if (message?.type === "export" && typeof message.format === "string") {
        void this.exportResult(session, message.format, message.columns, message.rows);
        return;
      }
      if (message?.type === "complete" && typeof message.sql === "string" && typeof message.offset === "number") {
        void this.complete(session, message.sql, message.offset, message.requestId);
        return;
      }
      if (message?.type === "newQuery") {
        void vscode.commands.executeCommand("gideondb.newQuery");
        return;
      }
      if (message?.type === "connection" && typeof message.id === "string") {
        const next = session.connections.find((item) => item.id === message.id);
        if (!next) return;
        dropCompletion(session.completion);
        session.binding = {
          connectionId: next.id,
          name: next.name,
          engine: next.engine,
          database: next.database,
          readOnly: next.readOnly,
        };
        panel.title = titleOf(session.binding);
        void panel.webview.postMessage({ type: "binding", binding: session.binding });
      }
    });
    panel.webview.html = pageHtml(this.nonce);
  }

  requestRun(): void {
    const panel = this.active;
    if (!panel) {
      void vscode.window.showInformationMessage("Abra uma consulta pelo painel do GideonDB.");
      return;
    }
    void panel.webview.postMessage({ type: "requestRun" });
  }

  private cancel(session: Session): void {
    session.generation += 1;
    if (session.queryId) this.host.cancel(session.binding.connectionId, session.queryId);
    session.queryId = null;
    void session.panel.webview.postMessage({ type: "running", running: false });
  }

  private async complete(session: Session, sql: string, offset: number, requestId: unknown): Promise<void> {
    try {
      const result = await suggestSql(this.host, session.binding, session.completion, sql, offset);
      void session.panel.webview.postMessage({ type: "suggestions", requestId, ...result });
    } catch {
      void session.panel.webview.postMessage({ type: "suggestions", requestId, items: [], start: offset, end: offset });
    }
  }

  private async copyResult(session: Session, text: string, notice: unknown): Promise<void> {
    await vscode.env.clipboard.writeText(text);
    void session.panel.webview.postMessage({
      type: "copied",
      message: typeof notice === "string" && notice !== "" ? notice : "Seleção copiada.",
    });
  }

  private async exportResult(session: Session, format: string, columns?: unknown, rows?: unknown): Promise<void> {
    const page = session.page;
    const chosen = RESULT_FORMATS.find((item) => item.kind === format);
    if (!page || !chosen || page.columns.length === 0) return;
    const data = visibleTable(page, columns, rows);
    const fileName = exportFileName(session.binding.name, chosen.kind);
    const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? homedir();
    const target = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(path.join(folder, fileName)),
      filters: { [chosen.label]: [chosen.kind] },
    });
    if (!target) return;
    let omitted = 0;
    const bytes = chosen.kind === "xlsx"
      ? (() => {
          const workbook = resultToXlsx(data);
          omitted = workbook.omitted;
          return workbook.bytes;
        })()
      : new TextEncoder().encode(textOf(chosen.kind, data));
    await vscode.workspace.fs.writeFile(target, bytes);
    const count = (data.rows.length - omitted).toLocaleString("pt-BR");
    const excel = omitted > 0 ? " O arquivo atingiu o limite do Excel." : "";
    const limited = page.truncated ? " O resultado foi limitado pelo motor." : "";
    void vscode.window.showInformationMessage(`${target.fsPath} salvo com ${count} linhas.${excel}${limited}`);
  }

  private async execute(session: Session, sql: string): Promise<void> {
    if (sql.trim() === "") return;
    const token = ++session.generation;
    const binding = session.binding;
    const queryId = `vscode-${randomUUID()}`;
    session.queryId = queryId;
    void session.panel.webview.postMessage({ type: "running", running: true });
    try {
      let outcome = asOutcome(await this.host.execute(binding.connectionId, sql, binding.database, false, queryId));
      if (token !== session.generation) return;
      if ("needsConfirm" in outcome) {
        const choice = await vscode.window.showWarningMessage(
          `Esta instrução foi identificada como ${outcome.keyword} e pode alterar dados em ${binding.name}.`,
          { modal: true },
          "Executar",
        );
        if (choice !== "Executar" || token !== session.generation) {
          void session.panel.webview.postMessage({ type: "running", running: false });
          return;
        }
        const confirmedId = `vscode-${randomUUID()}`;
        session.queryId = confirmedId;
        outcome = asPage(await this.host.execute(binding.connectionId, sql, binding.database, true, confirmedId));
      }
      if (token !== session.generation) return;
      const started = outcome.durationMs;
      session.page = outcome;
      void session.panel.webview.postMessage({ type: "result", page: outcome });
      while (!outcome.done && token === session.generation) {
        const next = asPage(await this.host.fetch(binding.connectionId, outcome.queryId, outcome.fetched));
        if (token !== session.generation) return;
        outcome = { ...next, rows: outcome.rows.concat(next.rows), durationMs: started };
        session.page = outcome;
        void session.panel.webview.postMessage({ type: "append", page: next });
      }
    } catch (error) {
      if (token !== session.generation) return;
      const message = error instanceof Error ? error.message : "Falha ao consultar.";
      void session.panel.webview.postMessage({ type: "error", message });
    } finally {
      if (token === session.generation) {
        session.queryId = null;
        void session.panel.webview.postMessage({ type: "running", running: false });
      }
    }
  }
}

function visibleTable(page: ResultPage, columns: unknown, rows: unknown): Pick<ResultPage, "columns" | "rows"> {
  if (!Array.isArray(columns) || !Array.isArray(rows)) return page;
  const named = columns.every((column) => column && typeof column === "object" && "name" in column && typeof column.name === "string");
  const tabular = rows.every((row) => Array.isArray(row));
  if (!named || !tabular) return page;
  return { columns: columns as ResultPage["columns"], rows: rows as ResultPage["rows"] };
}

function textOf(kind: ResultFormat, data: Pick<ResultPage, "columns" | "rows">): string {
  if (kind === "csv") return resultToCsv(data);
  if (kind === "json") return resultToJson(data);
  if (kind === "md") return resultToMarkdown(data);
  return resultToXml(data);
}

function titleOf(binding: QueryBinding): string {
  return `Consulta · ${binding.name}`;
}

function asOutcome(value: unknown): ResultPage | { needsConfirm: true; keyword: string } {
  if (value && typeof value === "object" && "needsConfirm" in value && value.needsConfirm === true && "keyword" in value && typeof value.keyword === "string") {
    return { needsConfirm: true, keyword: value.keyword };
  }
  return asPage(value);
}

function asPage(value: unknown): ResultPage {
  if (!value || typeof value !== "object" || !("queryId" in value) || !("columns" in value) || !("rows" in value)) {
    throw new Error("O host não devolveu o resultado.");
  }
  return value as ResultPage;
}

function pageHtml(nonce: string): string {
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'" />
  <style>
    html, body { height: 100%; margin: 0; }
    body { display: flex; flex-direction: column; color: var(--vscode-foreground); background: var(--vscode-editor-background); font: 13px/1.4 var(--vscode-font-family); }
    .toolbar { flex: none; display: flex; align-items: center; gap: 8px; min-height: 34px; padding: 4px 8px; border-bottom: 1px solid var(--vscode-panel-border); background: var(--vscode-sideBar-background); }
    button, select { font: inherit; color: var(--vscode-foreground); background: transparent; border: 0; border-radius: 3px; height: 26px; }
    button { padding: 0 8px; }
    button:hover, select:hover { background: var(--vscode-toolbar-hoverBackground); }
    button:disabled { opacity: 0.45; }
    button.run { color: var(--vscode-button-foreground); background: var(--vscode-button-background); }
    select { max-width: 280px; padding: 0 4px; }
    .badge { margin-left: auto; opacity: 0.75; font-size: 12px; }
    #editor { flex: 1; min-height: 96px; display: flex; }
    textarea { flex: 1; width: 100%; margin: 0; padding: 8px 12px; border: 0; resize: none; tab-size: 2; color: var(--vscode-editor-foreground); background: var(--vscode-editor-background); font: 13px/1.5 var(--vscode-editor-font-family, ui-monospace, monospace); }
    textarea:focus { outline: none; }
    .split { flex: none; height: 6px; cursor: row-resize; background: var(--vscode-panel-border); }
    .results { flex: 1; min-height: 96px; display: flex; flex-direction: column; }
    .summary { flex: none; display: flex; gap: 12px; align-items: center; padding: 6px 10px; border-bottom: 1px solid var(--vscode-panel-border); }
    .summary .actions { margin-left: auto; display: flex; gap: 4px; }
    #notice { opacity: 0.8; }
    body.grid-max #editor, body.grid-max .split { display: none; }
    .error { flex: none; margin: 8px 10px 0; padding: 8px 10px; border-radius: 4px; background: var(--vscode-inputValidation-errorBackground); color: var(--vscode-errorForeground); }
    .wrap { flex: 1; overflow: auto; }
    table { border-collapse: collapse; font: 12px/23px var(--vscode-editor-font-family, ui-monospace, monospace); }
    table:focus { outline: none; }
    th, td { border: 1px solid var(--vscode-panel-border); padding: 0 8px; height: 23px; white-space: pre; vertical-align: middle; }
    thead th { position: sticky; top: 0; z-index: 2; background: var(--vscode-editor-background); text-align: left; }
    .corner, .row-index { position: sticky; left: 0; z-index: 1; width: 4.2em; padding: 0; text-align: center; color: var(--vscode-descriptionForeground); background: var(--vscode-sideBar-background); }
    thead .corner { z-index: 3; }
    .col { display: flex; align-items: stretch; }
    .col .name { flex: 1; height: 22px; padding: 0 4px; text-align: left; }
    .col .chevron { width: 18px; height: 22px; padding: 0; }
    th[data-filtered] .chevron { color: var(--vscode-focusBorder); }
    td.picked { background: var(--vscode-editor-selectionBackground); }
    td[data-active] { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
    .spacer td { padding: 0; border: 0; }
    .filter { position: fixed; z-index: 7; display: flex; flex-direction: column; gap: 6px; width: 280px; max-height: 420px; padding: 8px; background: var(--vscode-editorWidget-background); color: var(--vscode-foreground); border: 1px solid var(--vscode-widget-border); box-shadow: 0 4px 16px rgba(0, 0, 0, .35); }
    .filter .sort, .filter .filter-actions { display: flex; flex-direction: column; gap: 2px; }
    .filter .filter-actions { padding-top: 4px; border-top: 1px solid var(--vscode-widget-border); }
    .filter button { display: flex; width: 100%; height: auto; justify-content: flex-start; padding: 4px 8px; }
    .filter input[type="search"] { width: 100%; height: 26px; box-sizing: border-box; color: var(--vscode-input-foreground); background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, transparent); }
    .filter .values { overflow: auto; display: flex; flex-direction: column; gap: 2px; max-height: 220px; }
    .filter label { display: flex; gap: 6px; align-items: center; }
    .filter label span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .filter .actions { display: flex; gap: 6px; }
    .filter .actions button { flex: 1; justify-content: center; }
    .filter .primary { color: var(--vscode-button-foreground); background: var(--vscode-button-background); }
    .filter p { margin: 0; color: var(--vscode-descriptionForeground); }
    .filter p button { display: inline; width: auto; padding: 0; color: var(--vscode-textLink-foreground); text-decoration: underline; }
    .null { opacity: 0.55; }
    .hidden { display: none; }
    #mirror { position: fixed; top: 0; left: 0; visibility: hidden; white-space: pre-wrap; word-wrap: break-word; overflow: hidden; }
    .suggest { position: fixed; z-index: 5; min-width: 240px; max-width: 520px; max-height: 260px; overflow: auto; background: var(--vscode-editorSuggestWidget-background, var(--vscode-editorWidget-background)); color: var(--vscode-editorSuggestWidget-foreground, var(--vscode-foreground)); border: 1px solid var(--vscode-editorSuggestWidget-border, var(--vscode-widget-border)); box-shadow: 0 4px 16px rgba(0, 0, 0, .35); }
    .suggest button { display: flex; width: 100%; height: auto; gap: 8px; padding: 3px 8px; border-radius: 0; text-align: left; }
    .suggest button[aria-selected="true"] { background: var(--vscode-editorSuggestWidget-selectedBackground, var(--vscode-list-activeSelectionBackground)); }
    .suggest .kind { flex: none; width: 4.2em; opacity: .7; font-size: 11px; }
    .suggest .detail { margin-left: auto; opacity: .7; }
    .menu { position: fixed; z-index: 6; min-width: 260px; padding: 4px 0; background: var(--vscode-menu-background, var(--vscode-editorWidget-background)); color: var(--vscode-menu-foreground, var(--vscode-foreground)); border: 1px solid var(--vscode-menu-border, var(--vscode-widget-border)); box-shadow: 0 4px 16px rgba(0, 0, 0, .35); }
    .menu button { display: flex; width: 100%; height: auto; justify-content: space-between; gap: 16px; padding: 4px 12px; border-radius: 0; text-align: left; }
    .menu button:hover { background: var(--vscode-menu-selectionBackground, var(--vscode-list-activeSelectionBackground)); }
    .menu kbd { opacity: .7; }
    .menu hr { border: 0; border-top: 1px solid var(--vscode-menu-separatorBackground, var(--vscode-panel-border)); margin: 4px 0; }
  </style>
</head>
<body>
  <div class="toolbar">
    <button id="run" class="run" type="button" title="Executar (F5 ou Ctrl+Enter)">Executar</button>
    <button id="cancel" type="button" disabled>Cancelar</button>
    <select id="connection" aria-label="Conexão da consulta"></select>
    <span id="badge" class="badge"></span>
  </div>
  <div id="editor"><textarea id="sql" spellcheck="false" aria-label="Consulta SQL"></textarea></div>
  <div id="mirror" aria-hidden="true"></div>
  <div id="suggest" class="suggest hidden" role="listbox"></div>
  <div id="split" class="split" title="Redimensionar"></div>
  <div class="results">
    <div id="error" class="error hidden"></div>
    <div class="summary">
      <span id="summary">Escreva a consulta e execute.</span>
      <span id="notice"></span>
      <span class="actions">
        <button id="maximize" type="button" title="Maximizar grade">Maximizar</button>
        <button id="copy" type="button" disabled title="Copiar a seleção (Ctrl+C)">Copiar</button>
        <button id="export" type="button" disabled title="Copiar e exportar">Exportar</button>
      </span>
    </div>
    <div class="wrap" id="wrap"><table id="grid" tabindex="0" aria-label="Resultado da consulta"><thead id="head"></thead><tbody id="body"></tbody></table></div>
    <div id="menu" class="menu hidden" role="menu" aria-label="Ações do resultado"></div>
    <div id="filter" class="filter hidden" role="dialog" aria-label="Filtro da coluna"></div>
  </div>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const sql = document.getElementById("sql");
    const runButton = document.getElementById("run");
    const cancelButton = document.getElementById("cancel");
    const connection = document.getElementById("connection");
    const badge = document.getElementById("badge");
    const errorBox = document.getElementById("error");
    const summary = document.getElementById("summary");
    const notice = document.getElementById("notice");
    const copyButton = document.getElementById("copy");
    const exportButton = document.getElementById("export");
    const head = document.getElementById("head");
    const body = document.getElementById("body");
    const grid = document.getElementById("grid");
    const wrap = document.getElementById("wrap");
    const menu = document.getElementById("menu");
    const editor = document.getElementById("editor");
    const split = document.getElementById("split");
    const suggest = document.getElementById("suggest");
    const mirror = document.getElementById("mirror");
    const kindLabel = { keyword: "palavra", database: "banco", schema: "schema", table: "tabela", column: "coluna" };
    let page = null;
    let suggestItems = [];
    let suggestIndex = 0;
    let suggestRange = null;
    let suggestRequest = 0;
    let suggestTimer = 0;
    let chordUntil = 0;
    let binding = null;
    const formats = [
      ["csv", "CSV", "C"],
      ["xlsx", "Excel", "E"],
      ["json", "JSON", "J"],
      ["md", "Markdown", "M"],
      ["xml", "XML", "X"],
    ];
    function currentSql() {
      if (sql.selectionStart !== sql.selectionEnd) return sql.value.slice(sql.selectionStart, sql.selectionEnd);
      return sql.value;
    }
    function postRun() { vscode.postMessage({ type: "run", sql: currentSql() }); }
    runButton.addEventListener("click", postRun);
    cancelButton.addEventListener("click", () => vscode.postMessage({ type: "cancel" }));
    copyButton.addEventListener("click", () => copyKind("data"));
    exportButton.addEventListener("click", (event) => {
      const box = event.currentTarget.getBoundingClientRect();
      openMenu(box.left, box.bottom + 4);
    });
    connection.addEventListener("change", () => vscode.postMessage({ type: "connection", id: connection.value }));
    sql.addEventListener("keydown", (event) => {
      if (!suggest.classList.contains("hidden")) {
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          moveSuggest(event.key === "ArrowDown" ? 1 : -1);
          return;
        }
        if (event.key === "Escape") {
          event.preventDefault();
          hideSuggest();
          return;
        }
        if ((event.key === "Enter" && !event.ctrlKey) || event.key === "Tab") {
          event.preventDefault();
          acceptSuggest();
          return;
        }
      }
      if ((event.ctrlKey || event.metaKey) && event.key === " " && !event.altKey) {
        event.preventDefault();
        hideSuggest();
        askComplete();
        return;
      }
      if (event.key === "Tab" && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        const start = sql.selectionStart;
        sql.setRangeText("  ", start, sql.selectionEnd, "end");
      }
    });
    sql.addEventListener("input", () => {
      window.clearTimeout(suggestTimer);
      suggestTimer = window.setTimeout(askComplete, 80);
    });
    sql.addEventListener("blur", () => window.setTimeout(hideSuggest, 120));
    window.addEventListener("keydown", (event) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && (event.key === "n" || event.key === "N")) {
        event.preventDefault();
        hideSuggest();
        vscode.postMessage({ type: "newQuery" });
        return;
      }
      if (event.key === "F5" || ((event.ctrlKey || event.metaKey) && event.key === "Enter")) {
        event.preventDefault();
        hideSuggest();
        hideMenu();
        return;
      }
      if (event.altKey || !page) return;
      if (event.target && event.target.closest && event.target.closest("input, textarea, select")) return;
      if (!document.querySelector(".results").contains(event.target)) return;
      const key = event.key.length === 1 ? event.key.toUpperCase() : event.key;
      const modifier = event.ctrlKey || event.metaKey;
      if (modifier && !event.shiftKey && key === "K") {
        event.preventDefault();
        chordUntil = Date.now() + 1500;
        return;
      }
      if (modifier && Date.now() <= chordUntil) {
        chordUntil = 0;
        const format = formats.find((item) => item[2] === key);
        if (format) {
          event.preventDefault();
          hideMenu();
          exportAs(format[0]);
        }
        return;
      }
      chordUntil = 0;
      if (modifier && event.shiftKey && key === "C") { event.preventDefault(); copyKind("withHeaders"); return; }
      if (modifier && event.shiftKey && key === "H") { event.preventDefault(); copyKind("headers"); return; }
      if (modifier && !event.shiftKey && key === "C") { event.preventDefault(); copyKind("data"); return; }
      if (modifier && !event.shiftKey && key === "A") { event.preventDefault(); selectAll(); }
    });
    window.addEventListener("mousedown", (event) => {
      if (!menu.contains(event.target) && event.target !== exportButton) hideMenu();
      const filter = document.getElementById("filter");
      if (filter && !filter.contains(event.target) && !(event.target.closest && event.target.closest(".chevron"))) hideFilter();
    });
    split.addEventListener("mousedown", (event) => {
      const startY = event.clientY;
      const startH = editor.offsetHeight;
      function move(next) {
        const height = Math.max(96, startH + (next.clientY - startY));
        editor.style.flex = "none";
        editor.style.height = height + "px";
      }
      function up() {
        window.removeEventListener("mousemove", move);
        window.removeEventListener("mouseup", up);
      }
      window.addEventListener("mousemove", move);
      window.addEventListener("mouseup", up);
    });
    window.addEventListener("message", (event) => {
      const message = event.data;
      if (message.type === "init") {
        sql.value = message.sql || "";
        fillConnections(message.connections, message.binding);
        sql.focus();
        sql.selectionStart = sql.value.length;
        sql.selectionEnd = sql.value.length;
      } else if (message.type === "binding") {
        applyBinding(message.binding);
      } else if (message.type === "requestRun") {
        postRun();
      } else if (message.type === "running") {
        runButton.disabled = message.running;
        cancelButton.disabled = !message.running;
        if (message.running) {
          hideSuggest();
          hideMenu();
          hideFilter();
          notice.textContent = "";
          errorBox.classList.add("hidden");
          summary.textContent = "Executando…";
        }
      } else if (message.type === "error") {
        errorBox.textContent = message.message;
        errorBox.classList.remove("hidden");
        summary.textContent = "A consulta não rodou.";
      } else if (message.type === "result") {
        errorBox.classList.add("hidden");
        showResult(message.page);
      } else if (message.type === "append") {
        appendRows(message.page);
      } else if (message.type === "copied") {
        notice.textContent = message.message || "";
      } else if (message.type === "suggestions") {
        if (message.requestId !== suggestRequest) return;
        showSuggest(message);
      }
    });
    function askComplete() {
      const requestId = ++suggestRequest;
      vscode.postMessage({ type: "complete", sql: sql.value, offset: sql.selectionStart, requestId });
    }
    function hideSuggest() {
      suggest.classList.add("hidden");
      suggest.replaceChildren();
      suggestItems = [];
      suggestRange = null;
    }
    function showSuggest(message) {
      suggestItems = message.items || [];
      if (!suggestItems.length) { hideSuggest(); return; }
      suggestRange = { start: message.start, end: message.end };
      suggestIndex = 0;
      suggest.replaceChildren();
      suggestItems.forEach((item, index) => {
        const button = document.createElement("button");
        button.type = "button";
        button.setAttribute("role", "option");
        const kind = document.createElement("span");
        kind.className = "kind";
        kind.textContent = kindLabel[item.kind] || item.kind;
        const label = document.createElement("span");
        label.textContent = item.label;
        button.append(kind, label);
        if (item.detail) {
          const detail = document.createElement("span");
          detail.className = "detail";
          detail.textContent = item.detail;
          button.append(detail);
        }
        button.addEventListener("mousedown", (event) => event.preventDefault());
        button.addEventListener("click", () => { suggestIndex = index; acceptSuggest(); });
        suggest.append(button);
      });
      markSuggest();
      const point = caretPoint();
      suggest.style.left = Math.max(8, Math.min(point.x, window.innerWidth - 280)) + "px";
      suggest.style.top = Math.min(point.y, window.innerHeight - 80) + "px";
      suggest.classList.remove("hidden");
    }
    function markSuggest() {
      [...suggest.children].forEach((button, index) => {
        button.setAttribute("aria-selected", index === suggestIndex ? "true" : "false");
        if (index === suggestIndex) button.scrollIntoView({ block: "nearest" });
      });
    }
    function moveSuggest(step) {
      if (!suggestItems.length) return;
      suggestIndex = (suggestIndex + step + suggestItems.length) % suggestItems.length;
      markSuggest();
    }
    function acceptSuggest() {
      const item = suggestItems[suggestIndex];
      const range = suggestRange;
      hideSuggest();
      if (!item || !range) return;
      sql.focus();
      sql.setRangeText(item.insertText, range.start, range.end, "end");
    }
    function caretPoint() {
      const style = getComputedStyle(sql);
      mirror.style.font = style.font;
      mirror.style.width = sql.clientWidth + "px";
      mirror.style.padding = style.padding;
      mirror.style.lineHeight = style.lineHeight;
      mirror.textContent = sql.value.slice(0, sql.selectionStart);
      const mark = document.createElement("span");
      mark.textContent = " ";
      mirror.append(mark);
      const box = sql.getBoundingClientRect();
      const caret = mark.getBoundingClientRect();
      const origin = mirror.getBoundingClientRect();
      return {
        x: box.left + (caret.left - origin.left) - sql.scrollLeft,
        y: box.top + (caret.bottom - origin.top) - sql.scrollTop + 4,
      };
    }
    function fillConnections(rows, next) {
      connection.replaceChildren();
      for (const row of rows) {
        const option = document.createElement("option");
        option.value = row.id;
        option.textContent = row.name + " · " + row.engine;
        connection.append(option);
      }
      applyBinding(next);
    }
    function applyBinding(next) {
      binding = next;
      connection.value = next.connectionId;
      const parts = [];
      if (next.database) parts.push(next.database);
      if (next.readOnly) parts.push("somente leitura");
      badge.textContent = parts.join(" · ");
    }
    ${gridClient}
    vscode.postMessage({ type: "ready" });
  </script>
</body>
</html>`;
}
