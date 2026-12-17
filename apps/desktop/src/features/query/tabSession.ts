import type { Connection } from "@gideondb/contracts";

const SESSION_KEY = "gideondb-open-tabs";
const ENGINES = new Set<Connection["engine"]>(["postgres", "oracle", "sqlserver", "mysql"]);

export type QueryPane = "primary" | "secondary";

export interface StoredTab {
  id: string;
  title: string;
  sql: string;
  connectionId: string;
  engine: Connection["engine"];
  database: string | null;
  scriptId: string | null;
  scriptName: string | null;
  favorite: boolean;
  filePath: string | null;
  groupId: string | null;
  plain: boolean;
  pane: QueryPane;
}

export interface StoredSplit {
  axis: "row" | "column";
  secondaryFirst: boolean;
  ratio: number;
  secondaryId: string;
}

export interface TabSession {
  tabs: StoredTab[];
  activeId: string;
  split: StoredSplit | null;
}

export function readTabSession(): TabSession | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (raw == null) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    const record = parsed as { tabs?: unknown; activeId?: unknown };
    if (!Array.isArray(record.tabs)) return null;
    const tabs = record.tabs.flatMap((item) => {
      const tab = storedTab(item);
      return tab ? [tab] : [];
    });
    const activeId = typeof record.activeId === "string" ? record.activeId : "";
    return { tabs, activeId, split: storedSplit(record) };
  } catch {
    return null;
  }
}

export function writeTabSession(tabs: StoredTab[], activeId: string, split: StoredSplit | null = null) {
  try {
    const payload = JSON.stringify({ tabs, activeId, split });
    if (payload.length > 4_000_000) return;
    localStorage.setItem(SESSION_KEY, payload);
  } catch {
    // A cota do navegador não pode impedir a consulta aberta.
  }
}

function storedTab(value: unknown): StoredTab | null {
  if (!value || typeof value !== "object") return null;
  const tab = value as Record<string, unknown>;
  if (typeof tab.id !== "string" || !tab.id) return null;
  if (typeof tab.sql !== "string" || tab.sql.length > 1_000_000) return null;
  if (typeof tab.connectionId !== "string" || !tab.connectionId) return null;
  if (typeof tab.engine !== "string" || !ENGINES.has(tab.engine as Connection["engine"])) return null;
  return {
    id: tab.id,
    title: typeof tab.title === "string" && tab.title.trim() ? tab.title.slice(0, 200) : "Consulta",
    sql: tab.sql,
    connectionId: tab.connectionId,
    engine: tab.engine as Connection["engine"],
    database: typeof tab.database === "string" ? tab.database : null,
    scriptId: typeof tab.scriptId === "string" ? tab.scriptId : null,
    scriptName: typeof tab.scriptName === "string" ? tab.scriptName : null,
    favorite: tab.favorite === true,
    filePath: typeof tab.filePath === "string" ? tab.filePath : null,
    groupId: typeof tab.groupId === "string" ? tab.groupId : null,
    plain: tab.plain === true,
    pane: tab.pane === "secondary" ? "secondary" : "primary",
  };
}

function storedSplit(record: object): StoredSplit | null {
  const split = "split" in record ? record.split : null;
  if (!split || typeof split !== "object") return null;
  const value = split as Record<string, unknown>;
  const ratio = typeof value.ratio === "number" ? value.ratio : 0.5;
  if ((value.axis !== "row" && value.axis !== "column") || typeof value.secondaryId !== "string" || !value.secondaryId) return null;
  return {
    axis: value.axis,
    secondaryFirst: value.secondaryFirst === true,
    ratio: Math.min(0.8, Math.max(0.2, ratio)),
    secondaryId: value.secondaryId,
  };
}
