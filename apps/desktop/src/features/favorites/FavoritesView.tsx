import type { Connection, SavedScript, ScriptGroup } from "@gideondb/contracts";
import { engineLabel } from "@gideondb/dialects";
import { ChevronDown, ChevronRight, Star } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api, errorMessage } from "../../app/api";
import { Button, Dialog, Field } from "../../shared/ui";

export function FavoritesView({
  onOpen,
  onOpenScript,
}: {
  onOpen: (connection: Connection) => void;
  onOpenScript: (script: SavedScript) => void;
}) {
  const [connections, setConnections] = useState<Connection[]>([]);
  const [scripts, setScripts] = useState<SavedScript[]>([]);
  const [groups, setGroups] = useState<ScriptGroup[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [openIds, setOpenIds] = useState<Record<string, boolean>>({});
  const [creating, setCreating] = useState(false);
  const [groupName, setGroupName] = useState("");
  const [renaming, setRenaming] = useState<ScriptGroup | null>(null);
  const [removing, setRemoving] = useState<ScriptGroup | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const [all, ids, saved, nextGroups] = await Promise.all([
      api.listConnections(), api.listFavorites(), api.listScripts(), api.listScriptGroups(),
    ]);
    const marked = new Set(ids);
    setConnections(all.filter((connection) => marked.has(connection.id)));
    setScripts(saved.filter((script) => script.favorite));
    setGroups(nextGroups);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void load()
      .then(() => {
        if (!cancelled) {
          setError(null);
        }
      })
      .catch((caught: unknown) => {
        if (!cancelled) {
          setError(errorMessage(caught));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [load]);

  async function moveScript(script: SavedScript, groupId: string) {
    try {
      await api.setScriptGroup(script.id, groupId || null);
      setScripts((current) => current.map((item) => item.id === script.id ? { ...item, groupId: groupId || null } : item));
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }

  async function createGroup() {
    if (busy) return;
    const name = groupName.trim();
    if (!name) {
      setError("Informe o nome do grupo.");
      return;
    }
    setBusy(true);
    try {
      await api.createScriptGroup(name);
      setGroupName("");
      setCreating(false);
      await load();
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function renameGroup() {
    if (!renaming || busy) return;
    const name = groupName.trim();
    if (!name) {
      setError("Informe o nome do grupo.");
      return;
    }
    setBusy(true);
    try {
      await api.renameScriptGroup(renaming.id, name);
      setRenaming(null);
      await load();
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function removeGroup() {
    if (!removing) return;
    setBusy(true);
    try {
      await api.deleteScriptGroup(removing.id);
      setRemoving(null);
      await load();
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function unfavorite(script: SavedScript) {
    try {
      await api.setScriptFavorite(script.id, false);
      setScripts((current) => current.filter((item) => item.id !== script.id));
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }

  return (
    <section className="history-view">
      <header className="pane-head">
        <div>
          <p className="eyebrow">Atalhos</p>
          <h1>Favoritos</h1>
          <p className="lede">Conexões e consultas marcadas com a estrela neste computador. Crie grupos, como Oracle ou SQL, e organize as consultas. A senha não entra no favorito.</p>
        </div>
        <Button onClick={() => { setGroupName(""); setError(null); setCreating(true); }}>Novo grupo</Button>
      </header>
      {error ? <p className="field-error">{error}</p> : null}
      {loading ? <p className="query-empty">Carregando favoritos…</p> : null}
      {!loading && connections.length === 0 && scripts.length === 0 && groups.length === 0 ? (
        <p className="query-empty">Nenhum favorito. Use a estrela na conexão ou numa consulta salva.</p>
      ) : null}
      {connections.length > 0 ? <h2 className="history-group">Conexões</h2> : null}
      {connections.length > 0 ? (
        <ul className="history-list">
          {connections.map((connection) => (
            <li key={connection.id}>
              <div className="history-row">
                <strong>{connection.name}</strong>
                <span>{engineLabel(connection.engine)}</span>
                <span className="history-meta">
                  {connection.host}:{connection.port}
                </span>
                <Button variant="secondary" onClick={() => onOpen(connection)}>
                  Abrir
                </Button>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      {[...groups.map((group) => ({ id: group.id, name: group.name, group })), { id: "", name: "Sem grupo", group: null }].map((section) => {
        const items = scripts.filter((script) => (script.groupId ?? "") === section.id);
        if (!section.group && items.length === 0) return null;
        return (
          <section key={section.id || "none"} className="favorite-group">
            <div className="history-row">
              <h2>{section.name}</h2>
              {section.group ? (
                <>
                  <Button onClick={() => { setGroupName(section.group?.name ?? ""); setError(null); setRenaming(section.group); }}>Renomear</Button>
                  <Button variant="danger" onClick={() => setRemoving(section.group)}>Excluir</Button>
                </>
              ) : null}
            </div>
            {items.length === 0 ? <p className="query-empty">Nenhuma consulta neste grupo.</p> : (
              <ul className="history-list">
                {items.map((script) => {
                  const open = openIds[script.id] === true;
                  return (
                    <li key={script.id}>
                      <div className="history-row">
                        <button
                          type="button"
                          className="fav-toggle on"
                          aria-pressed="true"
                          aria-label={`Remover ${script.name} dos favoritos`}
                          title="Remover dos favoritos"
                          onClick={() => void unfavorite(script)}
                        >
                          <Star size={14} fill="currentColor" aria-hidden="true" />
                        </button>
                        <strong>{script.name}</strong>
                        <span>{engineLabel(script.engine)}</span>
                        <select
                          aria-label={`Grupo de ${script.name}`}
                          value={script.groupId ?? ""}
                          onChange={(event) => void moveScript(script, event.target.value)}
                        >
                          <option value="">Sem grupo</option>
                          {groups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}
                        </select>
                        <button
                          type="button"
                          className="history-toggle"
                          aria-expanded={open}
                          onClick={() => setOpenIds((current) => ({ ...current, [script.id]: !open }))}
                        >
                          {open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
                          {open ? "Recolher" : "Expandir"}
                        </button>
                        <Button variant="secondary" onClick={() => onOpenScript(script)}>
                          Abrir no editor
                        </Button>
                      </div>
                      <pre className={open ? "history-sql" : "history-sql collapsed"}>{script.sql}</pre>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        );
      })}
      {creating ? (
        <Dialog title="Novo grupo" onClose={() => setCreating(false)}>
          <form
            className="dialog-form"
            onSubmit={(event) => {
              event.preventDefault();
              void createGroup();
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
                event.preventDefault();
                event.currentTarget.requestSubmit();
              }
            }}
          >
            <Field label="Nome" hint="Ex.: Oracle ou SQL" error={error ?? undefined}>
              <input autoFocus value={groupName} onChange={(event) => setGroupName(event.target.value)} />
            </Field>
            <div className="form-actions">
              <Button type="submit" variant="primary" busy={busy}>Criar</Button>
              <Button type="button" onClick={() => setCreating(false)}>Cancelar</Button>
            </div>
          </form>
        </Dialog>
      ) : null}
      {renaming ? (
        <Dialog title="Renomear grupo" onClose={() => setRenaming(null)}>
          <form
            className="dialog-form"
            onSubmit={(event) => {
              event.preventDefault();
              void renameGroup();
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
                event.preventDefault();
                event.currentTarget.requestSubmit();
              }
            }}
          >
            <Field label="Nome" error={error ?? undefined}>
              <input autoFocus value={groupName} onChange={(event) => setGroupName(event.target.value)} />
            </Field>
            <div className="form-actions">
              <Button type="submit" variant="primary" busy={busy}>Salvar</Button>
              <Button type="button" onClick={() => setRenaming(null)}>Cancelar</Button>
            </div>
          </form>
        </Dialog>
      ) : null}
      {removing ? (
        <Dialog title="Excluir grupo" onClose={() => setRemoving(null)}>
          <p>Excluir o grupo {removing.name}? As consultas continuam nos favoritos, sem grupo.</p>
          <div className="form-actions">
            <Button variant="danger" busy={busy} onClick={() => void removeGroup()}>Excluir</Button>
            <Button onClick={() => setRemoving(null)}>Cancelar</Button>
          </div>
        </Dialog>
      ) : null}
    </section>
  );
}
