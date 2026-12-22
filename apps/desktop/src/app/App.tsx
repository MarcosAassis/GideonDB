import type { AppSettings, AssistantContext, AssistantEditMode, AssistantEditRequest, AssistantSqlSuggestion, ThemePreference } from "@gideondb/contracts";
import { getVersion } from "@tauri-apps/api/app";
import { open } from "@tauri-apps/plugin-dialog";
import { Bot, Database, Download, FileCode2, History, Monitor, Moon, PanelLeftClose, Settings, Sparkles, Star, Sun } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { AgentPanel } from "../features/agent/AgentPanel";
import { AssistantPanel } from "../features/assistant/AssistantPanel";
import { ConnectionsView } from "../features/connections/ConnectionsView";
import { FavoritesView } from "../features/favorites/FavoritesView";
import { HistoryView } from "../features/history/HistoryView";
import { ScriptsView } from "../features/scripts/ScriptsView";
import { SettingsView } from "../features/settings/SettingsView";
import { shouldShowNews } from "../features/welcome/news";
import { WhatsNew } from "../features/welcome/WhatsNew";
import { Dialog } from "../shared/ui";
import { api, errorMessage } from "./api";
import {
  applyEditorKeybindings, assignShortcut, formatCombo, LISTED_SHORTCUTS, loadOverrides, matchShortcut, rememberRecentSql,
  readRecentSql, saveOverrides, shortcutFor, type KeyOverrides, KeybindingsDialog,
} from "./keybindings";
import type { MenuSections, QueryMenuCommand, QueryMenuState, WorkbenchRequest } from "./menuCommands";
import { ToastProvider, useToast } from "./toast";
import { TopMenu } from "./TopMenu";
import { updateStatus, useAppUpdate } from "./updates";
import { applyZoom, readZoom, zoomFromKey } from "./zoom";

type Sidebar = "connections" | "assistant" | "agent" | "history" | "favorites" | "scripts" | "settings";

const PANEL_TITLES: Record<Sidebar, string> = {
  connections: "Conexões",
  assistant: "Gideon",
  agent: "Agente",
  history: "Histórico",
  favorites: "Favoritos",
  scripts: "Scripts SQL",
  settings: "Configurações",
};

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

const NAV = [
  { id: "connections" as const, label: "Conexões", icon: Database, enabled: true, phase: "" },
  { id: "assistant" as const, label: "Gideon", icon: Sparkles, enabled: true, phase: "" },
  { id: "agent" as const, label: "Agente", icon: Bot, enabled: true, phase: "" },
  { id: "history" as const, label: "Histórico", icon: History, enabled: true, phase: "" },
  { id: "favorites" as const, label: "Favoritos", icon: Star, enabled: true, phase: "" },
  { id: "scripts" as const, label: "Scripts SQL", icon: FileCode2, enabled: true, phase: "" },
  { id: "settings" as const, label: "Configurações", icon: Settings, enabled: true, phase: "" },
];

const THEME_ORDER: ThemePreference[] = ["system", "dark", "light"];

export function App() {
  return (
    <ToastProvider>
      <Shell />
    </ToastProvider>
  );
}

function applyTheme(theme: ThemePreference) {
  localStorage.setItem("gideondb-theme", theme);
  if (theme === "system") {
    document.documentElement.removeAttribute("data-theme");
    return;
  }
  document.documentElement.dataset.theme = theme;
}

function Shell() {
  const pushToast = useToast();
  const updates = useAppUpdate();
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);
  const [sidebar, setSidebar] = useState<Sidebar>("connections");
  const [assistantContext, setAssistantContext] = useState<AssistantContext | null>(null);
  const [assistantFocusTabId, setAssistantFocusTabId] = useState<string | null>(null);
  const [assistantEditRequest, setAssistantEditRequest] = useState<AssistantEditRequest | null>(null);
  const [connectionsOpen, setConnectionsOpen] = useState(true);
  const [cascadeNode, setCascadeNode] = useState<HTMLDivElement | null>(null);
  const [pendingSql, setPendingSql] = useState<PendingSql | null>(null);
  const [workbenchRequest, setWorkbenchRequest] = useState<WorkbenchRequest | null>(null);
  const [queryMenu, setQueryMenu] = useState<QueryMenuState | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [help, setHelp] = useState<"about" | null>(null);
  const [overrides, setOverrides] = useState<KeyOverrides>(loadOverrides);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [folderFiles, setFolderFiles] = useState<{ name: string; path: string }[] | null>(null);
  const [recentOpen, setRecentOpen] = useState(false);
  const [appVersion, setAppVersion] = useState<string>();
  const [newsClosed, setNewsClosed] = useState(false);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [status, setStatus] = useState("Nenhuma conexão ativa");
  const widthRef = useRef(settings?.sidebarWidth ?? 300);
  const sidebarRef = useRef<Sidebar>("connections");
  const panelRef = useRef(true);
  sidebarRef.current = sidebar;
  panelRef.current = connectionsOpen;

  useEffect(() => {
    void api
      .getSettings()
      .then((next) => {
        setSettings(next);
        widthRef.current = next.sidebarWidth;
        applyTheme(next.theme);
      })
      .catch((error: unknown) => setBootError(errorMessage(error)));
    void getVersion().then(setAppVersion).catch(() => undefined);
  }, []);

  const onStatus = useCallback((text: string) => setStatus(text), []);

  const showSidebar = useCallback((mode: Sidebar, force = false) => {
    if (!force && sidebarRef.current === mode && panelRef.current) {
      setConnectionsOpen(false);
      return;
    }
    setSidebar(mode);
    setConnectionsOpen(true);
  }, []);
  const toggleConnections = useCallback(() => showSidebar("connections"), [showSidebar]);

  const requestWorkbench = useCallback((kind: "new-query" | "new-connection") => {
    setWorkbenchRequest({ kind });
  }, []);

  const clearWorkbenchRequest = useCallback(() => setWorkbenchRequest(null), []);
  const runQueryCommand = (command: QueryMenuCommand) => queryMenu?.run(command);
  const openSqlPath = useCallback(async (path: string) => {
    const file = await api.readSqlFile(path);
    rememberRecentSql({ path: file.path, name: file.name });
    setSidebar("connections");
    setConnectionsOpen(true);
    setWorkbenchRequest({ kind: "open-sql", sql: file.sql, name: file.name, path: file.path });
  }, []);

  const openSqlFile = useCallback(async () => {
    try {
      const selected = await open({
        title: "Abrir arquivo SQL",
        filters: [{ name: "SQL", extensions: ["sql"] }],
        multiple: false,
      });
      if (typeof selected !== "string" || selected.trim() === "") {
        return;
      }
      await openSqlPath(selected);
    } catch (error: unknown) {
      pushToast("error", errorMessage(error));
    }
  }, [openSqlPath, pushToast]);

  const openFolder = useCallback(async () => {
    try {
      const selected = await open({ title: "Abrir pasta", directory: true, multiple: false });
      if (typeof selected !== "string" || selected.trim() === "") return;
      const files = await api.listSqlFiles(selected);
      if (files.length === 0) {
        pushToast("error", "Nenhum arquivo SQL nesta pasta.");
        return;
      }
      if (files.length === 1) {
        await openSqlPath(files[0].path);
        return;
      }
      setFolderFiles(files);
    } catch (error: unknown) {
      pushToast("error", errorMessage(error));
    }
  }, [openSqlPath, pushToast]);

  const openRecent = useCallback(async () => {
    const recent = readRecentSql();
    if (recent.length === 0) {
      pushToast("error", "Nenhum arquivo recente.");
      return;
    }
    if (recent.length === 1) {
      try {
        await openSqlPath(recent[0].path);
      } catch (error: unknown) {
        pushToast("error", errorMessage(error));
      }
      return;
    }
    setRecentOpen(true);
  }, [openSqlPath, pushToast]);

  const shortcutRunRef = useRef<(id: string) => void>(() => undefined);
  shortcutRunRef.current = (id) => {
    if (id === "new-query") requestWorkbench("new-query");
    else if (id === "new-connection") requestWorkbench("new-connection");
    else if (id === "open-sql-file") void openSqlFile();
    else if (id === "open-folder") void openFolder();
    else if (id === "open-recent") void openRecent();
    else if (id === "save-script" && queryMenu?.canSave) queryMenu.run("save-script");
    else if (id === "close-query" && queryMenu?.canClose) queryMenu.run("close-query");
    else if (id === "palette") setPaletteOpen(true);
    else if (id === "toggle-connections") toggleConnections();
    else if (id === "toggle-results" && queryMenu) queryMenu.run("toggle-results");
  };

  useEffect(() => { applyEditorKeybindings(overrides); }, [overrides]);

  useEffect(() => {
    applyZoom(readZoom());
    let wheel = 0;
    function onKey(event: KeyboardEvent) {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      const step = zoomFromKey(event);
      if (step === null) return;
      event.preventDefault();
      event.stopPropagation();
      applyZoom(step === 0 ? 0 : readZoom() + step);
    }
    function onWheel(event: WheelEvent) {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      event.preventDefault();
      wheel += event.deltaY;
      if (Math.abs(wheel) < 40) return;
      const step = wheel < 0 ? 1 : -1;
      wheel = 0;
      applyZoom(readZoom() + step);
    }
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("wheel", onWheel, { capture: true, passive: false });
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("wheel", onWheel, true);
    };
  }, []);

  useEffect(() => {
    let chord = "";
    let timer = 0;
    function onKey(event: KeyboardEvent) {
      if (event.repeat || ["Control", "Shift", "Alt", "Meta"].includes(event.key)) return;
      if (document.querySelector(".top-menu-popup, .top-palette, [aria-modal=true], .workspace-menu")) return;
      const piece = formatCombo(event);
      if (!piece) return;
      const sequence = chord ? `${chord} ${piece}` : piece;
      const matched = matchShortcut(sequence, overrides);
      if (matched) {
        chord = "";
        window.clearTimeout(timer);
        if (matched.scope === "editor") return;
        if (event.defaultPrevented && !sequence.includes(" ")) return;
        event.preventDefault();
        shortcutRunRef.current(matched.id);
        return;
      }
      if (!chord && piece === "Ctrl+K" && !event.defaultPrevented) {
        chord = piece;
        window.clearTimeout(timer);
        timer = window.setTimeout(() => { chord = ""; }, 1500);
        return;
      }
      if (chord) {
        chord = "";
        window.clearTimeout(timer);
      }
      if (!event.defaultPrevented && piece === "Ctrl+\\" && shortcutFor("toggle-connections", overrides) === "Ctrl+B") {
        event.preventDefault();
        shortcutRunRef.current("toggle-connections");
      }
    }
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", onKey);
    };
  }, [overrides]);
  const clearPendingSql = useCallback(() => setPendingSql(null), []);

  const openAssistantSuggestion = useCallback((suggestion: AssistantSqlSuggestion) => {
    if (!suggestion.connectionId) {
      pushToast("error", "A sugestão precisa de uma conexão da aba atual para abrir no editor.");
      return;
    }
    setPendingSql({
      connectionId: suggestion.connectionId,
      sql: suggestion.sql,
      database: suggestion.database,
      token: Date.now(),
      forceNewTab: true,
    });
    setSidebar("connections");
    setConnectionsOpen(true);
  }, [pushToast]);

  const requestAssistantEdit = useCallback((suggestion: AssistantSqlSuggestion, mode: AssistantEditMode) => {
    if (!suggestion.tabId) {
      pushToast("error", "Essa sugestão não está vinculada a uma aba aberta.");
      return;
    }
    setAssistantEditRequest({ suggestion, mode, token: Date.now() });
  }, [pushToast]);

  async function closeNews(dismiss: boolean) {
    if (dismiss && appVersion) {
      try {
        const next = await api.updateSettings({ newsSeenVersion: appVersion });
        setSettings(next);
      } catch (error: unknown) {
        pushToast("error", errorMessage(error));
        return;
      }
    }
    setNewsClosed(true);
  }

  function changeSidebar(width: number) {
    widthRef.current = width;
    setSettings((current) => (current ? { ...current, sidebarWidth: width } : current));
  }

  function persistWidth(width: number) {
    void api.updateSettings({ sidebarWidth: width }).then(setSettings).catch(() => undefined);
  }

  function cycleTheme() {
    if (!settings) {
      return;
    }
    const index = THEME_ORDER.indexOf(settings.theme);
    const next = THEME_ORDER[(index + 1) % THEME_ORDER.length] ?? "system";
    void api
      .updateSettings({ theme: next })
      .then((saved) => {
        setSettings(saved);
        applyTheme(saved.theme);
      })
      .catch((error: unknown) => pushToast("error", errorMessage(error)));
  }

  if (bootError) {
    return (
      <div className="boot-error">
        <h1>GideonDB não abriu os dados locais</h1>
        <p>{bootError}</p>
      </div>
    );
  }

  if (!settings) {
    return (
      <div className="boot-skeleton" aria-hidden="true">
        <span className="skeleton tall" />
        <span className="skeleton tall" />
      </div>
    );
  }

  const themeLabel =
    settings.theme === "dark" ? "Tema escuro" : settings.theme === "light" ? "Tema claro" : "Tema do sistema";
  const ThemeIcon = settings.theme === "dark" ? Moon : settings.theme === "light" ? Sun : Monitor;
  const panelOpen = connectionsOpen;
  const currentQuery = queryMenu;
  const listed = LISTED_SHORTCUTS.map((item) => ({
    label: item.group,
    action: {
      id: item.id,
      label: item.label,
      shortcut: item.shortcut,
      disabled: item.unavailable
        || (item.needs === "query" && !currentQuery)
        || (item.needs === "result" && !currentQuery?.canExport),
      run: () => {
        if (item.id === "toggle-connections-alt") toggleConnections();
        else currentQuery?.runExtra?.(item.id);
      },
    },
  }));
  const bound = (id: string) => shortcutFor(id, overrides) || undefined;
  const editAction = (id: QueryMenuCommand, label: string) => ({
    id, label, shortcut: bound(id), disabled: !currentQuery, run: () => runQueryCommand(id),
  });
  const welcomeActions = [
    { id: "palette", label: "Mostrar todos os comandos", shortcut: shortcutFor("palette", overrides), run: () => setPaletteOpen(true) },
    { id: "open-sql-file", label: "Abrir o arquivo", shortcut: shortcutFor("open-sql-file", overrides), run: () => void openSqlFile() },
    { id: "open-folder", label: "Abrir a pasta", shortcut: shortcutFor("open-folder", overrides), run: () => void openFolder() },
    { id: "open-recent", label: "Abrir recente", shortcut: shortcutFor("open-recent", overrides), run: () => void openRecent() },
  ];
  const menus: MenuSections = {
    file: [
      { id: "new-query", label: "Nova consulta", shortcut: bound("new-query"), run: () => requestWorkbench("new-query") },
      { id: "new-connection", label: "Nova conexão", shortcut: bound("new-connection"), run: () => requestWorkbench("new-connection") },
      { id: "open-script", label: "Abrir script salvo", run: () => showSidebar("scripts", true) },
      { id: "open-sql-file", label: "Abrir arquivo SQL…", shortcut: bound("open-sql-file"), run: () => void openSqlFile() },
      null,
      { id: "save-script", label: "Salvar script…", shortcut: bound("save-script"), disabled: !currentQuery?.canSave, run: () => runQueryCommand("save-script") },
      { id: "export-result", label: "Exportar resultado…", disabled: !currentQuery?.canExport, run: () => runQueryCommand("export-result") },
      { id: "close-query", label: "Fechar aba", shortcut: bound("close-query"), disabled: !currentQuery?.canClose, run: () => runQueryCommand("close-query") },
      { id: "next-query", label: "Próxima consulta", shortcut: bound("next-query"), disabled: !currentQuery, run: () => runQueryCommand("next-query") },
      { id: "previous-query", label: "Consulta anterior", shortcut: bound("previous-query"), disabled: !currentQuery, run: () => runQueryCommand("previous-query") },
    ],
    edit: [
      editAction("undo", "Desfazer"), editAction("redo", "Refazer"), null,
      editAction("cut", "Recortar"), editAction("copy", "Copiar"), editAction("paste", "Colar"), null,
      editAction("find", "Localizar no editor"), editAction("replace", "Substituir no editor"),
      editAction("select-all", "Selecionar tudo no editor"),
    ],
    view: [
      { id: "palette", label: "Paleta de comandos…", shortcut: bound("palette"), run: () => setPaletteOpen(true) }, null,
      { id: "connections", label: panelOpen && sidebar === "connections" ? "Ocultar painel de conexões" : "Mostrar painel de conexões", shortcut: bound("toggle-connections"), run: toggleConnections },
      { id: "assistant", label: panelOpen && sidebar === "assistant" ? "Ocultar painel da Gideon" : "Mostrar painel da Gideon", run: () => showSidebar("assistant") },
      { id: "agent", label: panelOpen && sidebar === "agent" ? "Ocultar painel do agente" : "Mostrar painel do agente", run: () => showSidebar("agent") },
      { id: "results", label: currentQuery?.resultsOpen ? "Ocultar resultados" : "Mostrar resultados", shortcut: bound("toggle-results"), disabled: !currentQuery, run: () => runQueryCommand("toggle-results") },
      { id: "history", label: "Histórico de consultas", run: () => showSidebar("history") },
      { id: "favorites", label: "Favoritos", run: () => showSidebar("favorites") }, null,
      { id: "theme", label: "Alternar tema", run: cycleTheme },
      { id: "settings", label: "Configurações", run: () => showSidebar("settings") },
    ],
    help: [
      { id: "shortcuts", label: "Configurar atalhos de teclado", run: () => setShortcutsOpen(true) },
      { id: "updates", label: "Verificar atualizações…", disabled: !updates.enabled || updates.busy, run: () => {
        showSidebar("settings", true);
        void updates.checkForUpdate(true);
      } },
      { id: "about", label: "Sobre o GideonDB", run: () => {
        setHelp("about");
        void getVersion().then(setAppVersion).catch(() => undefined);
      } },
    ],
  };

  return (
    <div
      className={`shell${panelOpen ? " panel-open" : ""}`}
      style={{ gridTemplateColumns: panelOpen ? `var(--activity-width) ${settings.sidebarWidth}px minmax(0, 1fr)` : undefined }}
    >
      <TopMenu sections={menus} extra={listed} paletteOpen={paletteOpen} onPalette={setPaletteOpen}
        connectionsOpen={panelOpen} onConnections={toggleConnections}
        resultsOpen={currentQuery?.resultsOpen} onResults={() => runQueryCommand("toggle-results")} />
      <nav className="activity" aria-label="Principal">
        {NAV.map((item) => {
          const Icon = item.icon;
          const current = item.enabled && panelOpen && sidebar === item.id;
          return (
            <button
              key={item.id}
              type="button"
              className="activity-button"
              aria-current={current ? "page" : undefined}
              aria-expanded={current}
              disabled={!item.enabled}
              title={item.enabled ? item.label : `${item.label} · ${item.phase}`}
              aria-label={item.enabled ? item.label : `${item.label}, ${item.phase}`}
              onClick={() => showSidebar(item.id)}
            >
              <Icon size={17} aria-hidden="true" />
            </button>
          );
        })}
        <button type="button" className="activity-button activity-theme" title={themeLabel} aria-label={themeLabel} onClick={cycleTheme}>
          <ThemeIcon size={18} aria-hidden="true" />
        </button>
      </nav>
      {panelOpen ? (
        <aside className="side-panel">
          <div
            className="resizer"
            role="separator"
            aria-orientation="vertical"
            aria-label={`Redimensionar ${PANEL_TITLES[sidebar].toLowerCase()}`}
            tabIndex={0}
            onPointerDown={(event) => {
              const startX = event.clientX;
              const startWidth = settings.sidebarWidth;
              let latest = startWidth;
              function move(next: PointerEvent) {
                latest = Math.min(480, Math.max(220, startWidth + next.clientX - startX));
                changeSidebar(latest);
              }
              function up() {
                window.removeEventListener("pointermove", move);
                window.removeEventListener("pointerup", up);
                persistWidth(latest);
              }
              window.addEventListener("pointermove", move);
              window.addEventListener("pointerup", up);
            }}
          />
          <header className="panel-title">
            <span>{PANEL_TITLES[sidebar]}</span>
            <button
              type="button"
              className="panel-hide"
              aria-label={sidebar === "connections" ? "Ocultar conexões" : `Ocultar ${PANEL_TITLES[sidebar].toLowerCase()}`}
              title={sidebar === "connections" ? "Ocultar conexões (Ctrl+B)" : `Ocultar ${PANEL_TITLES[sidebar].toLowerCase()}`}
              onClick={() => setConnectionsOpen(false)}
            >
              <PanelLeftClose size={16} />
            </button>
          </header>
          {sidebar === "assistant" ? (
            <div className="panel-body">
              <AssistantPanel
                context={assistantContext}
                onOpenInEditor={openAssistantSuggestion}
                onApplySuggestion={requestAssistantEdit}
                onDropTab={setAssistantFocusTabId}
              />
            </div>
          ) : sidebar === "agent" ? (
            <div className="panel-body">
              <AgentPanel
                settings={settings}
                onChange={(next) => {
                  setSettings(next);
                  widthRef.current = next.sidebarWidth;
                }}
              />
            </div>
          ) : sidebar === "connections" ? (
            <div className="panel-body" ref={setCascadeNode} />
          ) : (
            <div className="panel-body">
              {sidebar === "history" ? (
                <HistoryView
                  onOpen={(entry) => {
                    if (!entry.connectionId) {
                      pushToast("error", "A conexão deste histórico não está mais salva.");
                      return;
                    }
                    setPendingSql({ connectionId: entry.connectionId, sql: entry.sql, token: Date.now(), database: entry.database });
                  }}
                />
              ) : null}
              {sidebar === "favorites" ? (
                <FavoritesView
                  onOpen={(connection) => setFocusId(connection.id)}
                  onOpenScript={(script) => {
                    if (!script.connectionId) {
                      pushToast("error", "A conexão desta consulta não está mais salva.");
                      return;
                    }
                    setPendingSql({
                      connectionId: script.connectionId,
                      sql: script.sql,
                      token: Date.now(),
                      scriptId: script.id,
                      scriptName: script.name,
                      favorite: true,
                      database: script.database,
                      filePath: script.filePath,
                      groupId: script.groupId,
                    });
                  }}
                />
              ) : null}
              {sidebar === "scripts" ? (
                <ScriptsView
                  onOpen={(script) => {
                    if (!script.connectionId) {
                      pushToast("error", "A conexão deste script não está mais salva.");
                      return;
                    }
                    setPendingSql({
                      connectionId: script.connectionId,
                      sql: script.sql,
                      token: Date.now(),
                      scriptId: script.id,
                      scriptName: script.name,
                      favorite: script.favorite,
                      database: script.database,
                      filePath: script.filePath,
                      groupId: script.groupId,
                    });
                  }}
                />
              ) : null}
              {sidebar === "settings" ? (
                <SettingsView
                  settings={settings}
                  updates={updates}
                  onChange={(next) => {
                    setSettings(next);
                    widthRef.current = next.sidebarWidth;
                    applyTheme(next.theme);
                  }}
                />
              ) : null}
            </div>
          )}
        </aside>
      ) : null}
      <main className="workspace">
        <div className="workspace-layer">
          <ConnectionsView
            settings={settings}
            onStatus={onStatus}
            cascadeNode={cascadeNode}
            visible
            pendingSql={pendingSql}
            onPendingConsumed={clearPendingSql}
            focusId={focusId}
            onFocusConsumed={() => setFocusId(null)}
            workbenchRequest={workbenchRequest}
            onWorkbenchConsumed={clearWorkbenchRequest}
            onQueryMenu={setQueryMenu}
            onOpenSqlFile={() => void openSqlFile()}
            onCommandPalette={() => setPaletteOpen(true)}
            welcomeActions={welcomeActions}
            resultsShortcut={shortcutFor("toggle-results", overrides)}
            nextQueryShortcut={shortcutFor("next-query", overrides)}
            previousQueryShortcut={shortcutFor("previous-query", overrides)}
            closeQueryShortcut={shortcutFor("close-query", overrides)}
            onAssistantContext={setAssistantContext}
            onAssistantTabDrop={setAssistantFocusTabId}
            assistantFocusTabId={assistantFocusTabId}
            onAssistantFocusConsumed={() => setAssistantFocusTabId(null)}
            assistantEditRequest={assistantEditRequest}
            onAssistantEditConsumed={() => setAssistantEditRequest(null)}
          />
        </div>
      </main>
      <footer className="statusbar">
        <span>GideonDB</span>
        {updates.state.phase === "available" ? (
          <button type="button" className="statusbar-update" onClick={() => void updates.installUpdate()}>
            <Download size={13} aria-hidden="true" />
            {updateStatus(updates.state)}
          </button>
        ) : updates.state.phase === "install-error" ? (
          <button type="button" className="statusbar-update" onClick={() => showSidebar("settings", true)}>
            Falha na atualização
          </button>
        ) : updates.state.phase === "downloading" || updates.state.phase === "installing" ? (
          <span role="status">{updateStatus(updates.state)}</span>
        ) : null}
        <span>{status}</span>
      </footer>
      {settings && !newsClosed && shouldShowNews(settings.newsSeenVersion, appVersion) ? (
        <WhatsNew version={appVersion ?? ""} onClose={(dismiss) => void closeNews(dismiss)} />
      ) : null}
      {folderFiles ? (
        <Dialog title="Arquivos SQL" onClose={() => setFolderFiles(null)}>
          <ul className="file-pick">
            {folderFiles.map((file) => (
              <li key={file.path}>
                <button type="button" onClick={() => {
                  setFolderFiles(null);
                  void openSqlPath(file.path).catch((error: unknown) => pushToast("error", errorMessage(error)));
                }}>{file.name}</button>
              </li>
            ))}
          </ul>
        </Dialog>
      ) : null}
      {recentOpen ? (
        <Dialog title="Arquivos recentes" onClose={() => setRecentOpen(false)}>
          <ul className="file-pick">
            {readRecentSql().map((file) => (
              <li key={file.path}>
                <button type="button" onClick={() => {
                  setRecentOpen(false);
                  void openSqlPath(file.path).catch((error: unknown) => pushToast("error", errorMessage(error)));
                }}>{file.name}</button>
              </li>
            ))}
          </ul>
        </Dialog>
      ) : null}
      {shortcutsOpen ? (
        <KeybindingsDialog
          overrides={overrides}
          onChange={(id, shortcut) => {
            const next = assignShortcut(overrides, id, shortcut);
            saveOverrides(next);
            setOverrides(next);
          }}
          onReset={() => { saveOverrides({}); setOverrides({}); }}
          onClose={() => setShortcutsOpen(false)}
        />
      ) : null}
      {help === "about" ? (
        <Dialog title="Sobre o GideonDB" onClose={() => setHelp(null)}>
          {appVersion ? <p>Versão {appVersion}</p> : null}
          <p>Cliente SQL desktop para PostgreSQL, Oracle, SQL Server e MySQL.</p>
        </Dialog>
      ) : null}
    </div>
  );
}
