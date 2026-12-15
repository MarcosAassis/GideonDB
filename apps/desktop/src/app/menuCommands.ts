export type SqlEditCommand = "undo" | "redo" | "cut" | "copy" | "paste" | "select-all" | "find" | "replace";
export type QueryMenuCommand = SqlEditCommand | "save-script" | "close-query" | "next-query" | "previous-query" | "toggle-results" | "export-result";
export type WorkbenchRequest =
  | { kind: "new-query" | "new-connection" }
  | { kind: "open-sql"; sql: string; name: string; path: string };

export interface QueryMenuState {
  canSave: boolean;
  canClose: boolean;
  canExport: boolean;
  resultsOpen: boolean;
  run: (command: QueryMenuCommand) => void;
  runExtra?: (id: string) => void;
}

export type MenuId = "file" | "edit" | "view" | "help";
export interface MenuAction {
  id: string;
  label: string;
  shortcut?: string;
  disabled?: boolean;
  run: () => void;
}
export type MenuSections = Record<MenuId, (MenuAction | null)[]>;
