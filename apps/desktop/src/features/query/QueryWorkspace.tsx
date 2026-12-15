import type { Catalog, Connection, QueryPage, ScriptGroup } from "@gideondb/contracts";
import { Database, Download, PanelBottom, Play, Plug, Plus, RefreshCw, Save, Square, Star, Unplug, X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { api, errorMessage } from "../../app/api";
import type { QueryMenuCommand, QueryMenuState } from "../../app/menuCommands";
import { formatCombo } from "../../app/keybindings";
import { readTabSession, writeTabSession, type StoredTab } from "./tabSession";
import { WelcomeHome } from "./WelcomeHome";
import { formatClock, formatDuration } from "../../shared/duration";
import { Banner, Button, Dialog, Field } from "../../shared/ui";
import { open, save } from "@tauri-apps/plugin-dialog";
import { bytesToBase64, exportFileName, RESULT_FORMATS, resultToCsv, resultToJson, resultToMarkdown, resultToXlsx, resultToXml, type ResultData, type ResultFormat } from "./exportResult";
import { destructiveKeyword } from "./guard";
import { splitStatements } from "./statements";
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
  pages: QueryPage[];
  maximizedQueryId: string | null;
  error: string | null;
  running: boolean;
  scriptId: string | null;
  scriptName: string | null;
  favorite: boolean;
  filePath: string | null;
  groupId: string | null;
  plain: boolean;
}

interface PendingSql {
  connectionId: string;
  sql: string;
  token: number;
  scriptId?: string | null;
  scriptName?: string | null;
  favorite?: boolean;
  database?: string | null;
  filePath?: string | null;
  groupId?: string | null;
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

function visiblePage(pages: QueryPage[]): QueryPage | null {
  for (let index = pages.length - 1; index >= 0; index -= 1) {
    if (pages[index].columns.length > 0) return pages[index];
  }
  return pages[pages.length - 1] ?? null;
}

function describeRun(pages: QueryPage[], loading: boolean): string {
  const visible = visiblePage(pages);
  if (!visible) return "Executando…";
  const count = visible.rows.length.toLocaleString("pt-BR");
  const noun = visible.rows.length === 1 ? "linha" : "linhas";
  const sets = pages.filter((item) => item.columns.length > 0).length;
  const prefix = sets > 1 ? `${sets} resultados · ` : "";
  if (loading || !visible.done) return `${prefix}${count} ${noun === "linha" ? "linha carregada" : "linhas carregadas"}…`;
  return `${prefix}${visible.command} · ${count} ${noun} · ${formatDuration(visible.durationMs)}`;
}

function stackedSetHeight(rows: number): number {
  const visibleRows = Math.min(Math.max(rows, 1), 12);
  return 24 + visibleRows * 23 + 16;
}

function formatMessage(page: QueryPage): string {
  const count = page.done ? page.rowCount ?? page.fetched : page.fetched;
  const noun = count === 1 ? "linha" : "linhas";
  const progress = page.done ? "" : count === 1 ? " carregada" : " carregadas";
  return `${page.command} · ${formatDuration(page.durationMs)} · ${count.toLocaleString("pt-BR")} ${noun}${progress}`;
}
const EDITOR_MIN = 120;
const EDITOR_KEY = "gideondb-editor-height";
const RESULT_VIEWS = [{ id: "results", label: "Resultados" }, { id: "messages", label: "Mensagens" }] as const;
const textExport = { csv: resultToCsv, json: resultToJson, md: resultToMarkdown, xml: resultToXml };

function storedEditorHeight(): number {
  const raw = Number(localStorage.getItem(EDITOR_KEY));
  return Number.isFinite(raw) && raw >= EDITOR_MIN ? raw : 220;
}

function storedFromTab(tab: QueryTab): StoredTab {
  return {
    id: tab.id,
    title: tab.title,
    sql: tab.sql,
    connectionId: tab.connectionId,
    engine: tab.engine,
    database: tab.database,
    scriptId: tab.scriptId,
    scriptName: tab.scriptName,
    favorite: tab.favorite,
    filePath: tab.filePath,
    groupId: tab.groupId,
    plain: tab.plain,
  };
}

function tabFromStored(stored: StoredTab, connections: Connection[]): QueryTab {
  const connection = connections.find((item) => item.id === stored.connectionId);
  return {
    id: stored.id,
    title: stored.title,
    sql: stored.sql,
    connectionId: stored.connectionId,
    engine: connection?.engine ?? stored.engine,
    database: stored.database,
    page: null,
    pages: [],
    maximizedQueryId: null,
    error: null,
    running: false,
    scriptId: stored.scriptId,
    scriptName: stored.scriptName,
    favorite: stored.favorite,
    filePath: stored.filePath,
    groupId: stored.groupId,
    plain: stored.plain,
  };
}

function initialTabs(connections: Connection[], initialConnectionId: string, persistTabs: boolean): { tabs: QueryTab[]; activeId: string } {
  if (persistTabs) {
    const session = readTabSession();
    if (session) {
      const tabs = session.tabs.map((stored) => tabFromStored(stored, connections));
      const activeId = tabs.some((tab) => tab.id === session.activeId) ? session.activeId : tabs[0]?.id ?? "";
      return { tabs, activeId };
    }
  }
  const owner = connections.find((item) => item.id === initialConnectionId);
  const tab = owner ? blankTab(1, owner) : null;
  return { tabs: tab ? [tab] : [], activeId: tab?.id ?? "" };
}

function blankTab(
  index: number,
  connection: Connection,
  source?: PendingSql,
  catalog?: Catalog,
  id: string = crypto.randomUUID(),
  plain = false,
): QueryTab {
  const savedDatabase = connection.engine === "sqlserver" ? source?.database : null;
  return {
    id,
    title: source?.scriptName || (plain ? `Texto ${index}` : `Consulta ${index}`),
    sql: source?.sql ?? "",
    connectionId: connection.id,
    engine: connection.engine,
    database: savedDatabase || contextDatabase(connection, null) || contextDatabase(connection, catalog),
    page: null,
    pages: [],
    maximizedQueryId: null,
    error: null,
    running: false,
    scriptId: source?.scriptId ?? null,
    scriptName: source?.scriptName ?? null,
    favorite: source?.favorite === true,
    filePath: source?.filePath ?? null,
    groupId: source?.groupId ?? null,
    plain,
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
  onActiveSessions,
  onPendingConsumed,
  onStatus,
  onTabDatabase,
  onMenuState,
  onOpenSqlFile,
  onCommandPalette,
  welcomeActions,
  resultsShortcut = "Ctrl+R",
  nextQueryShortcut = "Ctrl+Tab",
  previousQueryShortcut = "Ctrl+Shift+Tab",
  closeQueryShortcut = "Ctrl+W",
  shortcutsActive,
  persistTabs = true,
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
  onActiveSessions?: (ids: string[]) => void;
  onPendingConsumed: () => void;
  onStatus: (text: string) => void;
  onTabDatabase: (context: { connectionId: string; database: string } | null) => void;
  onMenuState?: (menu: QueryMenuState | null) => void;
  onOpenSqlFile?: () => void;
  onCommandPalette?: () => void;
  welcomeActions?: { id: string; label: string; shortcut: string; run: () => void }[];
  resultsShortcut?: string;
  nextQueryShortcut?: string;
  previousQueryShortcut?: string;
  closeQueryShortcut?: string;
  shortcutsActive: boolean;
  persistTabs?: boolean;
}) {
  const [opened] = useState(() => initialTabs(connections, initialConnectionId, persistTabs));
  const [tabs, setTabs] = useState<QueryTab[]>(opened.tabs);
  const [activeId, setActiveId] = useState(opened.activeId);
  const runs = useRef(new Map<string, { queryId: string; tabId: string; cancellation?: Promise<void> }>());
  const tabsRef = useRef(tabs);
  const activeIdRef = useRef(activeId);
  tabsRef.current = tabs;
  activeIdRef.current = activeId;
  const openedPendingSql = useRef<PendingSql | null>(null);
  const [confirmSql, setConfirmSql] = useState<{ tabId: string; sql: string; connectionId: string; database: string | null; keyword: string } | null>(null);
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveFolder, setSaveFolder] = useState("");
  const [saveGroupId, setSaveGroupId] = useState("");
  const [newGroupName, setNewGroupName] = useState("");
  const [scriptGroups, setScriptGroups] = useState<ScriptGroup[]>([]);
  const [saveName, setSaveName] = useState("");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [favoriteOnSave, setFavoriteOnSave] = useState(false);
  const [savingScript, setSavingScript] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const exportPending = useRef(false);
  const [resultsOpen, setResultsOpen] = useState(true);
  const runStartedAt = useRef(new Map<string, number>());
  const [elapsedMs, setElapsedMs] = useState<Record<string, number>>({});
  const [clock, setClock] = useState(0);
  const [resultView, setResultView] = useState<"results" | "messages">("results");
  const resultId = useId();
  const [editorHeight, setEditorHeight] = useState(storedEditorHeight);
  const [dragging, setDragging] = useState(false);
  const workspaceRef = useRef<HTMLElement>(null);
  const editorRef = useRef<SqlEditorHandle>(null);
  const workspaceMenuRef = useRef<HTMLDivElement>(null);
  const [workspaceMenu, setWorkspaceMenu] = useState<{ kind: "editor" | "blank"; x: number; y: number } | null>(null);
  const commandRef = useRef<(command: QueryMenuCommand) => void>(() => undefined);
  const extraRef = useRef<(id: string) => void>(() => undefined);
  const editorHeightRef = useRef(editorHeight);
  editorHeightRef.current = editorHeight;
  const shortcutRef = useRef({ active: false, blocked: false, run: () => undefined as void });
  const showTabRef = useRef<(offset: number) => void>(() => undefined);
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
    if (!persistTabs) return;
    const timer = window.setTimeout(() => writeTabSession(tabs.map(storedFromTab), activeId), 200);
    return () => window.clearTimeout(timer);
  }, [persistTabs, tabs, activeId]);

  useEffect(() => {
    if (!persistTabs) return;
    const flush = () => writeTabSession(tabsRef.current.map(storedFromTab), activeIdRef.current);
    window.addEventListener("beforeunload", flush);
    return () => {
      window.removeEventListener("beforeunload", flush);
      flush();
    };
  }, [persistTabs]);

  const runningNow = tabs.some((tab) => tab.running);
  useEffect(() => {
    if (!runningNow) return;
    const timer = window.setInterval(() => setClock((value) => value + 1), 100);
    return () => window.clearInterval(timer);
  }, [runningNow]);

  useEffect(() => {
    if (!onActiveSessions || !activeId) return;
    let cancelled = false;
    void api.activeSessions().then((sessions) => {
      if (!cancelled) onActiveSessions(sessions);
    }).catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [activeId, onActiveSessions]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const toggle = !resultsShortcut.includes(" ") && formatCombo(event) === resultsShortcut;
      if (event.key !== "F5" && !toggle) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const shortcut = shortcutRef.current;
      if (!shortcut.active || shortcut.blocked ||
          document.querySelector(".top-menu-popup, .top-palette, [aria-modal=true]")) {
        return;
      }
      if (event.key === "F5") shortcut.run();
      else setResultsOpen((open) => !open);
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [resultsShortcut]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const combo = formatCombo(event);
      const forward = Boolean(nextQueryShortcut) && combo === nextQueryShortcut;
      const backward = Boolean(previousQueryShortcut) && combo === previousQueryShortcut;
      const close = Boolean(closeQueryShortcut) && combo === closeQueryShortcut;
      if (!forward && !backward && !close) return;
      const shortcut = shortcutRef.current;
      if (!shortcut.active || shortcut.blocked ||
          document.querySelector(".top-menu-popup, .top-palette, [aria-modal=true]")) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (close) commandRef.current("close-query");
      else showTabRef.current(forward ? 1 : -1);
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [nextQueryShortcut, previousQueryShortcut, closeQueryShortcut]);

  useEffect(() => {
    if (!pendingSql || openedPendingSql.current === pendingSql) {
      return;
    }
    const currentTab = tabs.find((tab) => tab.id === activeId) ?? tabs[0];
    const freshQuery = pendingSql.sql.trim() === "" && !pendingSql.scriptId && !pendingSql.scriptName && !pendingSql.filePath;
    const carried = freshQuery && currentTab ? currentTab : null;
    const owner = connections.find((item) => item.id === (carried?.connectionId ?? pendingSql.connectionId));
    if (!owner) {
      return;
    }
    openedPendingSql.current = pendingSql;
    const nextId = crypto.randomUUID();
    const source = carried ? { ...pendingSql, database: carried.database } : pendingSql;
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
        source,
        catalogs[owner.id],
        nextId,
      );
      return onlyBlank ? [tab] : [...current, tab];
    });
    setActiveId(nextId);
    onPendingConsumed();
  }, [pendingSql, connections, catalogs, onPendingConsumed, tabs, activeId]);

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

  function syncSessions(message?: string) {
    if (!onActiveSessions) return;
    if (message && !/conexão caiu|abra a sessão|host de drivers encerrou/i.test(message)) return;
    void api.activeSessions().then(onActiveSessions).catch(() => undefined);
  }

  function patch(id: string, update: Partial<QueryTab>) {
    setTabs((current) => current.map((tab) => (tab.id === id ? { ...tab, ...update } : tab)));
  }

  function askRun() {
    if (!active || active.running || pending !== null) {
      return;
    }
    const sql = editorRef.current ? editorRef.current.textToRun() : active.sql;
    const statements = splitStatements(sql, active.engine);
    if (statements.length === 0) {
      patch(active.id, { error: "Escreva uma instrução SQL.", page: null, pages: [], maximizedQueryId: null });
      onStatus("Escreva uma instrução SQL.");
      return;
    }
    const keywords = [...new Set(statements.flatMap((statement) => {
      const keyword = destructiveKeyword(statement, active.engine);
      return keyword ? [keyword] : [];
    }))];
    if (keywords.length > 0) {
      setConfirmSql({
        tabId: active.id,
        sql,
        connectionId: active.connectionId,
        database: active.engine === "sqlserver" ? active.database : null,
        keyword: keywords.join(", "),
      });
      return;
    }
    void runSql(active.id, sql, active.connectionId, active.engine === "sqlserver" ? active.database : null);
  }

  shortcutRef.current = {
    active: shortcutsActive,
    blocked: confirmSql !== null || saveOpen || exportOpen || workspaceMenu !== null,
    run: askRun,
  };
  showTabRef.current = (offset) => {
    if (tabs.length < 2) return;
    const index = tabs.findIndex((tab) => tab.id === activeId);
    const from = index >= 0 ? index : 0;
    const next = tabs[(from + offset + tabs.length) % tabs.length];
    if (next && next.id !== activeId) setActiveId(next.id);
  };

  useEffect(() => {
    if (!workspaceMenu) return;
    function close(event: PointerEvent) {
      if (workspaceMenuRef.current?.contains(event.target as Node)) return;
      setWorkspaceMenu(null);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setWorkspaceMenu(null);
    }
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [workspaceMenu]);

  function openWorkspaceMenu(kind: "editor" | "blank", event: ReactMouseEvent) {
    const target = event.target as HTMLElement;
    if (target.closest(".result-grid, .result-column-filter, input, textarea, select")) return;
    event.preventDefault();
    if (target.closest("button, a")) return;
    const width = 280;
    const height = kind === "editor" ? 220 : 140;
    setWorkspaceMenu({
      kind,
      x: Math.max(4, Math.min(event.clientX, window.innerWidth - width - 4)),
      y: Math.max(4, Math.min(event.clientY, window.innerHeight - height - 4)),
    });
  }

  function runEditorAction(action: "cut" | "copy" | "paste" | "occurrences" | "palette") {
    setWorkspaceMenu(null);
    if (action === "palette") {
      onCommandPalette?.();
      return;
    }
    if (action === "occurrences") {
      editorRef.current?.trigger("editor.action.changeAll");
      return;
    }
    editorRef.current?.run(action);
  }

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
    if (pending !== null) {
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
    const engine = tabs.find((tab) => tab.id === tabId)?.engine;
    const statements = splitStatements(sql, engine);
    if (statements.length === 0) {
      patch(tabId, { error: "Escreva uma instrução SQL.", page: null, pages: [], maximizedQueryId: null });
      onStatus("Escreva uma instrução SQL.");
      return;
    }
    const run: { queryId: string; tabId: string; cancellation?: Promise<void> } = { queryId: "", tabId };
    runs.current.set(connectionId, run);
    patch(tabId, { running: true, error: null, page: null, pages: [], maximizedQueryId: null });
    runStartedAt.current.set(tabId, performance.now());
    onStatus("Executando…");
    const collected: QueryPage[] = [];
    let step = 0;
    try {
      for (const statement of statements) {
        if (run.cancellation) break;
        step += 1;
        const queryId = crypto.randomUUID();
        run.queryId = queryId;
        let page = await api.executeSql({
          connectionId,
          queryId,
          sql: statement,
          pageSize: PAGE_SIZE,
          database,
        });
        page = { ...page, offset: 0 };
        while (!run.cancellation) {
          const list = [...collected, page];
          patch(tabId, { pages: list, page: visiblePage(list), error: null });
          onStatus(describeRun(list, !page.done));
          if (page.done) break;
          const next = await api.fetchPage({ connectionId, queryId, offset: page.fetched });
          page = {
            ...next,
            columns: page.columns.length > 0 ? page.columns : next.columns,
            rows: page.rows.concat(next.rows),
            offset: 0,
          };
        }
        if (run.cancellation) break;
        collected.push(page);
      }
      if (!run.cancellation && onActiveSessions) {
        void api.activeSessions().then(onActiveSessions).catch(() => undefined);
      }
    } catch (error) {
      if (!run.cancellation) {
        const detail = errorMessage(error);
        const message = statements.length > 1 ? `Instrução ${step}: ${detail}` : detail;
        patch(tabId, { error: message });
        onStatus(message);
        syncSessions(message);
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
        syncSessions(message);
      } finally {
        const started = runStartedAt.current.get(tabId);
        if (started != null) {
          const spent = performance.now() - started;
          runStartedAt.current.delete(tabId);
          setElapsedMs((current) => ({ ...current, [tabId]: spent }));
        }
        runs.current.delete(connectionId);
        patch(tabId, { running: false });
      }
    }
  }

  async function persistScript(tab: QueryTab, name: string, markFavorite: boolean, filePath = tab.filePath, groupId = tab.groupId) {
    const saved = await api.saveScript({
      id: tab.scriptId,
      name,
      engine: tab.engine,
      connectionId: tab.connectionId,
      database: tab.engine === "sqlserver" ? tab.database : null,
      sql: tab.sql,
      filePath,
      groupId,
      favoriteOnSave: markFavorite,
    });
    patch(tab.id, {
      scriptId: saved.id,
      scriptName: saved.name,
      title: saved.name,
      favorite: saved.favorite,
      filePath: saved.filePath,
      groupId: saved.groupId,
    });
    return saved;
  }

  function folderOf(path: string | null): string {
    if (!path) return "";
    const index = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
    if (index <= 0) return "";
    const folder = path.slice(0, index);
    return /^[A-Za-z]:$/.test(folder) ? path.slice(0, index + 1) : folder;
  }

  function beginSave(favorite: boolean) {
    if (!active) return;
    setSaveName(active.scriptName || active.title || "Consulta");
    setSaveFolder(folderOf(active.filePath));
    setSaveGroupId(active.groupId ?? "");
    setNewGroupName("");
    setSaveError(null);
    setFavoriteOnSave(favorite);
    setSaveOpen(true);
    void api.listScriptGroups().then(setScriptGroups).catch((error: unknown) => setSaveError(errorMessage(error)));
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
      let groupId = saveGroupId || null;
      const createdName = newGroupName.trim();
      if (createdName) {
        const group = await api.createScriptGroup(createdName);
        groupId = group.id;
      }
      let filePath = active.filePath;
      if (saveFolder.trim()) {
        filePath = await api.writeSqlFile(saveFolder.trim(), name, active.sql);
      }
      const saved = await persistScript(active, name, favoriteOnSave || groupId !== null, filePath, groupId);
      setFavoriteOnSave(false);
      setSaveOpen(false);
      onStatus(filePath ? `Consulta ${saved.name} salva em ${filePath}.` : favoriteOnSave || saved.favorite ? `Consulta ${saved.name} favoritada.` : `Script ${saved.name} salvo.`);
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
    if (!active.scriptId && active.filePath) {
      setSavingScript(true);
      try {
        const saved = await persistScript(active, active.scriptName || active.title || "Consulta", true);
        onStatus(`Consulta ${saved.name} favoritada.`);
      } catch (error) {
        onStatus(errorMessage(error));
      } finally {
        setSavingScript(false);
      }
      return;
    }
    if (!active.scriptId) {
      beginSave(true);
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

  function addTab(plain = false) {
    const carried = active ? connections.find((item) => item.id === active.connectionId) : undefined;
    const owner = carried ?? connections.find((item) => item.id === selectedId) ?? connections[0];
    if (!owner) {
      onStatus("Cadastre uma conexão para abrir uma consulta.");
      return;
    }
    const source = carried ? { connectionId: owner.id, sql: "", token: 0, database: active?.database } : undefined;
    const tab = blankTab(tabs.length + 1, owner, source, catalogs[owner.id], crypto.randomUUID(), plain);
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
      pages: [],
      maximizedQueryId: null,
      error: null,
    });
  }

  function chooseDatabase(database: string) {
    if (!active || active.running || active.engine !== "sqlserver" || database === active.database) {
      return;
    }
    patch(active.id, { database, page: null, pages: [], maximizedQueryId: null, error: null });
  }

  function closeTab(id: string) {
    const closing = tabs.find((tab) => tab.id === id);
    if (closing?.running) {
      return;
    }
    runStartedAt.current.delete(id);
    setElapsedMs((current) => {
      if (!(id in current)) return current;
      const next = { ...current };
      delete next[id];
      return next;
    });
    setTabs((current) => {
      const next = current.filter((tab) => tab.id !== id);
      if (activeId === id) {
        setActiveId(next[0]?.id ?? "");
      }
      return next;
    });
  }

  const page = active?.page ?? null;
  const startedAt = active ? runStartedAt.current.get(active.id) : undefined;
  const liveMs = active?.running && startedAt != null ? Math.max(0, performance.now() - startedAt) : null;
  const shownMs = liveMs ?? (active ? elapsedMs[active.id] : undefined);
  void clock;
  const clockLabel = shownMs == null ? null : active?.running ? `Executando · ${formatClock(shownMs)}` : formatClock(shownMs);
  const columnPages = (active?.pages ?? []).filter((item) => item.columns.length > 0);
  const maximizedId = columnPages.some((item) => item.queryId === active?.maximizedQueryId) ? active?.maximizedQueryId ?? null : null;
  const canSave = Boolean(tabConnection && active && active.sql.trim() !== "" && !active.running && !savingScript);
  const canClose = Boolean(active && !active.running);
  const canExport = Boolean(page?.columns.length);
  const menuReady = Boolean(active && shortcutsActive && !confirmSql && !saveOpen && !exportOpen);

  function openSaveDialog() {
    if (!active || !canSave) return;
    beginSave(false);
  }

  async function chooseSaveFolder() {
    try {
      const selected = await open({ title: "Escolher pasta", directory: true, multiple: false });
      if (typeof selected === "string" && selected.trim()) {
        setSaveFolder(selected);
      }
    } catch (error) {
      setSaveError(errorMessage(error));
    }
  }

  commandRef.current = (command) => {
    if (!active || !menuReady) return;
    switch (command) {
      case "save-script": openSaveDialog(); break;
      case "close-query": if (canClose) closeTab(active.id); break;
      case "next-query": showTabRef.current(1); break;
      case "previous-query": showTabRef.current(-1); break;
      case "export-result": if (canExport) setExportOpen(true); break;
      case "toggle-results": setResultsOpen((open) => !open); break;
      default: editorRef.current?.run(command);
    }
  };
  extraRef.current = (id) => {
    if (!active || !menuReady) return;
    if (id === "execute" || id === "execute-ctrl") {
      askRun();
      return;
    }
    const editorAction: Record<string, string> = {
      suggest: "editor.action.triggerSuggest",
      comment: "editor.action.commentLine",
      uncomment: "editor.action.removeCommentLine",
      "cursor-above": "editor.action.insertCursorAbove",
      "cursor-below": "editor.action.insertCursorBelow",
      "change-all": "editor.action.changeAll",
      "word-left": "cursorWordLeft",
      "word-right": "cursorWordRight",
    };
    const action = editorAction[id];
    if (action) {
      editorRef.current?.trigger(action);
      return;
    }
    if (id.startsWith("grid-export-")) {
      const kind = id.slice("grid-export-".length);
      if (RESULT_FORMATS.some((item) => item.kind === kind)) void exportResult(kind as ResultFormat);
      return;
    }
    document.querySelector<HTMLElement>(".result-grid")?.focus();
  };
  useLayoutEffect(() => {
    if (!onMenuState) return;
    onMenuState(menuReady ? {
      canSave, canClose, canExport, resultsOpen,
      run: (command) => commandRef.current(command),
      runExtra: (id) => extraRef.current(id),
    } : null);
    return () => onMenuState(null);
  }, [menuReady, canSave, canClose, canExport, resultsOpen, onMenuState]);

  return (
    <section
      className={`query-workspace${dragging ? " dragging" : ""}`}
      ref={workspaceRef}
      onContextMenu={(event) => openWorkspaceMenu(active ? "editor" : "blank", event)}
    >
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
                  if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.repeat) {
                    const key = event.key.toLowerCase();
                    if (key === "z" || key === "y") {
                      event.preventDefault();
                      event.stopPropagation();
                      editorRef.current?.run(key === "y" || event.shiftKey ? "redo" : "undo");
                      return;
                    }
                  }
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
              <button type="button" className="tab-close" disabled={tab.running} aria-label={`Fechar ${tab.title}`} onClick={() => closeTab(tab.id)}>
                <X size={12} aria-hidden="true" />
              </button>
            </div>
          );
        })}
        <button type="button" className="tab-add" aria-label="Nova aba" onClick={() => addTab()}>
          <Plus size={14} aria-hidden="true" />
        </button>
      </div>

      {active ? (
        <div className="query-toolbar" role="group" aria-label="Comandos do editor">
          <div className="query-toolbar-group">
            <button type="button" className="query-tool execute" disabled={active.running || pending !== null}
              title="Executar (F5 ou Ctrl+Enter)" onClick={askRun}>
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
          {!resultsOpen && clockLabel ? (
            <span className="query-elapsed" role="timer" aria-label="Tempo da consulta">{clockLabel}</span>
          ) : null}
        </div>
      ) : null}

      {active ? (
        <div className={resultsOpen ? "sql-editor-slot" : "sql-editor-slot fill"} style={resultsOpen ? { height: editorHeight } : undefined}>
          <SqlEditor
            ref={editorRef}
            modelId={active.id}
            retainedModelIds={tabs.map((tab) => tab.id).join("\n")}
            value={active.sql}
            language={active.plain ? "plaintext" : "sql"}
            engine={active.engine}
            database={active.engine === "sqlserver" ? active.database : null}
            catalog={tabCatalog}
            catalogScope={tabCatalogScope}
            onChange={(sql) => patch(active.id, { sql })}
            onRun={askRun}
          />
        </div>
      ) : (
        <WelcomeHome actions={welcomeActions ?? []} />
      )}

      {active && resultsOpen ? (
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

      {active && resultsOpen ? <div className="query-result">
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
          {(active?.pages ?? []).some((item) => item.truncated) ? <Banner tone="info">O resultado foi limitado. Refine a consulta para obter todas as linhas desejadas.</Banner> : null}
          {columnPages.length > 1 ? (
            <div className={maximizedId ? "result-sets maximized" : "result-sets"}>
              {(maximizedId ? columnPages.filter((item) => item.queryId === maximizedId) : active?.pages ?? []).map((item) => item.columns.length > 0 ? (
                <div
                  key={item.queryId}
                  className={maximizedId ? "result-set fill" : "result-set"}
                  style={maximizedId ? undefined : { height: stackedSetHeight(item.rows.length) }}
                >
                  <ResultGrid
                    page={item}
                    onExport={exportResult}
                    maximized={item.queryId === maximizedId}
                    onToggleMaximize={() => active && patch(active.id, {
                      maximizedQueryId: item.queryId === maximizedId ? null : item.queryId,
                    })}
                  />
                </div>
              ) : (
                <p key={item.queryId} className="query-empty result-set-note">{item.command} concluído em {formatDuration(item.durationMs)}.</p>
              ))}
            </div>
          ) : page && page.columns.length > 0 ? <ResultGrid page={page} onExport={exportResult} /> : null}
          {columnPages.length <= 1 && page && page.columns.length === 0 ? <p className="query-empty">{page.command} concluído em {formatDuration(page.durationMs)}.</p> : null}
          {!page && !active?.error ? <p className="query-empty">O resultado da aba aparece aqui. Arraste a divisória para aumentar ou diminuir.</p> : null}
        </div>
        <div className="query-result-messages" role="tabpanel" id={`${resultId}-panel-messages`} aria-labelledby={`${resultId}-tab-messages`} tabIndex={0} hidden={resultView !== "messages"}>
          {active?.error ? <Banner tone="error">{active.error}</Banner> : null}
          {(active?.pages.length ?? 0) > 1 ? active.pages.map((item) => <p key={item.queryId}>{formatMessage(item)}</p>) : page ? (
            <p>{formatMessage(page)}</p>
          ) : <p>{active?.running ? "Executando consulta…" : "Nenhuma mensagem da consulta."}</p>}
          {page?.truncated && (active?.pages.length ?? 0) <= 1 ? <p>O resultado foi limitado.</p> : null}
        </div>
        {clockLabel ? (
          <footer className="query-elapsed-bar" role="timer" aria-label="Tempo da consulta">{clockLabel}</footer>
        ) : null}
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
            <p>
              {favoriteOnSave
                ? "A consulta entra nos favoritos deste computador. A pasta grava o arquivo .sql no lugar escolhido."
                : "A consulta fica neste computador. Escolha uma pasta para gravar o arquivo .sql também."}
            </p>
            <Field label="Nome" error={saveError ?? undefined}>
              <input value={saveName} onChange={(event) => setSaveName(event.target.value)} />
            </Field>
            <Field label="Pasta">
              <div className="save-folder">
                <input value={saveFolder} placeholder="Opcional" onChange={(event) => setSaveFolder(event.target.value)} />
                <Button onClick={() => void chooseSaveFolder()}>Escolher pasta</Button>
              </div>
            </Field>
            <Field label="Grupo de favoritos">
              <select value={saveGroupId} onChange={(event) => setSaveGroupId(event.target.value)}>
                <option value="">Sem grupo</option>
                {scriptGroups.map((group) => (
                  <option key={group.id} value={group.id}>{group.name}</option>
                ))}
              </select>
            </Field>
            <Field label="Novo grupo" hint="Ex.: Oracle ou SQL. O grupo fica nos favoritos.">
              <input value={newGroupName} onChange={(event) => setNewGroupName(event.target.value)} />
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
      {workspaceMenu ? createPortal(
        <div
          ref={workspaceMenuRef}
          className="workspace-menu"
          role="menu"
          aria-label={workspaceMenu.kind === "editor" ? "Ações da consulta" : "Ações da área de trabalho"}
          style={{ left: workspaceMenu.x, top: workspaceMenu.y }}
        >
          {workspaceMenu.kind === "editor" ? (
            <>
              <button type="button" role="menuitem" disabled><span>Ir para definição</span><kbd>F12</kbd></button>
              <button type="button" role="menuitem" disabled><span>Espiar</span></button>
              <div role="separator" />
              <button type="button" role="menuitem" onClick={() => runEditorAction("occurrences")}><span>Alterar todas as ocorrências</span><kbd>Ctrl+F2</kbd></button>
              <button type="button" role="menuitem" disabled><span>Formatar documento com…</span></button>
              <button type="button" role="menuitem" disabled><span>Formatar o documento</span><kbd>Shift+Alt+F</kbd></button>
              <button type="button" role="menuitem" disabled><span>Refatorar…</span><kbd>Ctrl+Shift+R</kbd></button>
              <div role="separator" />
              <button type="button" role="menuitem" onClick={() => runEditorAction("cut")}><span>Recortar</span><kbd>Ctrl+X</kbd></button>
              <button type="button" role="menuitem" onClick={() => runEditorAction("copy")}><span>Copiar</span><kbd>Ctrl+C</kbd></button>
              <button type="button" role="menuitem" onClick={() => runEditorAction("paste")}><span>Colar</span><kbd>Ctrl+V</kbd></button>
              <div role="separator" />
              <button type="button" role="menuitem" onClick={() => runEditorAction("palette")}><span>Paleta de comandos…</span><kbd>Ctrl+Shift+P</kbd></button>
            </>
          ) : (
            <>
              <button type="button" role="menuitem" onClick={() => { setWorkspaceMenu(null); addTab(false); }}><span>Nova consulta</span></button>
              <button type="button" role="menuitem" onClick={() => { setWorkspaceMenu(null); addTab(true); }}><span>Novo arquivo de texto</span></button>
              <button type="button" role="menuitem" disabled={!onOpenSqlFile} onClick={() => { setWorkspaceMenu(null); onOpenSqlFile?.(); }}><span>Abrir arquivo SQL…</span><kbd>Ctrl+O</kbd></button>
              <div role="separator" />
              <button type="button" role="menuitem" disabled><span>Dividir para cima</span></button>
              <button type="button" role="menuitem" disabled><span>Dividir para baixo</span></button>
              <button type="button" role="menuitem" disabled><span>Dividir à esquerda</span></button>
              <button type="button" role="menuitem" disabled><span>Dividir à direita</span></button>
            </>
          )}
        </div>,
        document.body,
      ) : null}
    </section>
  );
}
