import type { AssistantContext, AssistantEditRequest, Catalog, Connection, QueryPage, ScriptGroup } from "@gideondb/contracts";
import { Columns2, Database, Download, FoldHorizontal, PanelBottom, Play, Plug, Plus, Save, Square, Star, Unplug, X } from "lucide-react";
import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { api, errorMessage } from "../../app/api";
import type { QueryMenuCommand, QueryMenuState } from "../../app/menuCommands";
import { formatCombo } from "../../app/keybindings";
import { readTabSession, writeTabSession, type QueryPane, type StoredSplit, type StoredTab } from "./tabSession";
import { dropZone, type DropZone } from "./tabDrop";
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
  pane: QueryPane;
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
    pane: tab.pane,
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
    pane: stored.pane,
  };
}

function initialTabs(connections: Connection[], initialConnectionId: string, persistTabs: boolean): { tabs: QueryTab[]; activeId: string; split: StoredSplit | null } {
  if (persistTabs) {
    const session = readTabSession();
    if (session) {
      const tabs = session.tabs.map((stored) => tabFromStored(stored, connections));
      const split = session.split && tabs.some((tab) => tab.id === session.split?.secondaryId) ? session.split : null;
      for (const tab of tabs) tab.pane = split && (tab.id === split.secondaryId || tab.pane === "secondary") ? "secondary" : "primary";
      if (split && !tabs.some((tab) => tab.pane === "secondary")) tabs.find((tab) => tab.id === split.secondaryId)!.pane = "secondary";
      const activeId = tabs.some((tab) => tab.id === session.activeId) ? session.activeId : tabs[0]?.id ?? "";
      return { tabs, activeId, split };
    }
  }
  const owner = connections.find((item) => item.id === initialConnectionId);
  const tab = owner ? blankTab(1, owner) : null;
  return { tabs: tab ? [tab] : [], activeId: tab?.id ?? "", split: null };
}

function blankTab(
  index: number,
  connection: Connection,
  source?: PendingSql,
  catalog?: Catalog,
  id: string = crypto.randomUUID(),
  plain = false,
  pane: QueryPane = "primary",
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
    pane,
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
  onAssistantContext,
  onAssistantTabDrop,
  assistantFocusTabId,
  onAssistantFocusConsumed,
  assistantEditRequest,
  onAssistantEditConsumed,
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
  onAssistantContext?: (context: AssistantContext | null) => void;
  onAssistantTabDrop?: (tabId: string) => void;
  assistantFocusTabId?: string | null;
  onAssistantFocusConsumed?: () => void;
  assistantEditRequest?: AssistantEditRequest | null;
  onAssistantEditConsumed?: () => void;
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
  const [selectedSql, setSelectedSql] = useState<Record<string, string>>({});
  const [split, setSplit] = useState<StoredSplit | null>(opened.split);
  const [focusedPane, setFocusedPane] = useState<QueryPane>(opened.split && opened.tabs.find((tab) => tab.id === opened.activeId)?.pane === "secondary" ? "secondary" : "primary");
  const [paneActive, setPaneActive] = useState({
    primary: opened.tabs.find((tab) => tab.pane !== "secondary")?.id ?? opened.activeId,
    secondary: opened.split?.secondaryId ?? "",
  });
  const runs = useRef(new Map<string, { queryId: string; tabId: string; connectionId: string; cancellation?: Promise<void> }>());
  const tabsRef = useRef(tabs);
  const activeIdRef = useRef(activeId);
  const focusedPaneRef = useRef(focusedPane);
  const editorRefs = useRef<Record<QueryPane, SqlEditorHandle | null>>({ primary: null, secondary: null });
  const splitRef = useRef(split);
  const dragRef = useRef<{ id: string; x: number; y: number; dragging: boolean; assistant: boolean } | null>(null);
  const dropRef = useRef<{ pane: QueryPane; zone: DropZone } | null>(null);
  const suppressClick = useRef(false);
  const [dragTab, setDragTab] = useState<string | null>(null);
  const [dropPreview, setDropPreview] = useState<{ pane: QueryPane; zone: DropZone } | null>(null);
  tabsRef.current = tabs;
  activeIdRef.current = activeId;
  focusedPaneRef.current = focusedPane;
  splitRef.current = split;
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
  const [hiddenResults, setHiddenResults] = useState<ReadonlySet<string>>(() => new Set());
  const runStartedAt = useRef(new Map<string, number>());
  const [elapsedMs, setElapsedMs] = useState<Record<string, number>>({});
  const [clock, setClock] = useState(0);
  const [resultView, setResultView] = useState<"results" | "messages">("results");
  const resultId = useId();
  const [editorHeight, setEditorHeight] = useState(storedEditorHeight);
  const [dragging, setDragging] = useState(false);
  const workspaceRef = useRef<HTMLElement>(null);
  const editorRef = { get current() { return editorRefs.current[focusedPaneRef.current]; } };
  const workspaceMenuRef = useRef<HTMLDivElement>(null);
  const [workspaceMenu, setWorkspaceMenu] = useState<{ kind: "editor" | "blank"; x: number; y: number } | null>(null);
  const [assistantEdit, setAssistantEdit] = useState<{ request: AssistantEditRequest; current: string; targetTabId: string } | null>(null);
  const assistantEditToken = useRef<number | null>(null);
  const commandRef = useRef<(command: QueryMenuCommand) => void>(() => undefined);
  const extraRef = useRef<(id: string) => void>(() => undefined);
  const editorHeightRef = useRef(editorHeight);
  editorHeightRef.current = editorHeight;
  const shortcutRef = useRef({ active: false, blocked: false, run: () => undefined as void });
  const showTabRef = useRef<(offset: number) => void>(() => undefined);
  const active = tabs.find((tab) => tab.id === activeId) ?? tabs[0];
  const tabConnection = connections.find((item) => item.id === active?.connectionId) ?? null;
  const tabConnectionId = tabConnection?.id;
  const tabDatabase = active?.engine === "sqlserver" ? active.database : null;

  function contextForTab(tab: QueryTab): AssistantContext {
    const connection = connections.find((item) => item.id === tab.connectionId) ?? null;
    const page = visiblePage(tab.pages);
    const preview = page?.rows.slice(0, 20).map((row) => row.map((cell) => cell === null ? null : cell.slice(0, 1000))) ?? [];
    return {
      tabId: tab.id,
      tabTitle: tab.title,
      connectionId: tab.connectionId,
      connectionName: connection?.name ?? null,
      engine: tab.engine,
      database: tab.database,
      sql: tab.sql || null,
      selectedSql: selectedSql[tab.id] || null,
      errorMessage: tab.error,
      result: page ? {
        columns: page.columns.map((column) => column.name),
        preview,
        rowCount: page.rowCount ?? (page.done ? page.fetched : null),
        durationMs: page.durationMs,
        truncated: page.truncated,
      } : null,
    };
  }

  useEffect(() => {
    onTabDatabase(tabConnectionId && tabDatabase ? { connectionId: tabConnectionId, database: tabDatabase } : null);
  }, [tabConnectionId, tabDatabase, onTabDatabase]);

  useEffect(() => {
    if (!onAssistantContext) return;
    if (!active) {
      onAssistantContext(null);
      return;
    }
    onAssistantContext(contextForTab(active));
  }, [active, connections, onAssistantContext, selectedSql]);

  useEffect(() => {
    if (!assistantEditRequest || assistantEditToken.current === assistantEditRequest.token) return;
    assistantEditToken.current = assistantEditRequest.token;
    onAssistantEditConsumed?.();
    const targetTabId = assistantEditRequest.suggestion.tabId;
    const target = targetTabId ? tabs.find((tab) => tab.id === targetTabId) : undefined;
    if (!target) {
      onStatus("A aba de origem não está mais aberta.");
      return;
    }
    if (target.running) {
      onStatus("Pare a execução da aba antes de alterar o SQL.");
      return;
    }
    const expected = assistantEditRequest.mode === "replace_selection"
      ? assistantEditRequest.suggestion.sourceSelectedSql
      : assistantEditRequest.suggestion.sourceSql;
    const current = assistantEditRequest.mode === "replace_selection" ? selectedSql[target.id] ?? "" : target.sql;
    if (!expected || current !== expected) {
      onStatus("A aba mudou desde a análise. Envie a aba novamente para aplicar a correção.");
      return;
    }
    setAssistantEdit({ request: assistantEditRequest, current, targetTabId: target.id });
  }, [assistantEditRequest, onAssistantEditConsumed, onStatus, selectedSql, tabs]);

  useEffect(() => {
    if (!assistantFocusTabId) return;
    const target = tabs.find((tab) => tab.id === assistantFocusTabId);
    if (target) focusTab(target.id, target.pane === "secondary" ? "secondary" : "primary");
    onAssistantFocusConsumed?.();
  }, [assistantFocusTabId, onAssistantFocusConsumed, tabs]);

  useEffect(() => {
    setPaneActive((current) => {
      const primary = tabs.some((tab) => tab.id === current.primary && tab.pane !== "secondary") ? current.primary : tabs.find((tab) => tab.pane !== "secondary")?.id ?? "";
      const secondary = tabs.some((tab) => tab.id === current.secondary && tab.pane === "secondary") ? current.secondary : tabs.find((tab) => tab.pane === "secondary")?.id ?? "";
      return primary === current.primary && secondary === current.secondary ? current : { primary, secondary };
    });
    setActiveId((current) => current || tabs[0]?.id || "");
  }, [tabs]);

  useEffect(() => {
    if (!persistTabs) return;
    const timer = window.setTimeout(() => writeTabSession(tabs.map(storedFromTab), activeId, splitRef.current), 200);
    return () => window.clearTimeout(timer);
  }, [persistTabs, tabs, activeId]);

  useEffect(() => {
    if (!persistTabs) return;
    const flush = () => writeTabSession(tabsRef.current.map(storedFromTab), activeIdRef.current, splitRef.current);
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
      else if (activeIdRef.current) {
        const id = activeIdRef.current;
        setHiddenResults((current) => {
          const next = new Set(current);
          if (next.has(id)) next.delete(id);
          else next.add(id);
          return next;
        });
      }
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
        false,
        onlyBlank ? "primary" : focusedPaneRef.current,
      );
      return onlyBlank ? [tab] : [...current, tab];
    });
    focusTab(nextId, focusedPaneRef.current);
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

  function askRun(tab = active) {
    if (!tab || tab.running || pending !== null) {
      return;
    }
    const editor = editorRefs.current[tab.pane === "secondary" ? "secondary" : "primary"];
    const sql = editor ? editor.textToRun() : tab.sql;
    const statements = splitStatements(sql, tab.engine);
    if (statements.length === 0) {
      patch(tab.id, { error: "Escreva uma instrução SQL.", page: null, pages: [], maximizedQueryId: null });
      onStatus("Escreva uma instrução SQL.");
      return;
    }
    const keywords = [...new Set(statements.flatMap((statement) => {
      const keyword = destructiveKeyword(statement, tab.engine);
      return keyword ? [keyword] : [];
    }))];
    if (keywords.length > 0) {
      setConfirmSql({
        tabId: tab.id,
        sql,
        connectionId: tab.connectionId,
        database: tab.engine === "sqlserver" ? tab.database : null,
        keyword: keywords.join(", "),
      });
      return;
    }
    void runSql(tab.id, sql, tab.connectionId, tab.engine === "sqlserver" ? tab.database : null);
  }

  shortcutRef.current = {
    active: shortcutsActive,
    blocked: confirmSql !== null || saveOpen || exportOpen || workspaceMenu !== null,
    run: askRun,
  };
  showTabRef.current = (offset) => {
    const pool = tabs.filter((tab) => (focusedPane === "secondary" ? tab.pane === "secondary" : tab.pane !== "secondary"));
    if (pool.length < 2) return;
    const index = pool.findIndex((tab) => tab.id === activeId);
    const from = index >= 0 ? index : 0;
    const next = pool[(from + offset + pool.length) % pool.length];
    if (next && next.id !== activeId) focusTab(next.id);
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
    const height = kind === "editor" ? 340 : 260;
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
    if (pending !== null || runs.current.has(tabId)) {
      return;
    }
    const engine = tabs.find((tab) => tab.id === tabId)?.engine;
    const statements = splitStatements(sql, engine);
    if (statements.length === 0) {
      patch(tabId, { error: "Escreva uma instrução SQL.", page: null, pages: [], maximizedQueryId: null });
      onStatus("Escreva uma instrução SQL.");
      return;
    }
    setHiddenResults((current) => {
      if (!current.has(tabId)) return current;
      const next = new Set(current);
      next.delete(tabId);
      return next;
    });
    const run: { queryId: string; tabId: string; connectionId: string; cancellation?: Promise<void> } = { queryId: "", tabId, connectionId };
    runs.current.set(tabId, run);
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
        runs.current.delete(tabId);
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

  const saveTarget = useRef<string>("");

  function beginSave(favorite: boolean, tab = active) {
    if (!tab) return;
    saveTarget.current = tab.id;
    setSaveName(tab.scriptName || tab.title || "Consulta");
    setSaveFolder(folderOf(tab.filePath));
    setSaveGroupId(tab.groupId ?? "");
    setNewGroupName("");
    setSaveError(null);
    setFavoriteOnSave(favorite);
    setSaveOpen(true);
    void api.listScriptGroups().then(setScriptGroups).catch((error: unknown) => setSaveError(errorMessage(error)));
  }

  async function saveScript() {
    const saving = tabs.find((tab) => tab.id === saveTarget.current) ?? active;
    if (!saving || savingScript) {
      return;
    }
    const name = saveName.trim();
    if (name === "") {
      setSaveError("Informe o nome do script.");
      return;
    }
    const owner = connections.find((item) => item.id === saving.connectionId);
    if (!owner) {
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
      let filePath = saving.filePath;
      if (saveFolder.trim()) {
        filePath = await api.writeSqlFile(saveFolder.trim(), name, saving.sql);
      }
      const saved = await persistScript(saving, name, favoriteOnSave || groupId !== null, filePath, groupId);
      setFavoriteOnSave(false);
      setSaveOpen(false);
      onStatus(filePath ? `Consulta ${saved.name} salva em ${filePath}.` : favoriteOnSave || saved.favorite ? `Consulta ${saved.name} favoritada.` : `Script ${saved.name} salvo.`);
    } catch (error) {
      setSaveError(errorMessage(error));
    } finally {
      setSavingScript(false);
    }
  }

  async function toggleFavorite(tab = active) {
    if (!tab || tab.sql.trim() === "" || tab.running || savingScript) {
      return;
    }
    if (!tab.scriptId && tab.filePath) {
      setSavingScript(true);
      try {
        const saved = await persistScript(tab, tab.scriptName || tab.title || "Consulta", true);
        onStatus(`Consulta ${saved.name} favoritada.`);
      } catch (error) {
        onStatus(errorMessage(error));
      } finally {
        setSavingScript(false);
      }
      return;
    }
    if (!tab.scriptId) {
      beginSave(true, tab);
      return;
    }
    setSavingScript(true);
    try {
      if (tab.favorite) {
        await api.setScriptFavorite(tab.scriptId, false);
        patch(tab.id, { favorite: false });
        onStatus("Consulta retirada dos favoritos.");
      } else {
        await persistScript(tab, tab.scriptName || tab.title, true);
        onStatus("Consulta favoritada.");
      }
    } catch (error) {
      onStatus(errorMessage(error));
    } finally {
      setSavingScript(false);
    }
  }

  async function exportResult(kind: ResultFormat, data: ResultData | null = page, owner = tabConnection) {
    if (!data?.columns.length || exportPending.current) {
      return;
    }
    exportPending.current = true;
    const fileName = exportFileName(owner?.name ?? "consulta", kind);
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
    const run = runs.current.get(tab.id);
    if (run && !run.cancellation) {
      run.cancellation = api.cancelSql({ connectionId: tab.connectionId, queryId: run.queryId });
      // O erro é exibido no finally da própria execução, inclusive se a aba não estiver ativa.
      void run.cancellation.catch(() => undefined);
    }
  }

  function focusTab(id: string, pane?: QueryPane) {
    const tab = tabsRef.current.find((item) => item.id === id);
    const target = pane ?? (tab?.pane === "secondary" ? "secondary" : "primary");
    focusedPaneRef.current = target;
    activeIdRef.current = id;
    setFocusedPane(target);
    setActiveId(id);
    setPaneActive((current) => current[target] === id ? current : { ...current, [target]: id });
  }

  function splitScreen(direction: "up" | "down" | "left" | "right") {
    setWorkspaceMenu(null);
    const axis: StoredSplit["axis"] = direction === "left" || direction === "right" ? "row" : "column";
    const secondaryFirst = direction === "left" || direction === "up";
    const current = tabsRef.current;
    const focused = current.find((tab) => tab.id === activeIdRef.current) ?? current[0];
    if (!focused) {
      const owner = connections.find((item) => item.id === selectedId) ?? connections[0];
      if (!owner) {
        onStatus("Cadastre uma conexão para abrir uma consulta.");
        return;
      }
      const first = blankTab(1, owner, undefined, catalogs[owner.id]);
      const second = blankTab(2, owner, { connectionId: owner.id, sql: "", token: 0, database: first.database }, catalogs[owner.id], crypto.randomUUID(), false, "secondary");
      const created = { axis, secondaryFirst, ratio: 0.5, secondaryId: second.id };
      splitRef.current = created;
      setTabs([first, second]);
      setSplit(created);
      focusTab(second.id, "secondary");
      return;
    }
    const layout = { axis, secondaryFirst, ratio: splitRef.current?.ratio ?? 0.5, secondaryId: "" };
    const existing = current.find((tab) => tab.pane === "secondary");
    if (splitRef.current && existing) {
      const next = { ...layout, secondaryId: existing.id };
      splitRef.current = next;
      setSplit(next);
      focusTab(existing.id, "secondary");
      return;
    }
    const neighbor = current.find((tab) => tab.id !== focused.id);
    if (neighbor) {
      const next = { ...layout, secondaryId: neighbor.id };
      splitRef.current = next;
      setTabs((rows) => rows.map((tab) => ({ ...tab, pane: tab.id === neighbor.id ? "secondary" : tab.pane === "secondary" ? "primary" : tab.pane })));
      setSplit(next);
      focusTab(neighbor.id, "secondary");
      return;
    }
    const owner = connections.find((item) => item.id === focused.connectionId) ?? connections[0];
    if (!owner) {
      onStatus("Cadastre uma conexão para abrir uma consulta.");
      return;
    }
    const created = blankTab(current.length + 1, owner, { connectionId: owner.id, sql: "", token: 0, database: focused.database }, catalogs[owner.id], crypto.randomUUID(), false, "secondary");
    const next = { ...layout, secondaryId: created.id };
    splitRef.current = next;
    setTabs((rows) => [...rows.map((tab) => ({ ...tab, pane: tab.id === focused.id ? "primary" as const : tab.pane })), created]);
    setSplit(next);
    focusTab(created.id, "secondary");
  }

  function joinPanes() {
    setWorkspaceMenu(null);
    splitRef.current = null;
    setSplit(null);
    setTabs((rows) => rows.map((tab) => ({ ...tab, pane: "primary" })));
    const id = activeIdRef.current || tabsRef.current[0]?.id || "";
    focusedPaneRef.current = "primary";
    setFocusedPane("primary");
    if (id) setActiveId(id);
  }

  function placeTab(tabId: string, direction: Exclude<DropZone, "center">) {
    const dragged = tabsRef.current.find((tab) => tab.id === tabId);
    if (!dragged) return;
    const axis: StoredSplit["axis"] = direction === "left" || direction === "right" ? "row" : "column";
    const secondaryFirst = direction === "left" || direction === "up";
    let nextTabs = tabsRef.current.map((tab) => ({ ...tab, pane: tab.id === tabId ? "secondary" as const : "primary" as const }));
    if (nextTabs.length === 1) {
      const owner = connections.find((item) => item.id === dragged.connectionId) ?? connections[0];
      if (!owner) return;
      const blank = blankTab(2, owner, { connectionId: owner.id, sql: "", token: 0, database: dragged.database }, catalogs[owner.id], crypto.randomUUID(), false, "primary");
      nextTabs = [{ ...dragged, pane: "secondary" }, blank];
    }
    const layout: StoredSplit = { axis, secondaryFirst, ratio: splitRef.current?.ratio ?? 0.5, secondaryId: tabId };
    tabsRef.current = nextTabs;
    splitRef.current = layout;
    setTabs(nextTabs);
    setSplit(layout);
    focusTab(tabId, "secondary");
  }

  function moveTabToPane(tabId: string, pane: QueryPane) {
    const current = tabsRef.current.map((tab) => (tab.id === tabId ? { ...tab, pane } : tab));
    const hasSecondary = current.some((tab) => tab.pane === "secondary");
    const hasPrimary = current.some((tab) => tab.pane !== "secondary");
    if (!hasSecondary || !hasPrimary) {
      const joined = current.map((tab) => ({ ...tab, pane: "primary" as const }));
      tabsRef.current = joined;
      splitRef.current = null;
      setTabs(joined);
      setSplit(null);
      focusTab(tabId, "primary");
      return;
    }
    const layout: StoredSplit = {
      axis: splitRef.current?.axis ?? "row",
      secondaryFirst: splitRef.current?.secondaryFirst ?? false,
      ratio: splitRef.current?.ratio ?? 0.5,
      secondaryId: current.find((tab) => tab.pane === "secondary")?.id ?? tabId,
    };
    tabsRef.current = current;
    splitRef.current = layout;
    setTabs(current);
    setSplit(layout);
    focusTab(tabId, pane);
  }

  function trackTabDrag(tabId: string, event: ReactPointerEvent<HTMLButtonElement>) {
    if (event.button !== 0) return;
    dragRef.current = { id: tabId, x: event.clientX, y: event.clientY, dragging: false, assistant: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function moveTabDrag(tabId: string, event: ReactPointerEvent<HTMLButtonElement>) {
    const drag = dragRef.current;
    if (!drag || drag.id !== tabId) return;
    if (!drag.dragging && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 6) return;
    drag.dragging = true;
    setDragTab(tabId);
    const assistantDrop = document.elementsFromPoint(event.clientX, event.clientY)
      .some((element) => element.closest("[data-assistant-tab-drop]"));
    drag.assistant = assistantDrop;
    if (assistantDrop) {
      dropRef.current = null;
      setDropPreview(null);
      return;
    }
    const paneNode = document.elementFromPoint(event.clientX, event.clientY)?.closest("[data-pane]");
    const paneName = paneNode?.getAttribute("data-pane");
    const pane: QueryPane | null = paneName === "primary" ? "primary" : paneName === "secondary" ? "secondary" : null;
    if (!paneNode || !pane) {
      dropRef.current = null;
      setDropPreview(null);
      return;
    }
    const zone = dropZone(paneNode.getBoundingClientRect(), event.clientX, event.clientY);
    const next = { pane, zone };
    dropRef.current = next;
    setDropPreview(next);
  }

  function finishTabDrag(tabId: string, event: ReactPointerEvent<HTMLButtonElement>) {
    const drag = dragRef.current;
    dragRef.current = null;
    const drop = dropRef.current;
    dropRef.current = null;
    setDragTab(null);
    setDropPreview(null);
    const assistantDrop = drag?.assistant || document.elementsFromPoint(event.clientX, event.clientY)
      .some((element) => element.closest("[data-assistant-tab-drop]"));
    const draggedTab = tabsRef.current.find((item) => item.id === tabId);
    if (drag?.dragging && drag.id === tabId && assistantDrop && draggedTab) {
      suppressClick.current = true;
      onAssistantTabDrop?.(draggedTab.id);
      return;
    }
    if (!drag?.dragging || drag.id !== tabId || !drop) return;
    suppressClick.current = true;
    const currentPane = tabsRef.current.find((tab) => tab.id === tabId)?.pane === "secondary" ? "secondary" : "primary";
    if (drop.zone === "center") {
      if (currentPane !== drop.pane) moveTabToPane(tabId, drop.pane);
      return;
    }
    placeTab(tabId, drop.zone);
  }

  async function applyAssistantEdit() {
    const edit = assistantEdit;
    if (!edit) return;
    const target = tabsRef.current.find((tab) => tab.id === edit.targetTabId);
    if (!target || target.running) {
      setAssistantEdit(null);
      onStatus("A aba não pode ser alterada enquanto está executando.");
      return;
    }
    const pane = target.pane === "secondary" ? "secondary" : "primary";
    setAssistantEdit(null);
    focusTab(target.id, pane);
    onStatus("A Gideon está escrevendo no editor…");
    await new Promise<void>((resolve) => {
      window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve()));
    });
    const editor = editorRefs.current[pane];
    const applied = edit.request.mode === "replace_selection"
      ? await (editor?.replaceSelectionAnimated(edit.request.suggestion.sql) ?? false)
      : await (editor?.replaceAllAnimated(edit.request.suggestion.sql) ?? false);
    if (!applied) {
      onStatus(edit.request.mode === "replace_selection"
        ? "A escrita foi interrompida porque a seleção mudou."
        : "A escrita foi interrompida porque o editor mudou.");
      return;
    }
    onStatus("Sugestão escrita no editor. O arquivo ainda não foi salvo.");
  }

  function addTab(plain = false, pane: QueryPane = focusedPaneRef.current) {
    const carried = active ? connections.find((item) => item.id === active.connectionId) : undefined;
    const owner = carried ?? connections.find((item) => item.id === selectedId) ?? connections[0];
    if (!owner) {
      onStatus("Cadastre uma conexão para abrir uma consulta.");
      return;
    }
    const source = carried ? { connectionId: owner.id, sql: "", token: 0, database: active?.database } : undefined;
    const tab = blankTab(tabs.length + 1, owner, source, catalogs[owner.id], crypto.randomUUID(), plain, pane);
    setTabs((current) => [...current, tab]);
    focusTab(tab.id, pane);
  }

  function chooseConnection(connectionId: string, tab = active) {
    if (!tab || tab.running || connectionId === tab.connectionId) {
      return;
    }
    const connection = connections.find((item) => item.id === connectionId);
    if (!connection) {
      return;
    }
    patch(tab.id, {
      connectionId: connection.id,
      engine: connection.engine,
      database: contextDatabase(connection, catalogs[connection.id]),
      page: null,
      pages: [],
      maximizedQueryId: null,
      error: null,
    });
  }

  function chooseDatabase(database: string, tab = active) {
    if (!tab || tab.running || tab.engine !== "sqlserver" || database === tab.database) {
      return;
    }
    patch(tab.id, { database, page: null, pages: [], maximizedQueryId: null, error: null });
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
    const current = tabsRef.current;
    const closingPane = current.find((tab) => tab.id === id)?.pane ?? "primary";
    let next = current.filter((tab) => tab.id !== id);
    const paneLeft = next.some((tab) => tab.pane === closingPane);
    if (!paneLeft) {
      next = next.map((tab) => ({ ...tab, pane: "primary" }));
      splitRef.current = null;
      setSplit(null);
    }
    tabsRef.current = next;
    setTabs(next);
    if (activeId === id) {
      const pool = next.filter((tab) => tab.pane === (paneLeft ? closingPane : "primary"));
      const following = pool[0] ?? next[0];
      if (following) focusTab(following.id, following.pane);
      else setActiveId("");
    }
  }

  const page = active?.page ?? null;
  void clock;
  const canSave = Boolean(tabConnection && active && active.sql.trim() !== "" && !active.running && !savingScript);
  const canClose = Boolean(active && !active.running);
  const canExport = Boolean(page?.columns.length);
  const resultsOpen = Boolean(active && !hiddenResults.has(active.id));
  const menuReady = Boolean(active && shortcutsActive && !confirmSql && !saveOpen && !exportOpen);

  function toggleResults(tabId: string) {
    setHiddenResults((current) => {
      const next = new Set(current);
      if (next.has(tabId)) next.delete(tabId);
      else next.add(tabId);
      return next;
    });
  }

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
      case "toggle-results": toggleResults(active.id); break;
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

  function renderPane(pane: QueryPane) {
    const paneTabs = tabs.filter((tab) => (pane === "secondary" ? tab.pane === "secondary" : tab.pane !== "secondary"));
    const active = paneTabs.find((tab) => tab.id === paneActive[pane]) ?? paneTabs[0];
    if (!active) return null;
    const resultsOpen = !hiddenResults.has(active.id);
    const tabConnection = connections.find((item) => item.id === active.connectionId) ?? null;
    const tabConnected = activeIds.includes(active.connectionId);
    const tabVersion = versions[active.connectionId] ?? null;
    const tabCatalog = tabConnected ? (catalogs[active.connectionId] ?? null) : null;
    const tabCatalogScope = tabConnected && pending !== "disconnect" && catalogStatus[active.connectionId] !== "loading"
      ? catalogScopes[active.connectionId]
      : undefined;
    const tabName = tabConnection?.name ?? "Conexão removida";
    const databaseLabel = active.engine === "oracle" ? "Schema" : "Base de dados";
    const databaseGroups = sqlServerDatabaseGroups(tabCatalog, active.database);
    const page = active.page;
    const startedAt = runStartedAt.current.get(active.id);
    const liveMs = active.running && startedAt != null ? Math.max(0, performance.now() - startedAt) : null;
    const shownMs = liveMs ?? elapsedMs[active.id];
    const clockLabel = shownMs == null ? null : active.running ? `Executando · ${formatClock(shownMs)}` : formatClock(shownMs);
    const columnPages = active.pages.filter((item) => item.columns.length > 0);
    const maximizedId = columnPages.some((item) => item.queryId === active.maximizedQueryId) ? active.maximizedQueryId : null;
    const canSave = Boolean(tabConnection && active.sql.trim() !== "" && !active.running && !savingScript);
    const resultKey = `${resultId}-${pane}`;
    return (
      <>
      <div className="query-tabs" role="tablist" aria-label="Consultas">
        {paneTabs.map((tab, index) => {
          const connection = connections.find((item) => item.id === tab.connectionId);
          const connected = activeIds.includes(tab.connectionId);
          const name = connection?.name ?? "Conexão removida";
          const context = !connection ? name : !connected ? "desconectado" : tab.database ? `${name} · ${tab.database}` : name;
          const selected = tab.id === active?.id;
          return (
            <div key={tab.id} className={`query-tab${selected ? " active" : ""}${dragTab === tab.id ? " dragging" : ""}`}>
              <button
                type="button"
                role="tab"
                id={`query-tab-${tab.id}`}
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                title={[tab.title, name, tab.database, tab.running ? "Executando" : connected ? "Conectado" : "Desconectado"].filter(Boolean).join(" · ")}
                onPointerDown={(event) => trackTabDrag(tab.id, event)}
                onPointerMove={(event) => moveTabDrag(tab.id, event)}
                onPointerUp={(event) => finishTabDrag(tab.id, event)}
                onPointerCancel={(event) => finishTabDrag(tab.id, event)}
                onClick={() => {
                  if (suppressClick.current) {
                    suppressClick.current = false;
                    return;
                  }
                  focusTab(tab.id, pane);
                }}
                onKeyDown={(event) => {
                  if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.repeat) {
                    const key = event.key.toLowerCase();
                    if (key === "z" || key === "y") {
                      event.preventDefault();
                      event.stopPropagation();
                      editorRefs.current[pane]?.run(key === "y" || event.shiftKey ? "redo" : "undo");
                      return;
                    }
                  }
                  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                  event.preventDefault();
                  const target = event.key === "Home" ? 0 : event.key === "End" ? paneTabs.length - 1
                    : (index + (event.key === "ArrowRight" ? 1 : -1) + paneTabs.length) % paneTabs.length;
                  const next = paneTabs[target].id;
                  focusTab(next, pane);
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
        <button type="button" className="tab-add" aria-label="Nova aba" onClick={() => addTab(false, pane)}>
          <Plus size={14} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="tab-add"
          aria-label={split ? "Juntar telas" : "Dividir à direita"}
          title={split ? "Juntar telas" : "Dividir à direita"}
          onClick={() => (split ? joinPanes() : splitScreen("right"))}
        >
          {split ? <FoldHorizontal size={14} aria-hidden="true" /> : <Columns2 size={14} aria-hidden="true" />}
        </button>
      </div>

      {active ? (
        <div className="query-toolbar" role="group" aria-label="Comandos do editor">
          <div className="query-toolbar-group">
            <button type="button" className="query-tool execute" aria-label="Executar" disabled={active.running || pending !== null}
              title="Executar (F5 ou Ctrl+Enter)" onClick={() => askRun(active)}>
              <Play size={13} aria-hidden="true" />
              <span className="query-tool-label">Executar</span>
            </button>
            <button type="button" className="query-tool cancel" aria-label="Cancelar" disabled={!active.running} title="Cancelar consulta" onClick={() => cancel()}>
              <Square size={11} aria-hidden="true" />
              <span className="query-tool-label">Cancelar</span>
            </button>
            <button
              type="button"
              className="query-tool"
              aria-label={tabConnected ? "Desconectar" : "Conectar"}
              disabled={!tabConnection || pending !== null || [...runs.current.values()].some((run) => run.connectionId === active.connectionId)}
              title={tabConnected ? `Desconectar ${tabName}${tabVersion ? ` · ${tabVersion}` : ""}. As abas desta conexão são desconectadas juntas.` : `Conectar ${tabName}`}
              onClick={() => {
                if (!tabConnection) return;
                if (tabConnected) onDisconnect(tabConnection);
                else onConnect(tabConnection);
              }}
            >
              {tabConnected ? <Unplug size={13} aria-hidden="true" /> : <Plug size={13} aria-hidden="true" />}
              <span className="query-tool-label">{tabConnected ? "Desconectar" : "Conectar"}</span>
            </button>
          </div>
          <div className="query-context">
            <label className="query-context-field">
              <select
                aria-label="Conexão da consulta"
                title={tabName}
                value={active.connectionId}
                disabled={active.running}
                onChange={(event) => chooseConnection(event.target.value, active)}
              >
                {connections.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
                {tabConnection ? null : <option value={active.connectionId}>Conexão removida</option>}
              </select>
            </label>
            <label className={`query-context-field context-database${active.engine === "sqlserver" ? "" : " static"}`}>
            <select
              aria-label={`${databaseLabel} da consulta`}
              title={active.database ?? undefined}
              value={active.database ?? ""}
              disabled={active.running || active.engine !== "sqlserver" || databaseGroups.users.length + databaseGroups.system.length === 0}
              onChange={(event) => chooseDatabase(event.target.value, active)}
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
          <div className="query-toolbar-group query-tool-icons">
            <button
              type="button" className="query-tool"
              aria-label="Salvar script" title="Salvar script"
              disabled={!canSave}
              onClick={() => beginSave(false, active)}
            ><Save size={13} aria-hidden="true" /></button>
            <button
              type="button" className="query-tool"
              aria-label="Favoritar consulta" aria-pressed={active.favorite}
              title={active.favorite ? "Remover dos favoritos" : "Salvar esta consulta nos favoritos"}
              disabled={active.sql.trim() === "" || active.running || savingScript}
              onClick={() => void toggleFavorite(active)}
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
              onClick={() => toggleResults(active.id)}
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
            ref={(handle) => { editorRefs.current[pane] = handle; }}
            autoFocus={focusedPane === pane}
            modelId={active.id}
            retainedModelIds={tabs.map((tab) => tab.id).join("\n")}
            value={active.sql}
            language={active.plain ? "plaintext" : "sql"}
            engine={active.engine}
            database={active.engine === "sqlserver" ? active.database : null}
            catalog={tabCatalog}
            catalogScope={tabCatalogScope}
            onChange={(sql) => patch(active.id, { sql })}
            onSelectionChange={(selection) => setSelectedSql((current) => current[active.id] === selection ? current : { ...current, [active.id]: selection })}
            onRun={() => askRun(active)}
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
              id={`${resultKey}-tab-${id}`}
              aria-controls={`${resultKey}-panel-${id}`}
              aria-selected={resultView === id}
              tabIndex={resultView === id ? 0 : -1}
              onClick={() => setResultView(id)}
              onKeyDown={(event) => {
                if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                event.preventDefault();
                const next = event.key === "Home" ? "results" : event.key === "End" ? "messages" : id === "results" ? "messages" : "results";
                setResultView(next);
                document.getElementById(`${resultKey}-tab-${next}`)?.focus();
              }}
            >{label}</button>
          ))}
        </div>
        <div className="query-result-content" role="tabpanel" id={`${resultKey}-panel-results`} aria-labelledby={`${resultKey}-tab-results`} hidden={resultView !== "results"}>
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
                    onExport={(kind) => void exportResult(kind, page, tabConnection)}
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
          ) : page && page.columns.length > 0 ? <ResultGrid page={page} onExport={(kind) => void exportResult(kind, page, tabConnection)} /> : null}
          {columnPages.length <= 1 && page && page.columns.length === 0 ? <p className="query-empty">{page.command} concluído em {formatDuration(page.durationMs)}.</p> : null}
          {!page && !active?.error ? <p className="query-empty">O resultado da aba aparece aqui. Arraste a divisória para aumentar ou diminuir.</p> : null}
        </div>
        <div className="query-result-messages" role="tabpanel" id={`${resultKey}-panel-messages`} aria-labelledby={`${resultKey}-tab-messages`} tabIndex={0} hidden={resultView !== "messages"}>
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
      </>
    );
  }

  const splitOpen = Boolean(split && tabs.some((tab) => tab.pane === "secondary"));
  const visualPanes: QueryPane[] = splitOpen && split?.secondaryFirst ? ["secondary", "primary"] : splitOpen ? ["primary", "secondary"] : ["primary"];

  return (
    <section
      className={`query-workspace${dragging ? " dragging" : ""}${splitOpen ? " split-screen" : ""}`}
      ref={workspaceRef}
      onContextMenu={(event) => openWorkspaceMenu(active ? "editor" : "blank", event)}
    >
      {tabs.length === 0 ? <WelcomeHome actions={welcomeActions ?? []} /> : (
        <div className={`query-panes${splitOpen ? ` ${split?.axis}` : ""}`}>
          {visualPanes.map((pane, index) => (
            <Fragment key={pane}>
              {index > 0 && split ? (
                <div
                  className="pane-split"
                  role="separator"
                  aria-orientation={split.axis === "column" ? "horizontal" : "vertical"}
                  aria-label="Redimensionar as consultas"
                  onPointerDown={(event) => {
                    event.preventDefault();
                    const host = event.currentTarget.parentElement;
                    if (!host) return;
                    const handle = event.currentTarget;
                    handle.setPointerCapture(event.pointerId);
                    const move = (next: PointerEvent) => {
                      const rect = host.getBoundingClientRect();
                      const raw = split.axis === "row"
                        ? (next.clientX - rect.left) / rect.width
                        : (next.clientY - rect.top) / rect.height;
                      const nextSplit = { ...split, ratio: Math.min(0.8, Math.max(0.2, raw)) };
                      splitRef.current = nextSplit;
                      setSplit(nextSplit);
                    };
                    const stop = () => {
                      handle.removeEventListener("pointermove", move);
                      handle.removeEventListener("pointerup", stop);
                      handle.removeEventListener("pointercancel", stop);
                    };
                    handle.addEventListener("pointermove", move);
                    handle.addEventListener("pointerup", stop);
                    handle.addEventListener("pointercancel", stop);
                  }}
                />
              ) : null}
              <div
                className={`query-pane${focusedPane === pane ? " focused" : ""}${index === 0 && splitOpen ? " sized" : ""}`}
                data-pane={pane}
                style={index === 0 && split ? { flexBasis: `${Math.round(split.ratio * 1000) / 10}%` } : undefined}
                onMouseDown={() => {
                  if (focusedPaneRef.current === pane) return;
                  const id = paneActive[pane];
                  if (id) focusTab(id, pane);
                }}
              >
                {renderPane(pane)}
                {dropPreview?.pane === pane ? <div className={`tab-drop tab-drop-${dropPreview.zone}`} /> : null}
              </div>
            </Fragment>
          ))}
        </div>
      )}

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
      {assistantEdit ? (
        <Dialog title="Aplicar sugestão da Gideon" onClose={() => setAssistantEdit(null)}>
          <p>
            A Gideon preparou uma alteração para a aba. Revise a prévia e confirme; ela será escrita gradualmente no editor e o SQL não será executado automaticamente.
            {assistantEdit.request.mode === "replace_selection" ? " A seleção será substituída." : " O conteúdo inteiro da aba será substituído."}
          </p>
          <div className="assistant-edit-preview">
            <div>
              <strong>Atual</strong>
              <pre>{assistantEdit.current}</pre>
            </div>
            <div>
              <strong>Sugestão</strong>
              <pre>{assistantEdit.request.suggestion.sql}</pre>
            </div>
          </div>
          <div className="form-actions">
            <Button variant="primary" onClick={() => void applyAssistantEdit()}>Escrever no editor</Button>
            <Button variant="secondary" onClick={() => setAssistantEdit(null)}>Cancelar</Button>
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
              <div role="separator" />
              <button type="button" role="menuitem" onClick={() => splitScreen("up")}><span>Dividir para cima</span></button>
              <button type="button" role="menuitem" onClick={() => splitScreen("down")}><span>Dividir para baixo</span></button>
              <button type="button" role="menuitem" onClick={() => splitScreen("left")}><span>Dividir à esquerda</span></button>
              <button type="button" role="menuitem" onClick={() => splitScreen("right")}><span>Dividir à direita</span></button>
              {splitOpen ? <button type="button" role="menuitem" onClick={joinPanes}><span>Juntar telas</span></button> : null}
            </>
          ) : (
            <>
              <button type="button" role="menuitem" onClick={() => { setWorkspaceMenu(null); addTab(false); }}><span>Nova consulta</span></button>
              <button type="button" role="menuitem" onClick={() => { setWorkspaceMenu(null); addTab(true); }}><span>Novo arquivo de texto</span></button>
              <button type="button" role="menuitem" disabled={!onOpenSqlFile} onClick={() => { setWorkspaceMenu(null); onOpenSqlFile?.(); }}><span>Abrir arquivo SQL…</span><kbd>Ctrl+O</kbd></button>
              <div role="separator" />
              <button type="button" role="menuitem" onClick={() => splitScreen("up")}><span>Dividir para cima</span></button>
              <button type="button" role="menuitem" onClick={() => splitScreen("down")}><span>Dividir para baixo</span></button>
              <button type="button" role="menuitem" onClick={() => splitScreen("left")}><span>Dividir à esquerda</span></button>
              <button type="button" role="menuitem" onClick={() => splitScreen("right")}><span>Dividir à direita</span></button>
            </>
          )}
        </div>,
        document.body,
      ) : null}
    </section>
  );
}
