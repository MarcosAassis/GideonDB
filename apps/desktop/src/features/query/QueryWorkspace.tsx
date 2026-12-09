import type { Catalog, Connection, QueryPage } from "@gideondb/contracts";
import { Database, Download, PanelBottom, Play, Plug, Plus, RefreshCw, Save, Square, Star, Unplug, X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { api, errorMessage } from "../../app/api";
import type { QueryMenuCommand, QueryMenuState } from "../../app/menuCommands";
import { Banner, Button, Dialog, Field } from "../../shared/ui";
import { save } from "@tauri-apps/plugin-dialog";
import { bytesToBase64, exportFileName, RESULT_FORMATS, resultToCsv, resultToJson, resultToMarkdown, resultToXlsx, resultToXml, type ResultData, type ResultFormat } from "./exportResult";
import { destructiveKeyword } from "./guard";
import { ResultGrid } from "./ResultGrid";
import { SqlEditor, type SqlEditorHandle } from "./SqlEditor";
import type { CatalogScope } from "./catalogScope";

interface QueryTab {
  id: string;
  title: string;
  sql: string;
  connectionId: string;
  engine: Connection["engine"];
  database: string | null;
  page: QueryPage | null;
  error: string | null;
  running: boolean;
  scriptId: string | null;
  scriptName: string | null;
  favorite: boolean;
}

interface PendingSql {
  connectionId: string;
  sql: string;
  token: number;
  scriptId?: string | null;
  scriptName?: string | null;
  favorite?: boolean;
  database?: string | null;
  forceNewTab?: boolean;
}

function contextDatabase(connection: Connection | undefined, catalog: Catalog | null | undefined): string | null {
  if (!connection) {
    return null;
  }
  if (connection.engine === "sqlserver") {
    return catalog?.currentDatabase || connection.databaseName || null;
  }
  if (connection.engine === "postgres" || connection.engine === "mysql") {
    return connection.databaseName;
  }
  return connection.schemaName || connection.serviceName;
}

function sqlServerDatabaseGroups(catalog: Catalog | null, selected: string | null): { users: string[]; system: string[] } {
  const listed = catalog?.databases ?? [];
  const users = listed.filter((item) => !item.system).map((item) => item.name);
  const system = listed.filter((item) => item.system).map((item) => item.name);
  if (selected && !users.includes(selected) && !system.includes(selected)) {
    users.unshift(selected);
  }
  return { users, system };
}

const PAGE_SIZE = 1000;
const EDITOR_MIN = 120;
const EDITOR_KEY = "gideondb-editor-height";
const RESULT_VIEWS = [{ id: "results", label: "Resultados" }, { id: "messages", label: "Mensagens" }] as const;
const textExport = { csv: resultToCsv, json: resultToJson, md: resultToMarkdown, xml: resultToXml };

function storedEditorHeight(): number {
  const raw = Number(localStorage.getItem(EDITOR_KEY));
  return Number.isFinite(raw) && raw >= EDITOR_MIN ? raw : 220;
}

function blankTab(
  index: number,
  connection: Connection,
  source?: PendingSql,
  catalog?: Catalog,
  id: string = crypto.randomUUID(),
): QueryTab {
  const savedDatabase = connection.engine === "sqlserver" ? source?.database : null;
  return {
    id,
    title: source?.scriptName || `Consulta ${index}`,
    sql: source?.sql ?? "",
    connectionId: connection.id,
    engine: connection.engine,
    database: savedDatabase || contextDatabase(connection, null) || contextDatabase(connection, catalog),
    page: null,
    error: null,
    running: false,
    scriptId: source?.scriptId ?? null,
    scriptName: source?.scriptName ?? null,
    favorite: source?.favorite === true,
  };
}

export function QueryWorkspace({
  connections,
  selectedId,
  activeIds,
  versions,
  catalogs,
  catalogScopes,
  catalogStatus,
  initialConnectionId,
  pending,
  pendingSql,
  onConnect,
  onDisconnect,
  onPendingConsumed,
  onStatus,
  onTabDatabase,
  onMenuState,
  shortcutsActive,
}: {
  connections: Connection[];
  selectedId: string | null;
  activeIds: string[];
  versions: Record<string, string>;
  catalogs: Record<string, Catalog>;
  catalogScopes: Record<string, CatalogScope>;
  catalogStatus: Record<string, "idle" | "loading" | "ready" | "error">;
  initialConnectionId: string;
  pending: "connect" | "disconnect" | "test" | "duplicate" | null;
  pendingSql: PendingSql | null;
  onConnect: (connection: Connection) => void;
  onDisconnect: (connection: Connection) => void;
  onPendingConsumed: () => void;
  onStatus: (text: string) => void;
  onTabDatabase: (context: { connectionId: string; database: string } | null) => void;
  onMenuState?: (menu: QueryMenuState | null) => void;
  shortcutsActive: boolean;
}) {
  const [tabs, setTabs] = useState<QueryTab[]>(() => {
    const owner = connections.find((item) => item.id === initialConnectionId);
    return owner ? [blankTab(1, owner)] : [];
  });
  const [activeId, setActiveId] = useState(() => "");
  const runs = useRef(new Map<string, { queryId: string; tabId: string; cancellation?: Promise<void> }>());
  const openedPendingSql = useRef<PendingSql | null>(null);
  const [confirmSql, setConfirmSql] = useState<{ tabId: string; sql: string; connectionId: string; database: string | null; keyword: string } | null>(null);
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveName, setSaveName] = useState("");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [favoriteOnSave, setFavoriteOnSave] = useState(false);
  const [savingScript, setSavingScript] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const exportPending = useRef(false);
  const [resultsOpen, setResultsOpen] = useState(true);
  const [resultView, setResultView] = useState<"results" | "messages">("results");
  const resultId = useId();
  const [editorHeight, setEditorHeight] = useState(storedEditorHeight);
  const [dragging, setDragging] = useState(false);
  const workspaceRef = useRef<HTMLElement>(null);
  const editorRef = useRef<SqlEditorHandle>(null);
  const commandRef = useRef<(command: QueryMenuCommand) => void>(() => undefined);
  const editorHeightRef = useRef(editorHeight);
  editorHeightRef.current = editorHeight;
  const shortcutRef = useRef({ active: false, blocked: false, run: () => undefined as void });
  const active = tabs.find((tab) => tab.id === activeId) ?? tabs[0];
  const tabConnection = connections.find((item) => item.id === active?.connectionId) ?? null;
  const tabConnected = active ? activeIds.includes(active.connectionId) : false;
  const tabVersion = active ? (versions[active.connectionId] ?? null) : null;
  const tabCatalog = active && tabConnected ? (catalogs[active.connectionId] ?? null) : null;
  const tabCatalogScope = active && tabConnected && !runs.current.has(active.connectionId) && pending !== "disconnect" && catalogStatus[active.connectionId] !== "loading"
    ? catalogScopes[active.connectionId]
    : undefined;
  const tabName = tabConnection?.name ?? "Conexão removida";
  const databaseLabel = active?.engine === "oracle" ? "Schema" : "Base de dados";
  const databaseGroups = sqlServerDatabaseGroups(tabCatalog, active?.database ?? null);
  const tabConnectionId = tabConnection?.id;
  const tabDatabase = active?.engine === "sqlserver" ? active.database : null;

  useEffect(() => {
    onTabDatabase(tabConnectionId && tabDatabase ? { connectionId: tabConnectionId, database: tabDatabase } : null);
  }, [tabConnectionId, tabDatabase, onTabDatabase]);

  useEffect(() => {
    setActiveId((current) => current || tabs[0]?.id || "");
  }, [tabs]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const run = event.key === "F5";
      const toggle = (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "r";
      if (!run && !toggle) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const shortcut = shortcutRef.current;
      if (!shortcut.active || shortcut.blocked ||
          document.querySelector(".top-menu-popup, .top-palette, [aria-modal=true]")) {
        return;
      }
      if (run) {
        shortcut.run();
        return;
      }
      setResultsOpen((open) => !open);
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  useEffect(() => {
    if (!pendingSql || openedPendingSql.current === pendingSql) {
      return;
    }
    const owner = connections.find((item) => item.id === pendingSql.connectionId);
    if (!owner) {
      return;
    }
    openedPendingSql.current = pendingSql;
    const nextId = crypto.randomUUID();
    setTabs((current) => {
      const onlyBlank =
        !pendingSql.forceNewTab &&
        current.length === 1 &&
        current[0]?.sql.trim() === "" &&
        !current[0].page &&
        !current[0].running;
      const tab = blankTab(
        onlyBlank ? 1 : current.length + 1,
        owner,
        pendingSql,
        catalogs[owner.id],
        nextId,
      );
      return onlyBlank ? [tab] : [...current, tab];
    });
    setActiveId(nextId);
    onPendingConsumed();
  }, [pendingSql, connections, catalogs, onPendingConsumed]);

  useEffect(() => {
    setTabs((current) => {
      let changed = false;
      const next = current.map((tab) => {
        if (tab.database) {
          return tab;
        }
        const connection = connections.find((item) => item.id === tab.connectionId);
        const database = contextDatabase(connection, catalogs[tab.connectionId]);
        if (!database) {
          return tab;
        }
        changed = true;
        return { ...tab, database };
      });
      return changed ? next : current;
    });
  }, [catalogs, connections]);

  function patch(id: string, update: Partial<QueryTab>) {
    setTabs((current) => current.map((tab) => (tab.id === id ? { ...tab, ...update } : tab)));
  }

  function askRun() {
    if (!active || !tabConnected || active.running || pending !== null) {
      return;
    }
    const keyword = destructiveKeyword(active.sql, active.engine);
    if (keyword) {
      setConfirmSql({
        tabId: active.id,
        sql: active.sql,
        connectionId: active.connectionId,
        database: active.engine === "sqlserver" ? active.database : null,
        keyword,
      });
      return;
    }
    void runSql(active.id, active.sql, active.connectionId, active.engine === "sqlserver" ? active.database : null);
  }

  shortcutRef.current = {
    active: shortcutsActive,
    blocked: confirmSql !== null || saveOpen || exportOpen,
    run: askRun,
  };

  function limitEditorHeight(height: number): number {
    const host = workspaceRef.current;
    const max = host ? Math.max(EDITOR_MIN, host.clientHeight - 220) : 640;
    return Math.min(max, Math.max(EDITOR_MIN, height));
  }

  function rememberEditorHeight(height: number) {
    const next = limitEditorHeight(height);
    editorHeightRef.current = next;
    setEditorHeight(next);
    localStorage.setItem(EDITOR_KEY, String(Math.round(next)));
  }

  function startResize(event: ReactPointerEvent<HTMLDivElement>) {
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const startY = event.clientY;
    const start = editorHeightRef.current;
    setDragging(true);
    function move(next: PointerEvent) {
      rememberEditorHeight(start + next.clientY - startY);
    }
    function stop() {
      setDragging(false);
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", stop);
      handle.removeEventListener("pointercancel", stop);
    }
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", stop);
    handle.addEventListener("pointercancel", stop);
  }

  async function runSql(tabId: string, sql: string, connectionId: string, database: string | null) {
    if (!activeIds.includes(connectionId) || pending !== null) {
      return;
    }
    if (runs.current.has(connectionId)) {
      const message = "Aguarde a consulta da outra aba terminar nesta conexão.";
      onStatus(message);
      if (runs.current.get(connectionId)?.tabId !== tabId) {
        patch(tabId, { error: message });
      }
      return;
    }
    const queryId = crypto.randomUUID();
    const run: { queryId: string; tabId: string; cancellation?: Promise<void> } = { queryId, tabId };
    runs.current.set(connectionId, run);
    patch(tabId, { running: true, error: null, page: null });
    onStatus("Executando…");
    try {
      let page = await api.executeSql({
        connectionId,
        queryId,
        sql,
        pageSize: PAGE_SIZE,
        database,
      });
      page = { ...page, offset: 0 };
      while (!run.cancellation) {
        const count = page.rows.length.toLocaleString("pt-BR");
        patch(tabId, { page, error: null });
        onStatus(page.done ? `${page.command} · ${count} linhas · ${page.durationMs} ms` : `${count} linhas carregadas…`);
        if (page.done) {
          break;
        }
        const next = await api.fetchPage({ connectionId, queryId, offset: page.fetched });
        page = {
          ...next,
          columns: page.columns.length > 0 ? page.columns : next.columns,
          rows: page.rows.concat(next.rows),
          offset: 0,
        };
      }
    } catch (error) {
      if (!run.cancellation) {
        const message = errorMessage(error);
        patch(tabId, { error: message });
        onStatus(message);
      }
    } finally {
      try {
        if (run.cancellation) {
          await run.cancellation;
          onStatus("Consulta cancelada.");
        }
      } catch (error) {
        const message = errorMessage(error);
        patch(tabId, { error: message });
        onStatus(message);
      } finally {
        runs.current.delete(connectionId);
        patch(tabId, { running: false });
      }
    }
  }

  async function persistScript(tab: QueryTab, name: string, markFavorite: boolean) {
    const saved = await api.saveScript({
      id: tab.scriptId,
      name,
      engine: tab.engine,
      connectionId: tab.connectionId,
      database: tab.engine === "sqlserver" ? tab.database : null,
      sql: tab.sql,
      favoriteOnSave: markFavorite,
    });
    patch(tab.id, { scriptId: saved.id, scriptName: saved.name, title: saved.name, favorite: saved.favorite });
    return saved;
  }

  async function saveScript() {
    if (!active || savingScript) {
      return;
    }
    const name = saveName.trim();
    if (name === "") {
      setSaveError("Informe o nome do script.");
      return;
    }
    if (!tabConnection) {
      setSaveError("A conexão desta consulta não está mais salva.");
      return;
    }
    setSavingScript(true);
    try {
      const saved = await persistScript(active, name, favoriteOnSave);
      setFavoriteOnSave(false);
      setSaveOpen(false);
      onStatus(favoriteOnSave ? `Consulta ${saved.name} favoritada.` : `Script ${saved.name} salvo.`);
    } catch (error) {
      setSaveError(errorMessage(error));
    } finally {
      setSavingScript(false);
    }
  }

  async function toggleFavorite() {
    if (!active || active.sql.trim() === "" || active.running || savingScript) {
      return;
    }
    if (!active.scriptId) {
      setSaveName(active.scriptName || active.title || "Consulta");
      setSaveError(null);
      setFavoriteOnSave(true);
      setSaveOpen(true);
      return;
    }
    setSavingScript(true);
    try {
      if (active.favorite) {
        await api.setScriptFavorite(active.scriptId, false);
        patch(active.id, { favorite: false });
        onStatus("Consulta retirada dos favoritos.");
      } else {
        await persistScript(active, active.scriptName || active.title, true);
        onStatus("Consulta favoritada.");
      }
    } catch (error) {
      onStatus(errorMessage(error));
    } finally {
      setSavingScript(false);
    }
  }

  async function exportResult(kind: ResultFormat, data: ResultData | null = page) {
    if (!page || !data?.columns.length || exportPending.current) {
      return;
    }
    exportPending.current = true;
    const fileName = exportFileName(tabConnection?.name ?? "consulta", kind);
    const format = RESULT_FORMATS.find((item) => item.kind === kind)!;
    setExportOpen(false);
    try {
      const selected = await save({
        title: "Escolher onde salvar",
        defaultPath: fileName,
        filters: [{ name: format.label, extensions: [kind] }],
        canCreateDirectories: true,
      });
      if (!selected) {
        return;
      }
      let omitted = 0;
      const payload =
        kind === "xlsx"
          ? (() => {
              const workbook = resultToXlsx(data);
              omitted = workbook.omitted;
              return bytesToBase64(workbook.bytes);
            })()
          : bytesToBase64(new TextEncoder().encode(textExport[kind](data)));
      await api.writeExportFile(selected, payload);
      const count = (data.rows.length - omitted).toLocaleString("pt-BR");
      const limit = omitted > 0 ? " O arquivo atingiu o limite do Excel." : "";
      onStatus(`${selected} salvo com ${count} linhas.${limit}`);
    } catch (error) {
      onStatus(errorMessage(error));
    } finally {
      exportPending.current = false;
    }
  }

  function cancel(tab = active) {
    if (!tab) {
      return;
    }
    const run = runs.current.get(tab.connectionId);
    if (run?.tabId === tab.id && !run.cancellation) {
      run.cancellation = api.cancelSql({ connectionId: tab.connectionId, queryId: run.queryId });
      // O erro é exibido no finally da própria execução, inclusive se a aba não estiver ativa.
      void run.cancellation.catch(() => undefined);
    }
  }

  function addTab() {
    const owner =
      connections.find((item) => item.id === selectedId) ??
      connections.find((item) => item.id === active?.connectionId);
    if (!owner) {
      return;
    }
    const tab = blankTab(tabs.length + 1, owner);
    setTabs((current) => [...current, tab]);
    setActiveId(tab.id);
  }

  function chooseConnection(connectionId: string) {
    if (!active || active.running || connectionId === active.connectionId) {
      return;
    }
    const connection = connections.find((item) => item.id === connectionId);
    if (!connection) {
      return;
    }
    patch(active.id, {
      connectionId: connection.id,
      engine: connection.engine,
      database: contextDatabase(connection, catalogs[connection.id]),
      page: null,
      error: null,
    });
  }

  function chooseDatabase(database: string) {
    if (!active || active.running || active.engine !== "sqlserver" || database === active.database) {
      return;
    }
    patch(active.id, { database, page: null, error: null });
  }

  function closeTab(id: string) {
    const closing = tabs.find((tab) => tab.id === id);
    if (tabs.length <= 1 || closing?.running) {
      return;
    }
    setTabs((current) => {
      if (current.length === 1) {
        return current;
      }
      const next = current.filter((tab) => tab.id !== id);
      if (activeId === id) {
        setActiveId(next[0]?.id ?? "");
      }
      return next;
    });
  }

  const page = active?.page ?? null;
  const messageCount = page?.done ? page.rowCount ?? page.fetched : page?.fetched ?? 0;
  const canSave = Boolean(tabConnection && active && active.sql.trim() !== "" && !active.running && !savingScript);
  const canClose = Boolean(active && tabs.length > 1 && !active.running);
  const canExport = Boolean(page?.columns.length);
  const menuReady = Boolean(active && shortcutsActive && !confirmSql && !saveOpen && !exportOpen);

  function openSaveDialog() {
    if (!active || !canSave) return;
    setSaveName(active.scriptName || active.title || "Consulta");
    setSaveError(null);
    setFavoriteOnSave(false);
    setSaveOpen(true);
  }

  commandRef.current = (command) => {
    if (!active || !menuReady) return;
    switch (command) {
      case "save-script": openSaveDialog(); break;
      case "close-query": if (canClose) closeTab(active.id); break;
      case "export-result": if (canExport) setExportOpen(true); break;
      case "toggle-results": setResultsOpen((open) => !open); break;
      default: editorRef.current?.run(command);
    }
  };
  useLayoutEffect(() => {
    if (!onMenuState) return;
    onMenuState(menuReady ? { canSave, canClose, canExport, resultsOpen, run: (command) => commandRef.current(command) } : null);
    return () => onMenuState(null);
  }, [menuReady, canSave, canClose, canExport, resultsOpen, onMenuState]);

  return (
    <section className={`query-workspace${dragging ? " dragging" : ""}`} ref={workspaceRef}>
      <div className="query-tabs" role="tablist" aria-label="Consultas">
        {tabs.map((tab, index) => {
          const connection = connections.find((item) => item.id === tab.connectionId);
          const connected = activeIds.includes(tab.connectionId);
          const name = connection?.name ?? "Conexão removida";
          const context = !connection ? name : !connected ? "desconectado" : tab.database ? `${name} · ${tab.database}` : name;
          const selected = tab.id === active?.id;
          return (
            <div key={tab.id} className={`query-tab${selected ? " active" : ""}`}>
              <button
                type="button"
                role="tab"
                id={`query-tab-${tab.id}`}
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                title={[tab.title, name, tab.database, tab.running ? "Executando" : connected ? "Conectado" : "Desconectado"].filter(Boolean).join(" · ")}
                onClick={() => setActiveId(tab.id)}
                onKeyDown={(event) => {
                  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                  event.preventDefault();
                  const target = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1
                    : (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
                  const next = tabs[target].id;
                  setActiveId(next);
                  document.getElementById(`query-tab-${next}`)?.focus();
                }}
              >
                <Database className="query-tab-symbol" size={12} aria-hidden="true" />
                <span className="query-tab-caption">
                  {tab.running ? "Executando · " : ""}{tab.title}
                  <span className="tab-conn"> — {context}</span>
                </span>
                <span className="query-tab-dot" data-state={tab.running ? "running" : connected ? "connected" : "disconnected"} aria-hidden="true" />
              </button>
              {tabs.length > 1 ? (
                <button type="button" className="tab-close" disabled={tab.running} aria-label={`Fechar ${tab.title}`} onClick={() => closeTab(tab.id)}>
                  <X size={12} aria-hidden="true" />
                </button>
              ) : null}
            </div>
          );
        })}
        <button type="button" className="tab-add" aria-label="Nova aba" onClick={addTab}>
          <Plus size={14} aria-hidden="true" />
        </button>
      </div>

      {active ? (
        <div className="query-toolbar" role="group" aria-label="Comandos do editor">
          <div className="query-toolbar-group">
            <button type="button" className="query-tool execute" disabled={!tabConnected || active.running || pending !== null}
              title={tabConnected ? "Executar (F5 ou Ctrl+Enter)" : `Conecte ${tabName} para executar`} onClick={askRun}>
              <Play size={12} aria-hidden="true" />
              Executar
            </button>
            <button type="button" className="query-tool cancel" disabled={!active.running} title="Cancelar consulta" onClick={() => cancel()}>
              <Square size={11} aria-hidden="true" />
              Cancelar
            </button>
            <button
              type="button"
              className="query-tool"
              disabled={!tabConnection || pending !== null || runs.current.has(active.connectionId)}
              title={tabConnected ? `Desconectar ${tabName}${tabVersion ? ` · ${tabVersion}` : ""} (sessão compartilhada pelas abas)` : `Conectar ${tabName}`}
              onClick={() => {
                if (!tabConnection) return;
                if (tabConnected) onDisconnect(tabConnection);
                else onConnect(tabConnection);
              }}
            >
              {tabConnected ? <Unplug size={12} aria-hidden="true" /> : <Plug size={12} aria-hidden="true" />}
              {tabConnected ? "Desconectar" : "Conectar"}
            </button>
            <label className="query-context-field">
              <RefreshCw size={12} aria-hidden="true" />
              <span>Alterar</span>
              <select
                aria-label="Conexão da consulta"
                title={tabName}
                value={active.connectionId}
                disabled={active.running}
                onChange={(event) => chooseConnection(event.target.value)}
              >
                {connections.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
                {tabConnection ? null : <option value={active.connectionId}>Conexão removida</option>}
              </select>
            </label>
          </div>
          <label className="query-context-field context-database">
            <span>{databaseLabel}</span>
            <select
              aria-label={`${databaseLabel} da consulta`}
              title={active.database ?? undefined}
              value={active.database ?? ""}
              disabled={active.running || active.engine !== "sqlserver" || databaseGroups.users.length + databaseGroups.system.length === 0}
              onChange={(event) => chooseDatabase(event.target.value)}
            >
              {active.engine === "sqlserver" ? (
                <>
                  {databaseGroups.users.length > 0 ? (
                    <optgroup label="Bancos">
                      {databaseGroups.users.map((name) => (
                        <option key={name} value={name}>{name}</option>
                      ))}
                    </optgroup>
                  ) : null}
                  {databaseGroups.system.length > 0 ? (
                    <optgroup label="Bancos do sistema">
                      {databaseGroups.system.map((name) => (
                        <option key={name} value={name}>{name}</option>
                      ))}
                    </optgroup>
                  ) : null}
                  {databaseGroups.users.length + databaseGroups.system.length === 0 ? (
                    <option value={active.database ?? ""}>{active.database || (tabConnected ? "Carregando bancos…" : "Conecte para listar os bancos")}</option>
                  ) : null}
                </>
              ) : (
                <option value={active.database ?? ""}>{active.database || "—"}</option>
              )}
            </select>
          </label>
          <div className="query-toolbar-group query-tool-icons">
            <button
              type="button" className="query-tool"
              aria-label="Salvar script" title="Salvar script"
              disabled={!canSave}
              onClick={openSaveDialog}
            ><Save size={13} aria-hidden="true" /></button>
            <button
              type="button" className="query-tool"
              aria-label="Favoritar consulta" aria-pressed={active.favorite}
              title={active.favorite ? "Remover dos favoritos" : "Salvar esta consulta nos favoritos"}
              disabled={active.sql.trim() === "" || active.running || savingScript}
              onClick={() => void toggleFavorite()}
            ><Star size={13} fill={active.favorite ? "currentColor" : "none"} aria-hidden="true" /></button>
            <button
              type="button" className="query-tool"
              aria-label="Exportar resultado" title="Exportar resultado"
              disabled={!page?.columns.length} onClick={() => setExportOpen(true)}
            ><Download size={13} aria-hidden="true" /></button>
            <button
              type="button" className="query-tool"
              aria-label="Exibir resultado" aria-pressed={resultsOpen}
              title={resultsOpen ? "Ocultar resultados (Ctrl+R)" : "Mostrar resultados (Ctrl+R)"}
              onClick={() => setResultsOpen((open) => !open)}
            ><PanelBottom size={14} aria-hidden="true" /></button>
          </div>
        </div>
      ) : null}

      {active ? (
        <div className={resultsOpen ? "sql-editor-slot" : "sql-editor-slot fill"} style={resultsOpen ? { height: editorHeight } : undefined}>
          <SqlEditor
            key={active.id}
            ref={editorRef}
            value={active.sql}
            engine={active.engine}
            database={active.engine === "sqlserver" ? active.database : null}
            catalog={tabCatalog}
            catalogScope={tabCatalogScope}
            onChange={(sql) => patch(active.id, { sql })}
            onRun={askRun}
          />
        </div>
      ) : null}

      {resultsOpen ? (
        <div
          className={`query-split${dragging ? " dragging" : ""}`}
          role="separator"
          aria-orientation="horizontal"
          aria-label="Redimensionar consulta e resultado"
          aria-valuemin={EDITOR_MIN}
          aria-valuenow={Math.round(editorHeight)}
          tabIndex={0}
          onPointerDown={startResize}
          onDoubleClick={() => rememberEditorHeight(220)}
          onKeyDown={(event) => {
            if (event.key !== "ArrowUp" && event.key !== "ArrowDown") {
              return;
            }
            event.preventDefault();
            rememberEditorHeight(editorHeightRef.current + (event.key === "ArrowDown" ? 32 : -32));
          }}
        />
      ) : null}

      {!resultsOpen && active?.error ? <Banner tone="error">{active.error}</Banner> : null}

      {resultsOpen ? <div className="query-result">
        <div className="query-result-tabs" role="tablist" aria-label="Retorno da consulta">
          {RESULT_VIEWS.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              role="tab"
              id={`${resultId}-tab-${id}`}
              aria-controls={`${resultId}-panel-${id}`}
              aria-selected={resultView === id}
              tabIndex={resultView === id ? 0 : -1}
              onClick={() => setResultView(id)}
              onKeyDown={(event) => {
                if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                event.preventDefault();
                const next = event.key === "Home" ? "results" : event.key === "End" ? "messages" : id === "results" ? "messages" : "results";
                setResultView(next);
                document.getElementById(`${resultId}-tab-${next}`)?.focus();
              }}
            >{label}</button>
          ))}
        </div>
        <div className="query-result-content" role="tabpanel" id={`${resultId}-panel-results`} aria-labelledby={`${resultId}-tab-results`} hidden={resultView !== "results"}>
          {active?.error ? <Banner tone="error">{active.error}</Banner> : null}
          {page?.truncated ? <Banner tone="info">O resultado foi limitado. Refine a consulta para obter todas as linhas desejadas.</Banner> : null}
          {page && page.columns.length > 0 ? <ResultGrid page={page} onExport={exportResult} /> : null}
          {page && page.columns.length === 0 ? <p className="query-empty">{page.command} concluído em {page.durationMs} ms.</p> : null}
          {!page && !active?.error ? <p className="query-empty">O resultado da aba aparece aqui. Arraste a divisória para aumentar ou diminuir.</p> : null}
        </div>
        <div className="query-result-messages" role="tabpanel" id={`${resultId}-panel-messages`} aria-labelledby={`${resultId}-tab-messages`} tabIndex={0} hidden={resultView !== "messages"}>
          {active?.error ? <Banner tone="error">{active.error}</Banner> : page ? (
            <p>{page.command} · {page.durationMs} ms · {messageCount.toLocaleString("pt-BR")} {messageCount === 1 ? "linha" : "linhas"}{page.done ? "" : messageCount === 1 ? " carregada" : " carregadas"}</p>
          ) : <p>{active?.running ? "Executando consulta…" : "Nenhuma mensagem da consulta."}</p>}
          {page?.truncated ? <p>O resultado foi limitado.</p> : null}
        </div>
      </div> : null}

      {confirmSql ? (
        <Dialog title="Confirmar comando" onClose={() => setConfirmSql(null)}>
          <p>
            Esta instrução foi identificada como {confirmSql.keyword} e pode alterar dados ou estrutura.
            {" "}Destino: {connections.find((item) => item.id === confirmSql.connectionId)?.name ?? "Conexão removida"}
            {confirmSql.database ? ` · ${confirmSql.database}` : ""}.
          </p>
          <div className="form-actions">
            <Button
              variant="danger"
              onClick={() => {
                const pendingRun = confirmSql;
                setConfirmSql(null);
                void runSql(pendingRun.tabId, pendingRun.sql, pendingRun.connectionId, pendingRun.database);
              }}
            >
              Executar
            </Button>
            <Button variant="secondary" onClick={() => setConfirmSql(null)}>
              Cancelar
            </Button>
          </div>
        </Dialog>
      ) : null}
      {saveOpen ? (
        <Dialog
          title={favoriteOnSave ? "Favoritar consulta" : "Salvar script"}
          onClose={() => {
            setSaveOpen(false);
            setFavoriteOnSave(false);
          }}
        >
          <div className="dialog-form">
            {favoriteOnSave ? <p>A consulta ainda não está salva. Ela fica neste computador e entra nos favoritos.</p> : null}
            <Field label="Nome" error={saveError ?? undefined}>
              <input value={saveName} onChange={(event) => setSaveName(event.target.value)} />
            </Field>
            <div className="form-actions">
              <Button variant="primary" busy={savingScript} onClick={() => void saveScript()}>
                {favoriteOnSave ? "Favoritar" : "Salvar"}
              </Button>
              <Button
                variant="secondary"
                onClick={() => {
                  setSaveOpen(false);
                  setFavoriteOnSave(false);
                }}
              >
                Cancelar
              </Button>
            </div>
          </div>
        </Dialog>
      ) : null}
      {exportOpen && page ? (
        <Dialog title="Exportar resultado" onClose={() => setExportOpen(false)}>
          <p>
            {page.done
              ? `${page.rows.length.toLocaleString("pt-BR")} linhas. Depois do formato, escolha a pasta e o nome do arquivo.`
              : "A consulta ainda está carregando. O arquivo leva só as linhas que já chegaram. Depois do formato, escolha a pasta e o nome."}
          </p>
          <div className="form-actions">
            {RESULT_FORMATS.map(({ kind, label }) => (
              <Button key={kind} variant={kind === "xlsx" ? "primary" : "secondary"} onClick={() => void exportResult(kind)}>{label}</Button>
            ))}
          </div>
        </Dialog>
      ) : null}
      {resultsOpen && resultView === "results" && page && page.columns.length > 0 ? (
        <footer className="query-pager">
          <span>
            {page.command} · {page.durationMs} ms · {page.rows.length.toLocaleString("pt-BR")} {page.done ? "linhas" : "linhas carregadas"}
          </span>
        </footer>
      ) : null}
    </section>
  );
}
