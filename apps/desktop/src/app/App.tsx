import type { AppSettings, ThemePreference } from "@gideondb/contracts";
import { getVersion } from "@tauri-apps/api/app";
import { Database, Download, FileCode2, History, Monitor, Moon, PanelLeftClose, Settings, Star, Sun } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { ConnectionsView } from "../features/connections/ConnectionsView";
import { FavoritesView } from "../features/favorites/FavoritesView";
import { HistoryView } from "../features/history/HistoryView";
import { ScriptsView } from "../features/scripts/ScriptsView";
import { SettingsView } from "../features/settings/SettingsView";
import { Dialog } from "../shared/ui";
import { api, errorMessage } from "./api";
import type { MenuSections, QueryMenuCommand, QueryMenuState, WorkbenchRequest } from "./menuCommands";
import { ToastProvider, useToast } from "./toast";
import { TopMenu } from "./TopMenu";
import { updateStatus, useAppUpdate } from "./updates";

type Section = "connections" | "history" | "favorites" | "scripts" | "settings";

interface PendingSql {
  connectionId: string;
  sql: string;
  token: number;
  scriptId?: string | null;
  scriptName?: string | null;
  favorite?: boolean;
  database?: string | null;
}

const NAV = [
  { id: "connections" as const, label: "Conexões", icon: Database, enabled: true, phase: "" },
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
  const [section, setSection] = useState<Section>("connections");
  const [connectionsOpen, setConnectionsOpen] = useState(true);
  const [cascadeNode, setCascadeNode] = useState<HTMLDivElement | null>(null);
  const [pendingSql, setPendingSql] = useState<PendingSql | null>(null);
  const [workbenchRequest, setWorkbenchRequest] = useState<WorkbenchRequest | null>(null);
  const [queryMenu, setQueryMenu] = useState<QueryMenuState | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [help, setHelp] = useState<"shortcuts" | "about" | null>(null);
  const [appVersion, setAppVersion] = useState<string>();
  const [focusId, setFocusId] = useState<string | null>(null);
  const [status, setStatus] = useState("Nenhuma conexão ativa");
  const widthRef = useRef(settings?.sidebarWidth ?? 300);
  const sectionRef = useRef<Section>("connections");
  sectionRef.current = section;

  useEffect(() => {
    void api
      .getSettings()
      .then((next) => {
        setSettings(next);
        widthRef.current = next.sidebarWidth;
        applyTheme(next.theme);
      })
      .catch((error: unknown) => setBootError(errorMessage(error)));
  }, []);

  const onStatus = useCallback((text: string) => setStatus(text), []);

  const toggleConnections = useCallback(() => {
    if (sectionRef.current !== "connections") {
      setSection("connections");
      setConnectionsOpen(true);
    } else {
      setConnectionsOpen((open) => !open);
    }
  }, []);

  const requestWorkbench = useCallback((kind: WorkbenchRequest["kind"]) => {
    setSection("connections");
    setWorkbenchRequest({ kind });
  }, []);

  const clearWorkbenchRequest = useCallback(() => setWorkbenchRequest(null), []);
  const runQueryCommand = (command: QueryMenuCommand) => queryMenu?.run(command);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.defaultPrevented || event.repeat || !(event.ctrlKey || event.metaKey) || event.altKey || document.querySelector("[aria-modal=true]")) return;
      const key = event.key.toLowerCase();
      const action = event.shiftKey
        ? key === "p" ? () => setPaletteOpen(true) : null
        : key === "b" || key === "\\" ? toggleConnections
        : key === "n" ? () => requestWorkbench("new-connection")
        : key === "s" && queryMenu?.canSave ? () => queryMenu.run("save-script")
        : null;
      if (!action) return;
      event.preventDefault();
      action();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [queryMenu, requestWorkbench, toggleConnections]);
  const clearPendingSql = useCallback(() => setPendingSql(null), []);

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
  const panelOpen = connectionsOpen && section === "connections";
  const currentQuery = section === "connections" ? queryMenu : null;
  const editAction = (id: QueryMenuCommand, label: string, shortcut: string) => ({
    id, label, shortcut, disabled: !currentQuery, run: () => runQueryCommand(id),
  });
  const menus: MenuSections = {
    file: [
      { id: "new-query", label: "Nova consulta", run: () => requestWorkbench("new-query") },
      { id: "new-connection", label: "Nova conexão", shortcut: "Ctrl+N", run: () => requestWorkbench("new-connection") },
      { id: "open-script", label: "Abrir script salvo", run: () => setSection("scripts") },
      null,
      { id: "save-script", label: "Salvar script…", shortcut: "Ctrl+S", disabled: !currentQuery?.canSave, run: () => runQueryCommand("save-script") },
      { id: "export-result", label: "Exportar resultado…", disabled: !currentQuery?.canExport, run: () => runQueryCommand("export-result") },
      { id: "close-query", label: "Fechar aba", disabled: !currentQuery?.canClose, run: () => runQueryCommand("close-query") },
    ],
    edit: [
      editAction("undo", "Desfazer", "Ctrl+Z"), editAction("redo", "Refazer", "Ctrl+Y"), null,
      editAction("cut", "Recortar", "Ctrl+X"), editAction("copy", "Copiar", "Ctrl+C"), editAction("paste", "Colar", "Ctrl+V"), null,
      editAction("find", "Localizar no editor", "Ctrl+F"), editAction("replace", "Substituir no editor", "Ctrl+H"),
      editAction("select-all", "Selecionar tudo no editor", "Ctrl+A"),
    ],
    view: [
      { id: "palette", label: "Paleta de comandos…", shortcut: "Ctrl+Shift+P", run: () => setPaletteOpen(true) }, null,
      { id: "connections", label: panelOpen ? "Ocultar painel de conexões" : "Mostrar painel de conexões", shortcut: "Ctrl+B", run: toggleConnections },
      { id: "results", label: currentQuery?.resultsOpen ? "Ocultar resultados" : "Mostrar resultados", shortcut: "Ctrl+R", disabled: !currentQuery, run: () => runQueryCommand("toggle-results") },
      { id: "history", label: "Histórico de consultas", run: () => setSection("history") },
      { id: "favorites", label: "Favoritos", run: () => setSection("favorites") }, null,
      { id: "theme", label: "Alternar tema", run: cycleTheme },
      { id: "settings", label: "Configurações", run: () => setSection("settings") },
    ],
    help: [
      { id: "shortcuts", label: "Atalhos de teclado", run: () => setHelp("shortcuts") },
      { id: "updates", label: "Verificar atualizações…", disabled: !updates.enabled || updates.busy, run: () => {
        setSection("settings");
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
      <TopMenu sections={menus} paletteOpen={paletteOpen} onPalette={setPaletteOpen}
        connectionsOpen={panelOpen} onConnections={toggleConnections}
        resultsOpen={currentQuery?.resultsOpen} onResults={() => runQueryCommand("toggle-results")} />
      <nav className="activity" aria-label="Principal">
        {NAV.map((item) => {
          const Icon = item.icon;
          const current =
            item.id === "connections" ? panelOpen : item.enabled && section === item.id;
          return (
            <button
              key={item.id}
              type="button"
              className="activity-button"
              aria-current={current ? "page" : undefined}
              aria-expanded={item.id === "connections" ? panelOpen : undefined}
              disabled={!item.enabled}
              title={item.enabled ? item.label : `${item.label} · ${item.phase}`}
              aria-label={item.enabled ? item.label : `${item.label}, ${item.phase}`}
              onClick={() => {
                if (item.id === "connections") {
                  if (section === "connections") {
                    setConnectionsOpen((open) => !open);
                    return;
                  }
                  setSection("connections");
                  setConnectionsOpen(true);
                  return;
                }
                if (item.id === "history" || item.id === "settings" || item.id === "favorites" || item.id === "scripts") {
                  setSection(item.id);
                }
              }}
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
            aria-label="Redimensionar conexões"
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
            <span>Conexões</span>
            <button
              type="button"
              className="panel-hide"
              aria-label="Ocultar conexões"
              title="Ocultar conexões (Ctrl+B)"
              onClick={() => setConnectionsOpen(false)}
            >
              <PanelLeftClose size={16} />
            </button>
          </header>
          <div className="panel-body" ref={setCascadeNode} />
        </aside>
      ) : null}
      <main className="workspace">
        <div className={`workspace-layer${section === "connections" ? "" : " is-hidden"}`}>
          <ConnectionsView
            settings={settings}
            onStatus={onStatus}
            cascadeNode={cascadeNode}
            visible={section === "connections"}
            pendingSql={pendingSql}
            onPendingConsumed={clearPendingSql}
            focusId={focusId}
            onFocusConsumed={() => setFocusId(null)}
            workbenchRequest={workbenchRequest}
            onWorkbenchConsumed={clearWorkbenchRequest}
            onQueryMenu={setQueryMenu}
          />
        </div>
        {section === "history" ? (
          <HistoryView
            onOpen={(entry) => {
              if (!entry.connectionId) {
                pushToast("error", "A conexão deste histórico não está mais salva.");
                return;
              }
              setPendingSql({ connectionId: entry.connectionId, sql: entry.sql, token: Date.now(), database: entry.database });
              setConnectionsOpen(true);
              setSection("connections");
            }}
          />
        ) : section === "favorites" ? (
          <FavoritesView
            onOpen={(connection) => {
              setFocusId(connection.id);
              setConnectionsOpen(true);
              setSection("connections");
            }}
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
              });
              setConnectionsOpen(true);
              setSection("connections");
            }}
          />
        ) : section === "scripts" ? (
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
              });
              setConnectionsOpen(true);
              setSection("connections");
            }}
          />
        ) : section === "settings" ? (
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
      </main>
      <footer className="statusbar">
        <span>GideonDB</span>
        {updates.state.phase === "available" ? (
          <button type="button" className="statusbar-update" onClick={() => void updates.installUpdate()}>
            <Download size={13} aria-hidden="true" />
            {updateStatus(updates.state)}
          </button>
        ) : updates.state.phase === "install-error" ? (
          <button type="button" className="statusbar-update" onClick={() => setSection("settings")}>
            Falha na atualização
          </button>
        ) : updates.state.phase === "downloading" || updates.state.phase === "installing" ? (
          <span role="status">{updateStatus(updates.state)}</span>
        ) : null}
        <span>{status}</span>
      </footer>
      {help === "shortcuts" ? (
        <Dialog title="Atalhos de teclado" onClose={() => setHelp(null)}>
          <dl className="menu-shortcuts">
            {Object.values(menus).flat().filter((action) => action?.shortcut).map((action) => action && (
              <div key={action.id}><dt>{action.label.replace(/…$/, "")}</dt><dd><kbd>{action.shortcut}</kbd></dd></div>
            ))}
            <div><dt>Executar consulta</dt><dd><kbd>F5</kbd> ou <kbd>Ctrl+Enter</kbd></dd></div>
          </dl>
        </Dialog>
      ) : help === "about" ? (
        <Dialog title="Sobre o GideonDB" onClose={() => setHelp(null)}>
          {appVersion ? <p>Versão {appVersion}</p> : null}
          <p>Cliente SQL desktop para PostgreSQL, Oracle, SQL Server e MySQL.</p>
        </Dialog>
      ) : null}
    </div>
  );
}
