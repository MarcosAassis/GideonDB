import type { Engine } from "./index.js";

export type AssistantMessageRole = "user" | "assistant" | "tool";

export type AssistantReasoningEffort = "low" | "medium" | "high" | "xhigh" | "max";

export type AssistantProvider = "codex" | "claude";

export interface AssistantMessage {
  id?: string;
  role: AssistantMessageRole;
  content: string;
}

export interface AssistantConversationSummary {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
  temporary: boolean;
  expiresAt: string | null;
}

export interface AssistantConversation extends AssistantConversationSummary {
  messages: AssistantMessage[];
}

export interface AssistantSnippet {
  id: string;
  title: string;
  content: string;
  conversationId: string | null;
  createdAt: string;
}

export interface SaveAssistantConversationInput {
  id?: string | null;
  title: string;
  messages: AssistantMessage[];
  temporary?: boolean;
}

export interface SaveAssistantSnippetInput {
  title: string;
  content: string;
  conversationId?: string | null;
}

export interface AssistantContextFile {
  name: string;
  content: string;
}

export interface AssistantResultSummary {
  columns: string[];
  preview: Array<Array<string | null>>;
  rowCount: number | null;
  durationMs: number | null;
  truncated: boolean;
}

/** Contexto seguro e escolhido pelo usuário; não inclui host, usuário ou senha. */
export interface AssistantContext {
  tabId?: string | null;
  tabTitle?: string | null;
  connectionId?: string | null;
  connectionName?: string | null;
  engine?: Engine | null;
  database?: string | null;
  sql?: string | null;
  selectedSql?: string | null;
  errorMessage?: string | null;
  result?: AssistantResultSummary | null;
  files?: AssistantContextFile[];
}

export interface AssistantRequest {
  requestId: string;
  messages: AssistantMessage[];
  context?: AssistantContext;
  /** Sem provedor informado, o pedido usa o Codex. */
  provider?: AssistantProvider;
  model: string;
  effort: AssistantReasoningEffort;
}

export type AssistantToolName =
  | "list_connections"
  | "list_schemas"
  | "list_tables"
  | "list_columns"
  | "read_query"
  | "explain_query";

export type AssistantToolCategory = "metadata" | "read_query" | "query_plan";

export interface AssistantToolPolicyEntry {
  name: AssistantToolName;
  category: AssistantToolCategory;
  readOnly: true;
  requiresGrantedConnection: boolean;
}

/** Matriz da primeira versão. A lista é deliberadamente menor que a capacidade do banco. */
export const ASSISTANT_TOOL_POLICY: readonly AssistantToolPolicyEntry[] = [
  { name: "list_connections", category: "metadata", readOnly: true, requiresGrantedConnection: false },
  { name: "list_schemas", category: "metadata", readOnly: true, requiresGrantedConnection: true },
  { name: "list_tables", category: "metadata", readOnly: true, requiresGrantedConnection: true },
  { name: "list_columns", category: "metadata", readOnly: true, requiresGrantedConnection: true },
  { name: "read_query", category: "read_query", readOnly: true, requiresGrantedConnection: true },
  { name: "explain_query", category: "query_plan", readOnly: true, requiresGrantedConnection: true },
];

export type AssistantTruncationReason = "context" | "files" | "rows" | "output";

export interface AssistantToolCall {
  id: string;
  name: AssistantToolName;
  arguments: Record<string, unknown>;
}

export interface AssistantToolResult {
  callId: string;
  name: AssistantToolName;
  text: string;
  isError: boolean;
  truncated: boolean;
  truncationReason?: AssistantTruncationReason;
  shownRows?: number;
  totalRows?: number | null;
}

export type AssistantErrorCode =
  | "INVALID_REQUEST"
  | "NOT_AUTHENTICATED"
  | "NOT_AUTHORIZED"
  | "TOOL_REJECTED"
  | "TIMEOUT"
  | "CANCELLED"
  | "PROCESS_EXITED"
  | "OUTPUT_LIMIT"
  | "INTERNAL";

export interface AssistantError {
  code: AssistantErrorCode;
  message: string;
  retryable: boolean;
}

export type AssistantEvent =
  | { type: "session_started"; requestId: string }
  | { type: "text_delta"; requestId: string; text: string }
  | { type: "tool_started"; requestId: string; call: AssistantToolCall }
  | { type: "tool_finished"; requestId: string; result: AssistantToolResult }
  | { type: "completed"; requestId: string; answer: string; suggestions: AssistantSqlSuggestion[] }
  | { type: "failed"; requestId: string; error: AssistantError }
  | { type: "cancelled"; requestId: string };

export interface AssistantRunResult {
  answer: string;
  events: AssistantEvent[];
}

export type AssistantSessionStatus = "idle" | "starting" | "running" | "cancelling" | "completed" | "failed" | "cancelled";

export interface AssistantStatus {
  requestId: string | null;
  state: AssistantSessionStatus;
  activeTool: AssistantToolName | null;
}

export interface AssistantModelOption {
  id: string;
  label: string;
  description: string;
  /** Vazio quando o modelo não permite ajustar o esforço. */
  efforts: AssistantReasoningEffort[];
}

export interface AssistantProviderStatus {
  id: AssistantProvider;
  name: string;
  available: boolean;
  loggedIn: boolean;
  message: string;
  models: AssistantModelOption[];
}

export interface AssistantAuthStatus {
  available: boolean;
  loggedIn: boolean;
  message: string;
  providers: AssistantProviderStatus[];
}

export interface AssistantLicenseStatus {
  licensed: boolean;
  message: string;
}

export type AssistantSqlSuggestionKind = "query" | "explain";

/** Sugestões nunca autorizam execução automática; a UI só pode abrir o texto no editor. */
export interface AssistantSqlSuggestion {
  id: string;
  title: string;
  sql: string;
  kind: AssistantSqlSuggestionKind;
  tabId: string | null;
  sourceSql: string | null;
  sourceSelectedSql: string | null;
  connectionId: string | null;
  database: string | null;
  engine: Engine | null;
  reviewRequired: true;
  openInEditor: true;
}

export type AssistantEditMode = "replace_tab" | "replace_selection";

export interface AssistantEditRequest {
  suggestion: AssistantSqlSuggestion;
  mode: AssistantEditMode;
  token: number;
}

export const ASSISTANT_TAB_DND_TYPE = "application/x-gideondb-assistant-tab";

export const ASSISTANT_LIMITS = {
  maxMessages: 16,
  maxMessageChars: 30_000,
  maxContextChars: 500_000,
  maxContextFiles: 40,
  maxContextFileChars: 20_000,
  maxSqlChars: 100_000,
  maxToolCalls: 40,
  maxToolOutputChars: 120_000,
  maxResultRows: 10_000,
  requestTimeoutMs: 180_000,
  toolTimeoutMs: 60_000,
} as const;

/** Campos que não entram no contexto do modelo, mesmo que apareçam em um objeto de origem. */
export const ASSISTANT_REDACTED_KEY_PARTS = [
  "host",
  "hostname",
  "port",
  "username",
  "password",
  "secret",
  "token",
  "apikey",
  "connectionstring",
  "dsn",
  "credential",
] as const;
