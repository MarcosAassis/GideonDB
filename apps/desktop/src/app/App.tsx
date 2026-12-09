import type { AppSettings, ThemePreference } from "@gideondb/contracts";
import { Database, Download, FileCode2, History, Monitor, Moon, PanelLeftClose, Settings, Star, Sun } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { ConnectionsView } from "../features/connections/ConnectionsView";
import { FavoritesView } from "../features/favorites/FavoritesView";
import { HistoryView } from "../features/history/HistoryView";
import { ScriptsView } from "../features/scripts/ScriptsView";
import { SettingsView } from "../features/settings/SettingsView";
import { Mark } from "../shared/ui";
import { api, errorMessage } from "./api";
import { ToastProvider, useToast } from "./toast";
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

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && (event.key === "\\" || event.key.toLowerCase() === "b")) {
        event.preventDefault();
        if (sectionRef.current !== "connections") {
          setSection("connections");
          setConnectionsOpen(true);
          return;
        }
        setConnectionsOpen((open) => !open);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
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

  return (
    <div
      className={`shell${panelOpen ? " panel-open" : ""}`}
      style={{ gridTemplateColumns: panelOpen ? `48px ${settings.sidebarWidth}px minmax(0, 1fr)` : "48px minmax(0, 1fr)" }}
    >
      <nav className="activity" aria-label="Principal">
        <div className="activity-mark">
          <Mark size={22} />
        </div>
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
              <Icon size={20} aria-hidden="true" />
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
    </div>
  );
}
