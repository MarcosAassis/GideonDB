import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  AppPaths,
  AppSettings,
  AssistantAuthStatus,
  AssistantConversation,
  AssistantConversationSummary,
  AssistantEvent,
  AssistantLicenseStatus,
  AssistantRequest,
  AssistantRunResult,
  AssistantSnippet,
  AssistantStatus,
  InstallMcpResult,
  McpClient,
  McpClientStatus,
  CancelSqlInput,
  Catalog,
  ConnectInput,
  Connection,
  ConnectionGroup,
  ExecuteSqlInput,
  FetchPageInput,
  QueryHistoryEntry,
  QueryPage,
  SaveConnectionInput,
  SaveScriptInput,
  SavedScript,
  ScriptGroup,
  TableColumnsInput,
  TestConnectionInput,
  TestConnectionResult,
  UpdateSettingsInput,
} from "@gideondb/contracts";

export const api = {
  listGroups: () => invoke<ConnectionGroup[]>("list_groups"),
  createGroup: (name: string) => invoke<ConnectionGroup>("create_group", { name }),
  renameGroup: (id: string, name: string) => invoke<ConnectionGroup>("rename_group", { id, name }),
  deleteGroup: (id: string) => invoke<void>("delete_group", { id }),
  listConnections: () => invoke<Connection[]>("list_connections"),
  saveConnection: (input: SaveConnectionInput) => invoke<Connection>("save_connection", { input }),
  deleteConnection: (id: string) => invoke<void>("delete_connection", { id }),
  duplicateConnection: (id: string) => invoke<Connection>("duplicate_connection", { id }),
  testConnection: (input: TestConnectionInput) =>
    invoke<TestConnectionResult>("test_connection", { input }),
  connect: (request: ConnectInput) => invoke<TestConnectionResult>("connect_connection", { request }),
  disconnect: (id: string) => invoke<void>("disconnect_connection", { id }),
  activeSessions: () => invoke<string[]>("active_sessions"),
  getSettings: () => invoke<AppSettings>("get_settings"),
  updateSettings: (input: UpdateSettingsInput) => invoke<AppSettings>("update_settings", { input }),
  installMcp: (client: McpClient) => invoke<InstallMcpResult>("install_mcp", { client }),
  mcpClients: () => invoke<McpClientStatus[]>("mcp_clients"),
  removeMcp: (client: McpClient) => invoke<InstallMcpResult>("remove_mcp", { client }),
  appPaths: () => invoke<AppPaths>("app_paths"),
  pingDriverHost: () => invoke<boolean>("ping_driver_host"),
  assistantRun: (request: AssistantRequest) => invoke<AssistantRunResult>("assistant_run", { request }),
  assistantCancel: (requestId: string) => invoke<unknown>("assistant_cancel", { requestId }),
  assistantStatus: () => invoke<AssistantStatus>("assistant_status"),
  assistantAuthStatus: () => invoke<AssistantAuthStatus>("assistant_auth_status"),
  assistantLicenseStatus: () => invoke<AssistantLicenseStatus>("assistant_license_status"),
  onAssistantEvent: (handler: (event: AssistantEvent) => void): Promise<UnlistenFn> =>
    listen<AssistantEvent>("gideon-assistant-event", (event) => handler(event.payload)),
  readSqlFile: (path: string) => invoke<{ name: string; sql: string; path: string }>("read_sql_file", { path }),
  listSqlFiles: (directory: string) => invoke<{ name: string; path: string }[]>("list_sql_files", { directory }),
  writeSqlFile: (directory: string, fileName: string, sql: string) =>
    invoke<string>("write_sql_file", { directory, fileName, sql }),
  listScriptGroups: () => invoke<ScriptGroup[]>("list_script_groups"),
  createScriptGroup: (name: string) => invoke<ScriptGroup>("create_script_group", { name }),
  renameScriptGroup: (id: string, name: string) => invoke<void>("rename_script_group", { id, name }),
  deleteScriptGroup: (id: string) => invoke<void>("delete_script_group", { id }),
  setScriptGroup: (id: string, groupId: string | null) => invoke<void>("set_script_group", { id, groupId }),
  executeSql: (input: ExecuteSqlInput) => invoke<QueryPage>("execute_sql", { input }),
  fetchPage: (input: FetchPageInput) => invoke<QueryPage>("fetch_page", { input }),
  cancelSql: (input: CancelSqlInput) => invoke<void>("cancel_sql", { input }),
  listCatalog: (id: string) => invoke<Catalog>("list_catalog", { id }),
  listDatabaseCatalog: (id: string, database: string) =>
    invoke<Catalog>("list_database_catalog", { request: { id, database } }),
  listTableColumns: (request: TableColumnsInput) => invoke<string[]>("list_table_columns", { request }),
  listHistory: () => invoke<QueryHistoryEntry[]>("list_history"),
  clearHistory: () => invoke<void>("clear_history"),
  listAssistantConversations: () => invoke<AssistantConversationSummary[]>("list_assistant_conversations"),
  getAssistantConversation: (id: string) => invoke<AssistantConversation | null>("get_assistant_conversation", { id }),
  saveAssistantConversation: (input: { id?: string | null; title: string; messages: AssistantConversation["messages"]; temporary?: boolean }) =>
    invoke<AssistantConversationSummary>("save_assistant_conversation", { input }),
  deleteAssistantConversation: (id: string) => invoke<void>("delete_assistant_conversation", { id }),
  listAssistantSnippets: () => invoke<AssistantSnippet[]>("list_assistant_snippets"),
  saveAssistantSnippet: (input: { title: string; content: string; conversationId?: string | null }) =>
    invoke<AssistantSnippet>("save_assistant_snippet", { input }),
  deleteAssistantSnippet: (id: string) => invoke<void>("delete_assistant_snippet", { id }),
  listFavorites: () => invoke<string[]>("list_favorites"),
  setFavorite: (connectionId: string, favorite: boolean) =>
    invoke<void>("set_favorite", { request: { connectionId, favorite } }),
  listScripts: () => invoke<SavedScript[]>("list_scripts"),
  saveScript: (input: SaveScriptInput) => invoke<SavedScript>("save_script", { input }),
  setScriptFavorite: (id: string, favorite: boolean) => invoke<void>("set_script_favorite", { id, favorite }),
  deleteScript: (id: string) => invoke<void>("delete_script", { id }),
  writeExportFile: (path: string, contentsBase64: string) =>
    invoke<void>("write_export_file", { path, contentsBase64 }),
};

export function errorMessage(error: unknown): string {
  if (typeof error === "string" && error.trim()) {
    return error;
  }
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }
  return "Não foi possível concluir a operação.";
}
