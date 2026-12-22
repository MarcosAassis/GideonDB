import type { AppSettings, AssistantContext, AssistantEditRequest, Catalog, Connection, ConnectionGroup } from "@gideondb/contracts";
import { engineLabel } from "@gideondb/dialects";
import { ChevronDown, ChevronRight, FolderPlus, Plus, Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api, errorMessage } from "../../app/api";
import type { QueryMenuState, WorkbenchRequest } from "../../app/menuCommands";
import { useToast } from "../../app/toast";
import { CatalogScope } from "../query/catalogScope";
import { QueryWorkspace } from "../query/QueryWorkspace";
import { readTabSession } from "../query/tabSession";
import { WelcomeHome } from "../query/WelcomeHome";
import { Button, Dialog } from "../../shared/ui";
import { ConnectionForm } from "./ConnectionForm";
import { ConnectionNode, tableQuery } from "./ConnectionNode";
import { emptyFormState, formFromConnection, toTestInput } from "./form";

type Mode =
  | { type: "empty" }
  | { type: "detail" }
  | { type: "create"; groupId: string | null }
  | { type: "edit" };

interface GroupDialogState {
  mode: "create" | "rename";
  id?: string;
  name: string;
}

export function ConnectionsView({
  settings,
  onStatus,
  cascadeNode,
  pendingSql,
  onPendingConsumed,
  focusId,
  onFocusConsumed,
  visible,
  workbenchRequest,
  onWorkbenchConsumed,
  onQueryMenu,
  onAssistantContext,
  onAssistantTabDrop,
  assistantFocusTabId,
  onAssistantFocusConsumed,
  assistantEditRequest,
  onAssistantEditConsumed,
  onOpenSqlFile,
  onCommandPalette,
  welcomeActions,
  resultsShortcut,
  nextQueryShortcut,
  previousQueryShortcut,
  closeQueryShortcut,
}: {
  settings: AppSettings;
  onStatus: (text: string) => void;
  cascadeNode: HTMLDivElement | null;
  visible: boolean;
  pendingSql: {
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
  } | null;
  onPendingConsumed: () => void;
  focusId: string | null;
  onFocusConsumed: () => void;
  workbenchRequest: WorkbenchRequest | null;
  onWorkbenchConsumed: () => void;
  onQueryMenu: (state: QueryMenuState | null) => void;
  onAssistantContext?: (context: AssistantContext | null) => void;
  onAssistantTabDrop?: (tabId: string) => void;
  assistantFocusTabId?: string | null;
  onAssistantFocusConsumed?: () => void;
  assistantEditRequest?: AssistantEditRequest | null;
  onAssistantEditConsumed?: () => void;
  onOpenSqlFile?: () => void;
  onCommandPalette?: () => void;
  welcomeActions?: { id: string; label: string; shortcut: string; run: () => void }[];
  resultsShortcut?: string;
  nextQueryShortcut?: string;
  previousQueryShortcut?: string;
  closeQueryShortcut?: string;
}) {
  const pushToast = useToast();
  const [groups, setGroups] = useState<ConnectionGroup[]>([]);
  const [connections, setConnections] = useState<Connection[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [tabDatabase, setTabDatabase] = useState<{ connectionId: string; database: string } | null>(null);
  const [mode, setMode] = useState<Mode>({ type: "empty" });
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [activeIds, setActiveIds] = useState<string[]>([]);
  const [versions, setVersions] = useState<Record<string, string>>({});
  const [pending, setPending] = useState<"connect" | "disconnect" | "test" | "duplicate" | null>(null);
  const [groupDialog, setGroupDialog] = useState<GroupDialogState | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Connection | null>(null);
  const [passwordTarget, setPasswordTarget] = useState<Connection | null>(null);
  const [promptPassword, setPromptPassword] = useState("");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [catalogs, setCatalogs] = useState<Record<string, Catalog>>({});
  const [catalogScopes, setCatalogScopes] = useState<Record<string, CatalogScope>>({});
  const scopes = useRef(new Map<string, CatalogScope>());
  const [catalogStatus, setCatalogStatus] = useState<Record<string, "idle" | "loading" | "ready" | "error">>({});
  const [catalogError, setCatalogError] = useState<Record<string, string>>({});
  const [draftSql, setDraftSql] = useState<{
    connectionId: string; sql: string; token: number; scriptName?: string; database?: string | null; filePath?: string | null; groupId?: string | null; forceNewTab?: boolean;
  } | null>(null);
  const [serversOpen, setServersOpen] = useState(true);
  const [favoriteIds, setFavoriteIds] = useState<string[]>([]);
  const missingHistory = useRef<number | null>(null);
  const seenConnection = useRef(false);
  if (selectedId) {
    seenConnection.current = true;
  }

  const resetCatalog = useCallback((id: string, scope?: CatalogScope) => {
    scopes.current.get(id)?.invalidate();
    scopes.current.delete(id);
    if (scope) scopes.current.set(id, scope);
    setCatalogScopes(Object.fromEntries(scopes.current));
    setCatalogs((current) => {
      const next = { ...current };
      delete next[id];
      return next;
    });
    setCatalogStatus((current) => ({ ...current, [id]: scope ? "loading" : "idle" }));
  }, []);

  const applyActiveSessions = useCallback((sessions: string[]) => {
    for (const id of scopes.current.keys()) {
      if (!sessions.includes(id)) resetCatalog(id);
    }
    setActiveIds(sessions);
  }, [resetCatalog]);

  const refresh = useCallback(async () => {
    const [nextGroups, nextConnections, sessions, favorites] = await Promise.all([
      api.listGroups(),
      api.listConnections(),
      api.activeSessions().catch(() => null),
      api.listFavorites(),
    ]);
    setGroups(nextGroups);
    setConnections(nextConnections);
    if (sessions) applyActiveSessions(sessions);
    setFavoriteIds(favorites);
  }, [applyActiveSessions]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        await refresh();
        if (!cancelled) {
          setLoadError(null);
        }
      } catch (error) {
        if (!cancelled) {
          setLoadError(errorMessage(error));
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [refresh]);

  const restoredSession = useRef(false);
  useEffect(() => {
    if (loading || restoredSession.current || selectedId) return;
    const session = readTabSession();
    const active = session?.tabs.find((tab) => tab.id === session.activeId) ?? session?.tabs[0];
    if (!active) return;
    const owner = connections.find((item) => item.id === active.connectionId) ?? connections[0];
    if (!owner) return;
    restoredSession.current = true;
    setSelectedId(owner.id);
    setMode({ type: "detail" });
  }, [loading, connections, selectedId]);

  useEffect(() => {
    if (!pendingSql || loading) {
      return;
    }
    const exists = connections.some((item) => item.id === pendingSql.connectionId);
    if (!exists) {
      if (missingHistory.current === pendingSql.token) {
        return;
      }
      missingHistory.current = pendingSql.token;
      pushToast("error", "A conexão deste histórico não está mais salva.");
      onPendingConsumed();
      return;
    }
    setSelectedId(pendingSql.connectionId);
    setMode({ type: "detail" });
  }, [pendingSql, loading, connections, onPendingConsumed, pushToast]);

  useEffect(() => {
    if (!focusId || loading) {
      return;
    }
    if (!connections.some((item) => item.id === focusId)) {
      pushToast("error", "Essa conexão não está mais salva.");
      onFocusConsumed();
      return;
    }
    setSelectedId(focusId);
    setMode({ type: "detail" });
    onFocusConsumed();
  }, [focusId, loading, connections, onFocusConsumed, pushToast]);

  useEffect(() => {
    if (!visible || !workbenchRequest || ((workbenchRequest.kind === "new-query" || workbenchRequest.kind === "open-sql") && loading)) return;
    if (workbenchRequest.kind === "new-connection") {
      setMode({ type: "create", groupId: null });
    } else {
      const owner = connections.find(({ id }) => id === selectedId) ?? connections[0];
      if (owner) {
        setSelectedId(owner.id);
        setMode({ type: "detail" });
        setDraftSql({
          connectionId: owner.id,
          sql: workbenchRequest.kind === "open-sql" ? workbenchRequest.sql : "",
          scriptName: workbenchRequest.kind === "open-sql" ? workbenchRequest.name : undefined,
          filePath: workbenchRequest.kind === "open-sql" ? workbenchRequest.path : undefined,
          token: performance.now(),
          forceNewTab: workbenchRequest.kind === "new-query" && seenConnection.current,
        });
      } else {
        setMode({ type: "create", groupId: null });
        onStatus("Cadastre uma conexão para abrir uma consulta.");
      }
    }
    onWorkbenchConsumed();
  }, [visible, workbenchRequest, loading, connections, selectedId, onStatus, onWorkbenchConsumed]);

  const selected = connections.find((connection) => connection.id === selectedId) ?? null;
  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    if (!term) {
      return connections;
    }
    return connections.filter((connection) =>
      [connection.name, connection.host, connection.databaseName ?? ""].some((value) =>
        value.toLowerCase().includes(term),
      ),
    );
  }, [connections, query]);

  useEffect(() => {
    const active = connections.filter((connection) => activeIds.includes(connection.id));
    if (active.length === 0) {
      onStatus("Nenhuma conexão ativa");
      return;
    }
    if (active.length === 1) {
      const current = active[0];
      if (!current) {
        return;
      }
      onStatus(`${current.name} · ${current.host} · conectado`);
      return;
    }
    onStatus(`${active.length} conexões ativas`);
  }, [activeIds, connections, onStatus]);

  async function run(action: () => Promise<void>, kind: typeof pending = null) {
    setPending(kind);
    try {
      await action();
    } catch (error) {
      pushToast("error", errorMessage(error));
    } finally {
      setPending(null);
    }
  }

  async function connect(connection: Connection, password?: string) {
    await run(async () => {
      const result = await api.connect({ id: connection.id, password: password ?? null });
      resetCatalog(connection.id);
      setVersions((current) => ({ ...current, [connection.id]: result.serverVersion }));
      const sessions = await api.activeSessions().catch(() => null);
      if (sessions) applyActiveSessions(sessions);
      else setActiveIds((current) => current.includes(connection.id) ? current : [...current, connection.id]);
      setPasswordTarget(null);
      setPromptPassword("");
      pushToast("success", `Conectado a ${connection.name}.`);
      setExpanded((current) => ({ ...current, [connection.id]: true }));
      await loadCatalog(connection.id);
    }, "connect");
  }

  const loadCatalog = useCallback(async (id: string) => {
    const scope = new CatalogScope(
      (database) => api.listDatabaseCatalog(id, database),
      (table) => api.listTableColumns({ id, ...table }),
    );
    resetCatalog(id, scope);
    try {
      const catalog = await api.listCatalog(id);
      if (!scope.valid) return;
      setCatalogs((current) => ({ ...current, [id]: catalog }));
      setCatalogStatus((current) => ({ ...current, [id]: "ready" }));
    } catch (error) {
      if (!scope.valid) return;
      setCatalogStatus((current) => ({ ...current, [id]: "error" }));
      setCatalogError((current) => ({ ...current, [id]: errorMessage(error) }));
    }
  }, [resetCatalog]);

  useEffect(() => {
    if (selectedId && activeIds.includes(selectedId) && !scopes.current.has(selectedId)) {
      void loadCatalog(selectedId);
    }
  }, [selectedId, activeIds, loadCatalog]);

  function forgetCatalog(id: string) {
    setExpanded((current) => ({ ...current, [id]: false }));
    resetCatalog(id);
  }

  function openConnection(connection: Connection) {
    setSelectedId(connection.id);
    setMode({ type: "detail" });
    setExpanded((current) => ({ ...current, [connection.id]: true }));
    if (!activeIds.includes(connection.id)) {
      requestConnect(connection);
      return;
    }
    const status = catalogStatus[connection.id];
    if (status !== "ready" && status !== "loading") {
      void loadCatalog(connection.id);
    }
  }

  function toggleConnection(connection: Connection) {
    if (expanded[connection.id]) {
      setExpanded((current) => ({ ...current, [connection.id]: false }));
      return;
    }
    openConnection(connection);
  }

  function requestConnect(connection: Connection) {
    if (!connection.passwordStored) {
      setPromptPassword("");
      setPasswordTarget(connection);
      return;
    }
    void connect(connection);
  }

  function disconnect(connection: Connection) {
    void run(async () => {
      await api.disconnect(connection.id);
      forgetCatalog(connection.id);
      const sessions = await api.activeSessions().catch(() => null);
      if (sessions) applyActiveSessions(sessions);
      else setActiveIds((current) => current.filter((id) => id !== connection.id));
      pushToast("info", `Sessão de ${connection.name} encerrada.`);
    }, "disconnect");
  }

  function renderNode(connection: Connection) {
    return (
      <ConnectionNode
        key={connection.id}
        connection={connection}
        selected={connection.id === selectedId}
        connected={activeIds.includes(connection.id)}
        expanded={expanded[connection.id] === true}
        catalog={catalogs[connection.id] ?? null}
        tabDatabase={tabDatabase?.connectionId === connection.id ? tabDatabase.database : null}
        catalogStatus={catalogStatus[connection.id] ?? "idle"}
        catalogError={catalogError[connection.id] ?? null}
        busy={pending !== null}
        favorite={favoriteIds.includes(connection.id)}
        onToggleFavorite={() => {
          const next = !favoriteIds.includes(connection.id);
          void api
            .setFavorite(connection.id, next)
            .then(() => {
              setFavoriteIds((current) =>
                next ? [...current, connection.id] : current.filter((id) => id !== connection.id),
              );
            })
            .catch((error: unknown) => pushToast("error", errorMessage(error)));
        }}
        onOpen={() => openConnection(connection)}
        onToggle={() => toggleConnection(connection)}
        onRefresh={() => {
          if (activeIds.includes(connection.id)) {
            void loadCatalog(connection.id);
            return;
          }
          requestConnect(connection);
        }}
        onConnect={() => requestConnect(connection)}
        onDisconnect={() => disconnect(connection)}
        onEdit={() => {
          setSelectedId(connection.id);
          setMode({ type: "edit" });
        }}
        onTest={() => {
          void run(async () => {
            const result = await api.testConnection({
              ...toTestInput(formFromConnection(connection)),
              useStoredPassword: connection.passwordStored,
            });
            pushToast("success", `${engineLabel(connection.engine)} ${result.serverVersion} respondeu em ${result.latencyMs} ms.`);
          }, "test");
        }}
        onDuplicate={() => {
          void run(async () => {
            const copy = await api.duplicateConnection(connection.id);
            await refresh();
            setSelectedId(copy.id);
            setMode({ type: "detail" });
            pushToast("success", "Conexão duplicada.");
          }, "duplicate");
        }}
        onDelete={() => setDeleteTarget(connection)}
        onOpenTable={(schema, table, database) => {
          setSelectedId(connection.id);
          setMode({ type: "detail" });
          setDraftSql({
            connectionId: connection.id,
            sql: tableQuery(connection.engine, schema, table, database),
            token: Date.now(),
            database,
          });
        }}
        onLoadDatabase={async (database) => {
          const scope = scopes.current.get(connection.id);
          const part = await scope?.database(database);
          if (!scope?.valid || !part) return;
          setCatalogs((current) => {
            const catalog = current[connection.id];
            if (!catalog?.databases) {
              return current;
            }
            return {
              ...current,
              [connection.id]: {
                ...catalog,
                databases: catalog.databases.map((item) =>
                  item.name === database
                    ? { ...item, schemas: part.schemas, loaded: true, truncated: part.truncated }
                    : item,
                ),
              },
            };
          });
        }}
      />
    );
  }

  const ungrouped = filtered.filter((connection) => !connection.groupId);
  const grouped = groups.map((group) => ({
    group,
    connections: filtered.filter((connection) => connection.groupId === group.id),
  }));

  const cascade = (
    <>
        <div className="servers-head">
          <button
            type="button"
            className="servers-toggle"
            aria-expanded={serversOpen}
            onClick={() => setServersOpen((open) => !open)}
          >
            {serversOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            <span>Servidores</span>
          </button>
          <span className="servers-actions">
            <button type="button" aria-label="Novo grupo" title="Novo grupo" onClick={() => setGroupDialog({ mode: "create", name: "" })}>
              <FolderPlus size={15} />
            </button>
            <button type="button" aria-label="Nova conexão" title="Nova conexão" onClick={() => setMode({ type: "create", groupId: null })}>
              <Plus size={15} />
            </button>
          </span>
        </div>
        {serversOpen ? (
        <label className="search panel-search">
          <Search size={14} aria-hidden="true" />
          <input
            aria-label="Buscar conexões"
            placeholder="Buscar conexões"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        ) : null}

        {serversOpen ? <div className="tree-scroll">
          {loading ? (
            <div className="skeleton-list" aria-hidden="true">
              <span className="skeleton" />
              <span className="skeleton" />
              <span className="skeleton short" />
              <span className="skeleton" />
            </div>
          ) : loadError ? (
            <div className="tree-message">
              <p>{loadError}</p>
              <Button
                variant="secondary"
                onClick={() => {
                  setLoading(true);
                  void refresh()
                    .then(() => setLoadError(null))
                    .catch((error: unknown) => setLoadError(errorMessage(error)))
                    .finally(() => setLoading(false));
                }}
              >
                Tentar de novo
              </Button>
            </div>
          ) : connections.length === 0 && groups.length === 0 ? (
            <div className="tree-message">
              <p>Nenhuma conexão ainda.</p>
              <Button variant="primary" onClick={() => setMode({ type: "create", groupId: null })}>
                Nova conexão
              </Button>
            </div>
          ) : (
            <>
              {ungrouped.map((connection) => renderNode(connection))}
              {grouped
                .filter((entry) => query.trim() === "" || entry.connections.length > 0)
                .map(({ group, connections: items }) => {
                  const isCollapsed = collapsed[group.id] === true && query.trim() === "";
                  return (
                    <section key={group.id} className="group-block">
                      <div className="group-head">
                        <button
                          type="button"
                          className="group-toggle"
                          aria-expanded={!isCollapsed}
                          onClick={() =>
                            setCollapsed((current) => ({ ...current, [group.id]: !current[group.id] }))
                          }
                        >
                          {isCollapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                          <span>{group.name}</span>
                          <small>{items.length}</small>
                        </button>
                        <button
                          type="button"
                          className="text-button"
                          onClick={() => setGroupDialog({ mode: "rename", id: group.id, name: group.name })}
                        >
                          Renomear
                        </button>
                        <button
                          type="button"
                          className="text-button danger"
                          onClick={() => {
                            const count = connections.filter((item) => item.groupId === group.id).length;
                            const message =
                              count > 0
                                ? `Excluir o grupo ${group.name}? ${count} conexão(ões) ficam sem grupo.`
                                : `Excluir o grupo ${group.name}?`;
                            if (window.confirm(message)) {
                              void run(async () => {
                                await api.deleteGroup(group.id);
                                await refresh();
                                pushToast("success", "Grupo excluído.");
                              });
                            }
                          }}
                        >
                          Excluir
                        </button>
                      </div>
                      {!isCollapsed ? items.map((connection) => renderNode(connection)) : null}
                      {!isCollapsed && items.length === 0 ? <p className="group-empty">Nenhuma conexão neste grupo.</p> : null}
                    </section>
                  );
                })}
            </>
          )}
        </div> : null}
    </>
  );

  return (
    <div className="connections">
      {cascadeNode ? createPortal(cascade, cascadeNode) : null}

      <section className="detail-pane">
        {mode.type === "create" ? (
          <ConnectionForm
            key={`create-${mode.groupId ?? "none"}`}
            title="Nova conexão"
            initial={emptyFormState(settings, mode.groupId)}
            groups={groups}
            onCancel={() => setMode(seenConnection.current ? { type: "detail" } : { type: "empty" })}
            onSaved={(connection) => {
              void refresh().then(() => {
                setSelectedId(connection.id);
                setMode({ type: "detail" });
              });
            }}
          />
        ) : mode.type === "edit" && selected ? (
          <ConnectionForm
            key={selected.id}
            title="Editar conexão"
            initial={formFromConnection(selected)}
            groups={groups}
            onCancel={() => setMode({ type: "detail" })}
            onSaved={(connection) => {
              void refresh().then(() => {
                setSelectedId(connection.id);
                setMode({ type: "detail" });
              });
            }}
          />
        ) : null}
        {seenConnection.current ? (
          <div className={`query-slot${mode.type === "detail" ? "" : " is-hidden"}`}>
            <QueryWorkspace
              connections={connections}
              selectedId={selectedId}
              activeIds={activeIds}
              versions={versions}
              catalogs={catalogs}
              catalogScopes={catalogScopes}
              catalogStatus={catalogStatus}
              initialConnectionId={selectedId ?? connections[0]?.id ?? ""}
              pending={pending}
              pendingSql={pendingSql ?? draftSql}
              onConnect={requestConnect}
              onDisconnect={disconnect}
              onActiveSessions={applyActiveSessions}
              onPendingConsumed={() => {
                if (pendingSql) {
                  onPendingConsumed();
                  return;
                }
                setDraftSql(null);
              }}
              onStatus={onStatus}
              onTabDatabase={setTabDatabase}
              onAssistantContext={onAssistantContext}
              onAssistantTabDrop={onAssistantTabDrop}
              assistantFocusTabId={assistantFocusTabId}
              onAssistantFocusConsumed={onAssistantFocusConsumed}
              assistantEditRequest={assistantEditRequest}
              onAssistantEditConsumed={onAssistantEditConsumed}
              onMenuState={onQueryMenu}
              onOpenSqlFile={onOpenSqlFile}
              onCommandPalette={onCommandPalette}
              welcomeActions={welcomeActions}
              resultsShortcut={resultsShortcut}
              nextQueryShortcut={nextQueryShortcut}
              previousQueryShortcut={previousQueryShortcut}
              closeQueryShortcut={closeQueryShortcut}
              shortcutsActive={visible && mode.type === "detail"}
            />
          </div>
        ) : null}
        {!seenConnection.current && mode.type === "empty" ? (
          <div className="empty-state welcome-state">
            <WelcomeHome actions={welcomeActions ?? []} />
          </div>
        ) : null}
      </section>

      {groupDialog ? (
        <Dialog
          title={groupDialog.mode === "create" ? "Novo grupo" : "Renomear grupo"}
          onClose={() => setGroupDialog(null)}
        >
          <form
            className="dialog-form"
            onSubmit={(event) => {
              event.preventDefault();
              const name = groupDialog.name.trim();
              if (!name) {
                return;
              }
              void run(async () => {
                if (groupDialog.mode === "create") {
                  await api.createGroup(name);
                  pushToast("success", "Grupo criado.");
                } else if (groupDialog.id) {
                  await api.renameGroup(groupDialog.id, name);
                  pushToast("success", "Grupo renomeado.");
                }
                setGroupDialog(null);
                await refresh();
              });
            }}
          >
            <label className="field">
              <span>Nome</span>
              <input
                autoFocus
                value={groupDialog.name}
                onChange={(event) => setGroupDialog({ ...groupDialog, name: event.target.value })}
              />
            </label>
            <div className="dialog-actions">
              <Button type="button" variant="ghost" onClick={() => setGroupDialog(null)}>
                Cancelar
              </Button>
              <Button type="submit" variant="primary">
                Salvar
              </Button>
            </div>
          </form>
        </Dialog>
      ) : null}

      {deleteTarget ? (
        <Dialog title="Excluir conexão" onClose={() => setDeleteTarget(null)}>
          <p>
            Excluir <strong>{deleteTarget.name}</strong>? A senha sai do cofre do Windows e a sessão, se estiver aberta, é encerrada.
          </p>
          <div className="dialog-actions">
            <Button type="button" variant="ghost" onClick={() => setDeleteTarget(null)}>
              Cancelar
            </Button>
            <Button
              type="button"
              variant="danger"
              onClick={() => {
                const target = deleteTarget;
                setDeleteTarget(null);
                void run(async () => {
                  await api.deleteConnection(target.id);
                  forgetCatalog(target.id);
                  if (selectedId === target.id) {
                    setSelectedId(null);
                    setMode({ type: "detail" });
                  }
                  await refresh();
                  pushToast("success", "Conexão excluída.");
                });
              }}
            >
              Excluir
            </Button>
          </div>
        </Dialog>
      ) : null}

      {passwordTarget ? (
        <Dialog title="Senha da conexão" onClose={() => setPasswordTarget(null)}>
          <p>Esta conexão não tem senha no cofre. Informe a senha só para esta sessão.</p>
          <label className="field">
            <span>Senha</span>
            <input
              type="password"
              autoFocus
              value={promptPassword}
              onChange={(event) => setPromptPassword(event.target.value)}
            />
          </label>
          <div className="dialog-actions">
            <Button type="button" variant="ghost" onClick={() => setPasswordTarget(null)}>
              Cancelar
            </Button>
            <Button
              type="button"
              variant="primary"
              busy={pending === "connect"}
              onClick={() => void connect(passwordTarget, promptPassword)}
            >
              Conectar
            </Button>
          </div>
        </Dialog>
      ) : null}
    </div>
  );
}

