import type {
  AssistantAuthStatus,
  AssistantContext,
  AssistantConversation,
  AssistantConversationSummary,
  AssistantEditMode,
  AssistantEvent,
  AssistantLicenseStatus,
  AssistantMessage,
  AssistantProvider,
  AssistantReasoningEffort,
  AssistantSqlSuggestion,
  AssistantSnippet,
  AssistantToolName,
} from "@gideondb/contracts";
import { ASSISTANT_TAB_DND_TYPE } from "@gideondb/contracts";
import { ArrowLeft, Bookmark, Bot, ChevronDown, History as HistoryIcon, MessageCircle, RefreshCw, RotateCcw, Save, Send, Sparkles, Square, Trash2, Zap } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type DragEvent as ReactDragEvent } from "react";
import { api, errorMessage } from "../../app/api";
import { Banner, Button } from "../../shared/ui";

interface AssistantPanelProps {
  context: AssistantContext | null;
  onOpenInEditor: (suggestion: AssistantSqlSuggestion) => void;
  onApplySuggestion: (suggestion: AssistantSqlSuggestion, mode: AssistantEditMode) => void;
  onDropTab: (tabId: string) => void;
}

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  events?: AssistantEvent[];
  context?: AssistantContext | null;
}

const DEFAULT_MODEL = "auto";
const MODEL_STORAGE_KEY = "gideondb-assistant-model";
const PROVIDER_STORAGE_KEY = "gideondb-assistant-provider";
const EFFORT_STORAGE_KEY = "gideondb-assistant-effort";
const CUSTOM_MODEL_VALUE = "__custom__";

const PROVIDER_NAMES: Record<AssistantProvider, string> = { codex: "ChatGPT", claude: "Claude" };
/** Intervalo mínimo entre buscas automáticas ao voltar para a janela. */
const AUTH_REFRESH_INTERVAL_MS = 30_000;

const EFFORT_OPTIONS: ReadonlyArray<{ value: AssistantReasoningEffort; label: string }> = [
  { value: "low", label: "Leve" },
  { value: "medium", label: "Médio" },
  { value: "high", label: "Alto" },
  { value: "xhigh", label: "Extra Alto" },
  { value: "max", label: "Max" },
];

const TOOL_LABELS: Record<AssistantToolName, string> = {
  list_connections: "Listando conexões liberadas",
  list_schemas: "Lendo schemas",
  list_tables: "Lendo tabelas",
  list_columns: "Lendo colunas",
  read_query: "Consultando dados em modo leitura",
  explain_query: "Montando plano de consulta",
};

function requestContext(source: AssistantContext | null): AssistantContext | undefined {
  if (!source) return undefined;
  return {
    tabId: source.tabId,
    tabTitle: source.tabTitle,
    connectionId: source.connectionId,
    connectionName: source.connectionName,
    engine: source.engine,
    database: source.database,
    sql: source.sql,
    selectedSql: source.selectedSql,
    errorMessage: source.errorMessage,
    result: source.result,
  };
}

function storedModel(): string {
  try {
    return localStorage.getItem(MODEL_STORAGE_KEY)?.trim() || DEFAULT_MODEL;
  } catch {
    return DEFAULT_MODEL;
  }
}

function saveModel(value: string): void {
  try {
    localStorage.setItem(MODEL_STORAGE_KEY, value);
  } catch {
    // A sessão sem armazenamento disponível continua funcionando normalmente.
  }
}

function storedProvider(): AssistantProvider {
  try {
    return localStorage.getItem(PROVIDER_STORAGE_KEY) === "claude" ? "claude" : "codex";
  } catch {
    return "codex";
  }
}

function saveProvider(value: AssistantProvider): void {
  try {
    localStorage.setItem(PROVIDER_STORAGE_KEY, value);
  } catch {
    // A sessão sem armazenamento disponível continua funcionando normalmente.
  }
}

function storedEffort(): AssistantReasoningEffort {
  try {
    const value = localStorage.getItem(EFFORT_STORAGE_KEY);
    return EFFORT_OPTIONS.some((option) => option.value === value) ? value as AssistantReasoningEffort : "low";
  } catch {
    return "low";
  }
}

function saveEffort(value: AssistantReasoningEffort): void {
  try {
    localStorage.setItem(EFFORT_STORAGE_KEY, value);
  } catch {
    // A sessão sem armazenamento disponível continua funcionando normalmente.
  }
}

function sqlBlocks(text: string): string[] {
  return [...text.matchAll(/```(?:sql|postgresql|mysql|oracle|tsql)?\s*([\s\S]*?)```/gi)]
    .map((match) => match[1]?.trim() ?? "")
    .filter(Boolean);
}

function suggestionFor(sql: string, context: AssistantContext | null): AssistantSqlSuggestion {
  return {
    id: `assistant-${crypto.randomUUID()}`,
    title: "SQL sugerido pela Gideon",
    sql,
    kind: /^explain\b/i.test(sql) ? "explain" : "query",
    tabId: context?.tabId ?? null,
    sourceSql: context?.sql ?? null,
    sourceSelectedSql: context?.selectedSql ?? null,
    connectionId: context?.connectionId ?? null,
    database: context?.database ?? null,
    engine: context?.engine ?? null,
    reviewRequired: true,
    openInEditor: true,
  };
}

export function AssistantPanel({ context, onOpenInEditor, onApplySuggestion, onDropTab }: AssistantPanelProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [savedProvider, setProvider] = useState(storedProvider);
  const [savedModel, setModel] = useState(storedModel);
  const [savedEffort, setEffort] = useState<AssistantReasoningEffort>(storedEffort);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [auth, setAuth] = useState<AssistantAuthStatus | null>(null);
  const [license, setLicense] = useState<AssistantLicenseStatus | null>(null);
  const [licenseError, setLicenseError] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState(false);
  const [running, setRunning] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [streaming, setStreaming] = useState<{ content: string; events: AssistantEvent[] } | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [conversationTemporary, setConversationTemporary] = useState(true);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [requestId, setRequestId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const messagesRef = useRef<HTMLDivElement>(null);
  const modelPickerRef = useRef<HTMLDivElement>(null);
  const cancelRequestedRef = useRef(false);

  const lastAuthRefreshRef = useRef(0);

  const refreshAuth = useCallback(async () => {
    lastAuthRefreshRef.current = Date.now();
    setAuthLoading(true);
    try {
      const status = await api.assistantAuthStatus();
      setAuth(status);
    } catch (reason) {
      setAuth({ available: false, loggedIn: false, message: errorMessage(reason), providers: [] });
    } finally {
      setAuthLoading(false);
    }
  }, []);

  useEffect(() => {
    void api.assistantLicenseStatus()
      .then(setLicense)
      .catch((reason) => {
        setLicenseError(errorMessage(reason));
        setLicense({ licensed: false, message: "A GideonAssistent estará disponível em breve para esta instalação." });
      });
  }, []);

  useEffect(() => {
    if (!license?.licensed) return undefined;
    void refreshAuth();
    // Um login feito fora do GideonDB aparece ao voltar para a janela.
    const refreshOnFocus = () => {
      if (Date.now() - lastAuthRefreshRef.current >= AUTH_REFRESH_INTERVAL_MS) void refreshAuth();
    };
    window.addEventListener("focus", refreshOnFocus);
    return () => window.removeEventListener("focus", refreshOnFocus);
  }, [license?.licensed, refreshAuth]);

  useEffect(() => {
    const node = messagesRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [messages, running]);

  useEffect(() => {
    if (!modelPickerOpen) return undefined;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setModelPickerOpen(false);
    };
    const closeOnOutsideClick = (event: PointerEvent) => {
      if (!modelPickerRef.current?.contains(event.target as Node)) setModelPickerOpen(false);
    };
    window.addEventListener("keydown", closeOnEscape);
    // Na fase de captura, o clique fecha mesmo onde a propagação é interrompida (editor, grade).
    window.addEventListener("pointerdown", closeOnOutsideClick, true);
    return () => {
      window.removeEventListener("keydown", closeOnEscape);
      window.removeEventListener("pointerdown", closeOnOutsideClick, true);
    };
  }, [modelPickerOpen]);

  const connectedProviders = auth?.providers.filter((item) => item.loggedIn) ?? [];
  // Se o serviço salvo não está conectado, usa o primeiro disponível no modo automático.
  const fallbackProvider = connectedProviders.some((item) => item.id === savedProvider) ? undefined : connectedProviders[0];
  const provider = fallbackProvider?.id ?? savedProvider;
  const model = fallbackProvider ? DEFAULT_MODEL : savedModel;
  const providerName = PROVIDER_NAMES[provider];
  const selectedModelOption = connectedProviders.find((item) => item.id === provider)?.models.find((item) => item.id === model);
  const customModel = model !== DEFAULT_MODEL && !selectedModelOption;
  const modelSelectValue = `${provider}:${customModel ? CUSTOM_MODEL_VALUE : model}`;
  const modelLabel = model === DEFAULT_MODEL
    ? `${providerName} automático`
    : selectedModelOption?.label ?? (model.trim() || "Modelo personalizado");
  const effortOptions = selectedModelOption
    ? EFFORT_OPTIONS.filter((option) => selectedModelOption.efforts.includes(option.value))
    : EFFORT_OPTIONS;
  // Um nível que o modelo não oferece cai para o nível disponível logo abaixo.
  const savedEffortRank = EFFORT_OPTIONS.findIndex((option) => option.value === savedEffort);
  const effortIndex = Math.max(0, effortOptions.filter((option) => EFFORT_OPTIONS.indexOf(option) <= savedEffortRank).length - 1);
  const effort = effortOptions[effortIndex]?.value ?? "low";
  const effortLabel = effortOptions[effortIndex]?.label;

  function chooseModel(nextProvider: AssistantProvider, nextModel: string) {
    setProvider(nextProvider);
    setModel(nextModel);
    saveProvider(nextProvider);
    saveModel(nextModel);
  }

  if (license && !license.licensed) {
    return (
      <div className="assistant-panel">
        <div className="assistant-intro">
          <div className="assistant-mark"><Sparkles size={16} aria-hidden="true" /></div>
          <div>
            <strong>Gideon</strong>
            <p>Consultas, falhas e otimização com leitura segura.</p>
          </div>
        </div>
        <Banner tone="info">
          {license.message || "A GideonAssistent estará disponível em breve para esta instalação."}
        </Banner>
      </div>
    );
  }

  if (!license) {
    return (
      <div className="assistant-panel">
        <div className="assistant-intro">
          <div className="assistant-mark"><Sparkles size={16} aria-hidden="true" /></div>
          <div>
            <strong>Gideon</strong>
            <p>Verificando a disponibilidade da GideonAssistent…</p>
          </div>
        </div>
        {licenseError ? <Banner tone="info">{licenseError}</Banner> : null}
      </div>
    );
  }

  function clearConversation() {
    if (running) return;
    setMessages([]);
    setError(null);
    setDraft("");
    setModelPickerOpen(false);
    setConversationId(null);
    setConversationTemporary(true);
    setSaveNotice(null);
  }

  function resetModelSettings() {
    chooseModel(provider, DEFAULT_MODEL);
    setEffort("low");
    saveEffort("low");
  }

  async function send() {
    const content = draft.trim();
    if (!content || running) return;
    const user: ChatMessage = { id: crypto.randomUUID(), role: "user", content };
    const nextMessages = [...messages, user].slice(-15);
    const request: AssistantMessage[] = nextMessages.map(({ role, content: text }) => ({ role, content: text }));
    const sourceContext = requestContext(context) ?? null;
    const nextRequestId = `ui-${crypto.randomUUID()}`;
    setMessages(nextMessages);
    setDraft("");
    setModelPickerOpen(false);
    setError(null);
    setRunning(true);
    setCancelling(false);
    setStreaming({ content: "", events: [] });
    cancelRequestedRef.current = false;
    setRequestId(nextRequestId);
    let stopEvents: (() => void) | undefined;
    try {
      stopEvents = await api.onAssistantEvent((event) => {
        if (event.requestId !== nextRequestId) return;
        setStreaming((current) => ({
          content: event.type === "text_delta" ? event.text : current?.content ?? "",
          events: [...(current?.events ?? []), event],
        }));
      });
      const result = await api.assistantRun({
        requestId: nextRequestId,
        messages: request,
        context: sourceContext ?? undefined,
        provider,
        model: model.trim() || DEFAULT_MODEL,
        effort,
      });
      const assistantMessage: ChatMessage = {
        id: crypto.randomUUID(),
        role: "assistant",
        content: result.answer || "Não recebi uma resposta textual do modelo.",
        events: result.events,
        context: sourceContext,
      };
      const completedMessages = [...nextMessages, assistantMessage];
      setMessages(completedMessages);
      await persistTemporaryConversation(completedMessages);
    } catch (reason) {
      const message = errorMessage(reason);
      if (!cancelRequestedRef.current) setError(message);
    } finally {
      stopEvents?.();
      setStreaming(null);
      setRunning(false);
      setCancelling(false);
      cancelRequestedRef.current = false;
      setRequestId(null);
    }
  }

  async function cancel() {
    if (!requestId || cancelling) return;
    setCancelling(true);
    cancelRequestedRef.current = true;
    try {
      await api.assistantCancel(requestId);
    } catch (reason) {
      setError(errorMessage(reason));
      setCancelling(false);
      cancelRequestedRef.current = false;
    }
  }

  async function persistTemporaryConversation(nextMessages: ChatMessage[]) {
    if (nextMessages.length === 0) return;
    const firstQuestion = nextMessages.find((message) => message.role === "user")?.content.trim() ?? "";
    const title = firstQuestion.replace(/\s+/g, " ").slice(0, 160) || "Conversa com Gideon";
    try {
      const saved = await api.saveAssistantConversation({
        id: conversationId,
        title,
        messages: nextMessages.map(({ role, content }) => ({ role, content })),
        temporary: conversationTemporary,
      });
      setConversationId(saved.id);
    } catch (reason) {
      setError(errorMessage(reason));
    }
  }

  async function saveConversation() {
    if (messages.length === 0 || running) return;
    const firstQuestion = messages.find((message) => message.role === "user")?.content.trim() ?? "";
    const title = firstQuestion.replace(/\s+/g, " ").slice(0, 160) || "Conversa com Gideon";
    try {
      const saved = await api.saveAssistantConversation({
        id: conversationId,
        title,
        messages: messages.map(({ role, content }) => ({ role, content })),
        temporary: false,
      });
      setConversationId(saved.id);
      setConversationTemporary(false);
      setSaveNotice("Conversa salva no histórico local.");
    } catch (reason) {
      setError(errorMessage(reason));
    }
  }

  async function saveAssistantResponseSnippet(content: string, sourceContext: AssistantContext | null) {
    const value = content.trim();
    if (!value) return;
    try {
      await api.saveAssistantSnippet({
        title: sourceContext?.tabTitle ? `Resposta da Gideon - ${sourceContext.tabTitle}` : "Resposta da Gideon",
        content: value,
        conversationId,
      });
      setSaveNotice("Trecho salvo no histórico local.");
    } catch (reason) {
      setError(errorMessage(reason));
    }
  }

  async function saveTabSelection(sourceContext: AssistantContext | null) {
    const value = sourceContext?.selectedSql?.trim() ?? "";
    if (!sourceContext || !value) {
      setSaveNotice("Selecione um trecho na aba antes de salvar.");
      return;
    }
    try {
      await api.saveAssistantSnippet({
        title: sourceContext.tabTitle ? `Trecho da aba - ${sourceContext.tabTitle}` : "Trecho da aba",
        content: value,
        conversationId,
      });
      setSaveNotice("Trecho da aba salvo no histÃ³rico local.");
    } catch (reason) {
      setError(errorMessage(reason));
    }
  }

  function openSavedConversation(conversation: AssistantConversation) {
    setMessages(
      conversation.messages
        .filter((message) => message.role === "user" || message.role === "assistant")
        .map((message, index) => ({
          id: message.id ?? `saved-${conversation.id}-${index}`,
          role: message.role as "user" | "assistant",
          content: message.content,
        })),
    );
    setConversationId(conversation.id);
    setConversationTemporary(conversation.temporary);
    setSaveNotice("Conversa carregada do histórico local.");
    setError(null);
    setHistoryOpen(false);
  }

  function acceptDraggedTab(event: ReactDragEvent<HTMLDivElement>) {
    event.preventDefault();
    const raw = event.dataTransfer.getData(ASSISTANT_TAB_DND_TYPE);
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as AssistantContext;
      if (!parsed.tabId || !parsed.tabTitle) return;
      onDropTab(parsed.tabId);
      setSaveNotice(`Aba "${parsed.tabTitle}" ativada para a Gideon.`);
    } catch {
      setError("Não foi possível anexar essa aba à Gideon.");
    }
  }

  function allowDraggedTab(event: ReactDragEvent<HTMLDivElement>) {
    if (!Array.from(event.dataTransfer.types).includes(ASSISTANT_TAB_DND_TYPE)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  }

  if (historyOpen) {
    return <AssistantHistory onClose={() => setHistoryOpen(false)} onOpen={openSavedConversation} />;
  }

  return (
    <div className="assistant-panel" data-assistant-tab-drop="true" onDragOver={allowDraggedTab} onDrop={acceptDraggedTab}>
      <div className="assistant-intro">
        <div className="assistant-mark"><Sparkles size={16} aria-hidden="true" /></div>
        <div>
          <strong>Gideon</strong>
          <p>Consultas, falhas e otimização com leitura segura.</p>
        </div>
        <button type="button" className="assistant-icon-button" aria-label="Histórico de conversas" title="Histórico de conversas" onClick={() => setHistoryOpen(true)}>
          <HistoryIcon size={14} aria-hidden="true" />
        </button>
        <button type="button" className="assistant-icon-button" aria-label="Salvar conversa" title="Salvar conversa" disabled={running || messages.length === 0} onClick={() => void saveConversation()}>
          <Save size={14} aria-hidden="true" />
        </button>
        <button type="button" className="assistant-icon-button" aria-label="Nova conversa" title="Nova conversa" disabled={running} onClick={clearConversation}>
          <MessageCircle size={14} aria-hidden="true" />
        </button>
      </div>

      {auth && !auth.loggedIn ? (
        <Banner tone="info">
          <span>{auth.message}</span>
          <button type="button" className="assistant-inline-action" disabled={authLoading} onClick={() => void refreshAuth()}>
            {authLoading ? "Verificando…" : "Verificar novamente"}
          </button>
        </Banner>
      ) : null}
      {error ? <Banner tone="error">{error}</Banner> : null}
      {saveNotice ? <Banner tone="ok">{saveNotice}</Banner> : null}
      {context?.tabId ? (
        <div className="assistant-context-chip"><span>Aba ativa: <strong>{context.tabTitle ?? "consulta"}</strong></span></div>
      ) : (
        <div className="assistant-drop-hint">Arraste uma aba de consulta para cá ou ative uma aba antes de perguntar.</div>
      )}

      <div className="assistant-messages" ref={messagesRef} aria-live="polite">
        {messages.length === 0 ? (
          <div className="assistant-empty">
            <Bot size={22} aria-hidden="true" />
            <p>Faça uma pergunta e a Gideon responde usando o que você escreveu.</p>
          </div>
        ) : messages.map((message) => {
          const blocks = message.role === "assistant" ? sqlBlocks(message.content) : [];
          const tools = message.events?.filter((event): event is Extract<AssistantEvent, { type: "tool_started" }> => event.type === "tool_started") ?? [];
          const sourceContext = message.context ?? context;
          return (
            <article key={message.id} className={`assistant-message assistant-message-${message.role}`}>
              {message.role === "assistant" && tools.length > 0 ? (
                <div className="assistant-tools" aria-label="Etapas da análise">
                  <strong>Etapas da análise</strong>
                  {tools.map((event) => <small key={event.call.id}>✓ {TOOL_LABELS[event.call.name]}</small>)}
                </div>
              ) : null}
              <div className="assistant-message-role">{message.role === "user" ? "Você" : "Gideon · Resposta final"}</div>
              <div className="assistant-message-content">{message.content}</div>
              {blocks.length > 0 ? (
                <div className="assistant-suggestions">
                  {blocks.map((sql) => (
                    <div key={sql} className="assistant-suggestion">
                      <pre>{sql}</pre>
                      <Button variant="secondary" onClick={() => onOpenInEditor(suggestionFor(sql, sourceContext))}>Abrir em nova aba</Button>
                      <Button variant="secondary" onClick={() => onApplySuggestion(suggestionFor(sql, sourceContext), "replace_tab")}>Substituir SQL da aba</Button>
                      {sourceContext?.selectedSql ? (
                        <Button variant="secondary" onClick={() => onApplySuggestion(suggestionFor(sql, sourceContext), "replace_selection")}>Substituir seleção</Button>
                      ) : null}
                    </div>
                  ))}
                </div>
              ) : null}
              {message.role === "assistant" ? (
                <div className="assistant-message-actions">
                  <Button variant="secondary" onClick={() => void saveAssistantResponseSnippet(message.content, sourceContext)}>
                    <Bookmark size={12} aria-hidden="true" /> Salvar resposta
                  </Button>
                  {sourceContext?.selectedSql ? (
                    <Button variant="secondary" onClick={() => void saveTabSelection(sourceContext)}>
                      <Bookmark size={12} aria-hidden="true" /> Salvar seleção da aba
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </article>
          );
        })}
        {running ? (
          <div className="assistant-running" aria-live="polite">
            <RefreshCw size={13} className="spin" aria-hidden="true" />
            <div>
              <strong>{cancelling ? "Cancelando…" : "Gideon está trabalhando…"}</strong>
              {!cancelling ? <small>Verificando a consulta e preparando a resposta final.</small> : null}
            </div>
          </div>
        ) : null}
        {running && streaming ? (
          <article className="assistant-message assistant-message-assistant assistant-message-streaming">
            {streaming.events.some((event) => event.type === "tool_started") ? (
              <div className="assistant-tools" aria-label="Etapas da análise em andamento">
                <strong>Etapas da análise</strong>
                {streaming.events
                  .filter((event): event is Extract<AssistantEvent, { type: "tool_started" }> => event.type === "tool_started")
                  .map((event) => <small key={event.call.id}>✓ {TOOL_LABELS[event.call.name]}</small>)}
              </div>
            ) : null}
            {streaming.content ? <div className="assistant-message-content">{streaming.content}</div> : null}
          </article>
        ) : null}
      </div>

      <form className="assistant-composer" onSubmit={(event) => { event.preventDefault(); void send(); }}>
        <textarea
          aria-label="Pergunta para a Gideon"
          placeholder="Ex.: por que esta consulta falhou?"
          value={draft}
          disabled={running}
          rows={3}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              void send();
            }
          }}
        />
        <div className="assistant-composer-actions">
          <small className="assistant-composer-hint">
            {context ? "Aba atual incluída · " : "Pergunta livre · "}Enter envia · Shift+Enter quebra linha
          </small>
          <div className="assistant-composer-buttons">
            <div className="assistant-model-picker" ref={modelPickerRef}>
              <button
                type="button"
                className="assistant-model-trigger"
                aria-label="Escolher modelo e esforço de raciocínio"
                aria-haspopup="dialog"
                aria-expanded={modelPickerOpen}
                disabled={running}
                onClick={() => setModelPickerOpen((open) => !open)}
              >
                <Zap size={13} aria-hidden="true" />
                <span className="assistant-model-trigger-name">{modelLabel}</span>
                {effortLabel ? <span className="assistant-effort-pill">{effortLabel}</span> : null}
                <ChevronDown size={13} aria-hidden="true" />
              </button>
              {modelPickerOpen ? (
                <div className="assistant-model-popover" role="dialog" aria-label="Configuração do modelo">
                  <div className="assistant-model-popover-head">
                    <strong>Modelo</strong>
                    <button type="button" className="assistant-model-reset assistant-model-refresh" title="Buscar serviços e modelos conectados" aria-label="Buscar serviços e modelos conectados" disabled={authLoading} onClick={() => void refreshAuth()}>
                      <RefreshCw size={14} className={authLoading ? "spin" : undefined} aria-hidden="true" />
                    </button>
                    <button type="button" className="assistant-model-reset" title="Restaurar automático e esforço leve" aria-label="Restaurar configurações do modelo" onClick={resetModelSettings}>
                      <RotateCcw size={14} aria-hidden="true" />
                    </button>
                  </div>
                  <label className="assistant-model-option">
                    <span>MODELO</span>
                    <select
                      aria-label="Modelo"
                      value={modelSelectValue}
                      onChange={(event) => {
                        const separator = event.target.value.indexOf(":");
                        const value = event.target.value.slice(separator + 1);
                        chooseModel(event.target.value.slice(0, separator) as AssistantProvider, value === CUSTOM_MODEL_VALUE ? "" : value);
                      }}
                    >
                      {(connectedProviders.length > 0 ? connectedProviders : [{ id: provider, name: providerName, models: [] }]).map((item) => (
                        <optgroup key={item.id} label={item.name}>
                          <option value={`${item.id}:${DEFAULT_MODEL}`}>{item.name} automático</option>
                          {item.models.map((option) => <option key={option.id} value={`${item.id}:${option.id}`} title={option.description}>{option.label}</option>)}
                          <option value={`${item.id}:${CUSTOM_MODEL_VALUE}`}>Outro modelo {item.name}…</option>
                        </optgroup>
                      ))}
                    </select>
                  </label>
                  {auth?.providers.filter((item) => !item.loggedIn).map((item) => (
                    <small key={item.id} className="assistant-model-note">{item.name}: {item.message}</small>
                  ))}
                  {customModel ? (
                    <input
                      className="assistant-custom-model"
                      aria-label="Nome do modelo personalizado"
                      placeholder={provider === "claude" ? "Nome aceito pelo Claude Code" : "Nome aceito pelo Codex CLI"}
                      value={model}
                      onChange={(event) => {
                        chooseModel(provider, event.target.value);
                      }}
                    />
                  ) : null}
                  {effortOptions.length > 0 ? <>
                  <div className="assistant-effort-head">
                    <span>ESFORÇO DE RACIOCÍNIO</span>
                    <strong>{effortLabel}</strong>
                  </div>
                  <input
                    className="assistant-effort-range"
                    aria-label="Esforço de raciocínio"
                    type="range"
                    min="0"
                    max={effortOptions.length - 1}
                    step="1"
                    value={effortIndex}
                    onChange={(event) => {
                      const next = effortOptions[Number(event.target.value)]?.value ?? "low";
                      setEffort(next);
                      saveEffort(next);
                    }}
                  />
                  <div className="assistant-effort-labels">{effortOptions.map((option) => <span key={option.value}>{option.label}</span>)}</div>
                  <small className="assistant-model-note">Leve prioriza velocidade; níveis altos podem levar mais tempo.</small>
                  </> : <small className="assistant-model-note">Este modelo não permite ajustar o esforço de raciocínio.</small>}
                </div>
              ) : null}
            </div>
            {running ? (
              <Button type="button" variant="danger" onClick={() => void cancel()} disabled={cancelling}><Square size={12} aria-hidden="true" /> Cancelar</Button>
            ) : (
              <Button type="submit" variant="primary" aria-label="Enviar pergunta" title="Enviar pergunta" disabled={!draft.trim()}><Send size={14} aria-hidden="true" /></Button>
            )}
          </div>
        </div>
      </form>
    </div>
  );
}

interface AssistantHistoryProps {
  onClose: () => void;
  onOpen: (conversation: AssistantConversation) => void;
}

function AssistantHistory({ onClose, onOpen }: AssistantHistoryProps) {
  const [conversations, setConversations] = useState<AssistantConversationSummary[]>([]);
  const [snippets, setSnippets] = useState<AssistantSnippet[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  async function refresh() {
    setLoading(true);
    setError(null);
    try {
      const [nextConversations, nextSnippets] = await Promise.all([
        api.listAssistantConversations(),
        api.listAssistantSnippets(),
      ]);
      setConversations(nextConversations);
      setSnippets(nextSnippets);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  async function openConversation(id: string) {
    try {
      const conversation = await api.getAssistantConversation(id);
      if (!conversation) {
        setError("A conversa não foi encontrada.");
        return;
      }
      onOpen(conversation);
    } catch (reason) {
      setError(errorMessage(reason));
    }
  }

  async function deleteConversation(id: string) {
    if (!window.confirm("Excluir esta conversa do histórico local?")) return;
    try {
      await api.deleteAssistantConversation(id);
      await refresh();
    } catch (reason) {
      setError(errorMessage(reason));
    }
  }

  async function deleteSnippet(id: string) {
    if (!window.confirm("Excluir este trecho do histórico local?")) return;
    try {
      await api.deleteAssistantSnippet(id);
      await refresh();
    } catch (reason) {
      setError(errorMessage(reason));
    }
  }

  const dateLabel = (value: string) => {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
  };

  return (
    <div className="assistant-history">
      <div className="assistant-history-head">
        <button type="button" className="assistant-icon-button" aria-label="Voltar para a conversa" title="Voltar para a conversa" onClick={onClose}>
          <ArrowLeft size={15} aria-hidden="true" />
        </button>
        <div>
          <strong>Histórico da Gideon</strong>
          <p>Conversas e trechos salvos somente neste computador.</p>
        </div>
        <button type="button" className="assistant-icon-button" aria-label="Atualizar histórico" title="Atualizar histórico" onClick={() => void refresh()}>
          <RefreshCw size={14} aria-hidden="true" />
        </button>
      </div>

      {error ? <Banner tone="error">{error}</Banner> : null}
      {loading ? <div className="assistant-history-empty">Carregando histórico…</div> : null}

      {!loading ? (
        <div className="assistant-history-scroll">
          <section className="assistant-history-section">
            <div className="assistant-history-section-head">
              <strong>Conversas</strong>
              <small>{conversations.length}</small>
            </div>
            {conversations.length === 0 ? (
              <div className="assistant-history-empty">Nenhuma conversa no histórico.</div>
            ) : conversations.map((conversation) => (
              <div className="assistant-history-row" key={conversation.id}>
                <button type="button" className="assistant-history-open" onClick={() => void openConversation(conversation.id)}>
                  <strong>{conversation.title}</strong>
                  <small>{conversation.temporary ? `Temporaria - expira ${conversation.expiresAt ? dateLabel(conversation.expiresAt) : "em 24 horas"}` : "Salva permanentemente"}</small>
                  <small>{conversation.messageCount} mensagens · {dateLabel(conversation.updatedAt)}</small>
                </button>
                <button type="button" className="assistant-icon-button" aria-label={`Excluir ${conversation.title}`} title="Excluir conversa" onClick={() => void deleteConversation(conversation.id)}>
                  <Trash2 size={13} aria-hidden="true" />
                </button>
              </div>
            ))}
          </section>

          <section className="assistant-history-section">
            <div className="assistant-history-section-head">
              <strong>Trechos salvos</strong>
              <small>{snippets.length}</small>
            </div>
            {snippets.length === 0 ? (
              <div className="assistant-history-empty">Selecione uma resposta ou use “Salvar trecho”.</div>
            ) : snippets.map((snippet) => (
              <div className="assistant-snippet-row" key={snippet.id}>
                <div>
                  <strong>{snippet.title}</strong>
                  <small>{dateLabel(snippet.createdAt)}</small>
                  <pre>{snippet.content}</pre>
                </div>
                <button type="button" className="assistant-icon-button" aria-label={`Excluir ${snippet.title}`} title="Excluir trecho" onClick={() => void deleteSnippet(snippet.id)}>
                  <Trash2 size={13} aria-hidden="true" />
                </button>
              </div>
            ))}
          </section>
        </div>
      ) : null}
    </div>
  );
}
