import type { Catalog, Connection, QueryPage } from "@gideondb/contracts";
import { Download, PanelBottom, Play, Plus, Save, Square, Star, X } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { api, errorMessage } from "../../app/api";
import { Banner, Button, Dialog, Field } from "../../shared/ui";
import { save } from "@tauri-apps/plugin-dialog";
import { bytesToBase64, exportFileName, resultToCsv, resultToJson, resultToXlsx } from "./exportResult";
import { destructiveKeyword } from "./guard";
import { ResultGrid } from "./ResultGrid";
import { SqlEditor } from "./SqlEditor";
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
}

function contextDatabase(connection: Connection | undefined, catalog: Catalog | null | undefined): string | null {
  if (!connection) {
    return null;
  }
  if (connection.engine === "sqlserver") {
    return catalog?.currentDatabase || connection.databaseName || null;
  }
  if (connection.engine === "postgres") {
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
  onPendingConsumed,
  onStatus,
  onTabDatabase,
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
  onPendingConsumed: () => void;
  onStatus: (text: string) => void;
  onTabDatabase: (context: { connectionId: string; database: string } | null) => void;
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
  const [resultsOpen, setResultsOpen] = useState(true);
  const [editorHeight, setEditorHeight] = useState(storedEditorHeight);
  const [dragging, setDragging] = useState(false);
  const workspaceRef = useRef<HTMLElement>(null);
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
      if (!shortcut.active || shortcut.blocked) {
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
    const keyword = destructiveKeyword(active.sql);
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

  async function exportResult(kind: "xlsx" | "csv" | "json") {
    if (!page || page.columns.length === 0) {
      return;
    }
    const fileName = exportFileName(tabConnection?.name ?? "consulta", kind);
    const filters = {
      xlsx: { name: "Excel", extensions: ["xlsx"] },
      csv: { name: "CSV", extensions: ["csv"] },
      json: { name: "JSON", extensions: ["json"] },
    };
    setExportOpen(false);
    try {
      const selected = await save({
        title: "Escolher onde salvar",
        defaultPath: fileName,
        filters: [filters[kind]],
        canCreateDirectories: true,
      });
      if (!selected) {
        return;
      }
      let omitted = 0;
      const payload =
        kind === "xlsx"
          ? (() => {
              const workbook = resultToXlsx(page);
              omitted = workbook.omitted;
              return bytesToBase64(workbook.bytes);
            })()
          : bytesToBase64(new TextEncoder().encode(kind === "csv" ? resultToCsv(page) : resultToJson(page)));
      await api.writeExportFile(selected, payload);
      const loaded = page.done ? "resultado completo" : "linhas já carregadas";
      const limit = omitted > 0 ? ` O Excel ficou com as primeiras ${page.rows.length - omitted} linhas.` : "";
      onStatus(`${selected} salvo com o ${loaded}.${limit}`);
    } catch (error) {
      onStatus(errorMessage(error));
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

  return (
    <section className={`query-workspace${dragging ? " dragging" : ""}`} ref={workspaceRef}>
      <div className="query-tabs" role="tablist" aria-label="Consultas">
        {tabs.map((tab) => {
          const name = connections.find((item) => item.id === tab.connectionId)?.name ?? "Conexão removida";
          const context = tab.database ? `${name} · ${tab.database}` : name;
          return (
          <div key={tab.id} className={`query-tab${tab.id === active?.id ? " active" : ""}`}>
            <button
              type="button"
              role="tab"
              aria-selected={tab.id === active?.id}
              title={context}
              onClick={() => setActiveId(tab.id)}
            >
              {tab.running ? "Executando · " : ""}
              {tab.title}
              <span className="tab-conn">{context}</span>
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
        <div className="query-context">
          <label className="query-context-field">
            <span>Conexão</span>
            <select
              aria-label="Conexão da consulta"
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
          <label className="query-context-field">
            <span>{databaseLabel}</span>
            <select
              aria-label={`${databaseLabel} da consulta`}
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
        </div>
      ) : null}

      {active ? (
        <div className={resultsOpen ? "sql-editor-slot" : "sql-editor-slot fill"} style={resultsOpen ? { height: editorHeight } : undefined}>
          <SqlEditor
            key={active.id}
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

      <div className="query-toolbar">
        {active?.running ? (
          <Button variant="danger" onClick={() => void cancel()}>
            <Square size={14} aria-hidden="true" />
            Cancelar
          </Button>
        ) : (
          <Button variant="primary" disabled={!tabConnected || pending !== null} title={tabConnected ? "F5 ou Ctrl+Enter" : `Conecte ${tabName} para executar`} onClick={askRun}>
            <Play size={14} aria-hidden="true" />
            Executar
          </Button>
        )}
        <Button
          variant="secondary"
          disabled={!active || active.sql.trim() === "" || active.running || savingScript}
          onClick={() => {
            setSaveName(active?.scriptName || active?.title || "Consulta");
            setSaveError(null);
            setFavoriteOnSave(false);
            setSaveOpen(true);
          }}
        >
          <Save size={14} aria-hidden="true" />
          Salvar script
        </Button>
        <Button
          variant="secondary"
          disabled={!active || active.sql.trim() === "" || active.running || savingScript}
          title={active?.favorite ? "Remover dos favoritos" : "Salvar esta consulta nos favoritos"}
          onClick={() => void toggleFavorite()}
        >
          <Star size={14} fill={active?.favorite ? "currentColor" : "none"} aria-hidden="true" />
          {active?.favorite ? "Favorita" : "Favoritar"}
        </Button>
        <Button variant="secondary" disabled={!page || page.columns.length === 0} onClick={() => setExportOpen(true)}>
          <Download size={14} aria-hidden="true" />
          Exportar
        </Button>
        <span className="query-target">
          <span>{tabConnection ? (tabConnected ? (tabVersion ? `conectado · ${tabVersion}` : "conectado") : "desconectado") : "removida"}</span>
        </span>
        <button
          type="button"
          className="query-results-toggle"
          aria-pressed={resultsOpen}
          title={resultsOpen ? "Ocultar resultados (Ctrl+R)" : "Mostrar resultados (Ctrl+R)"}
          onClick={() => setResultsOpen((open) => !open)}
        >
          <PanelBottom size={14} aria-hidden="true" />
          {resultsOpen ? "Ocultar resultado" : "Mostrar resultado"}
        </button>
        <span className="query-hint">{tabConnected ? "F5 executa · Ctrl+R oculta o resultado" : `Conecte ${tabName} para executar.`}</span>
        {page ? (
          <span className="query-meta">
            {page.command} · {page.durationMs} ms
            {page.done ? ` · ${page.rowCount ?? page.fetched} linhas` : ` · ${page.fetched} carregadas`}
          </span>
        ) : null}
      </div>

      {active?.error ? <Banner tone="error">{active.error}</Banner> : null}

      {resultsOpen ? <div className="query-result">
        {page && page.columns.length > 0 ? <ResultGrid page={page} /> : null}
        {page && page.columns.length === 0 ? (
          <p className="query-empty">{page.command} concluído em {page.durationMs} ms.</p>
        ) : null}
        {!page && !active?.error ? <p className="query-empty">O resultado da aba aparece aqui. Arraste a divisória para aumentar ou diminuir.</p> : null}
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
            <Button variant="primary" onClick={() => void exportResult("xlsx")}>
              Excel
            </Button>
            <Button variant="secondary" onClick={() => void exportResult("csv")}>
              CSV
            </Button>
            <Button variant="secondary" onClick={() => void exportResult("json")}>
              JSON
            </Button>
          </div>
        </Dialog>
      ) : null}
      {resultsOpen && page && page.columns.length > 0 ? (
        <footer className="query-pager">
          <span>
            {page.rows.length.toLocaleString("pt-BR")} {page.done ? "linhas" : "linhas carregadas"}
          </span>
        </footer>
      ) : null}
    </section>
  );
}
