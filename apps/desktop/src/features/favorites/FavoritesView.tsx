import type { Connection, SavedScript } from "@gideondb/contracts";
import { engineLabel } from "@gideondb/dialects";
import { ChevronDown, ChevronRight, Star } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api, errorMessage } from "../../app/api";
import { Button } from "../../shared/ui";

export function FavoritesView({
  onOpen,
  onOpenScript,
}: {
  onOpen: (connection: Connection) => void;
  onOpenScript: (script: SavedScript) => void;
}) {
  const [connections, setConnections] = useState<Connection[]>([]);
  const [scripts, setScripts] = useState<SavedScript[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [openIds, setOpenIds] = useState<Record<string, boolean>>({});

  const load = useCallback(async () => {
    const [all, ids, saved] = await Promise.all([api.listConnections(), api.listFavorites(), api.listScripts()]);
    const marked = new Set(ids);
    setConnections(all.filter((connection) => marked.has(connection.id)));
    setScripts(saved.filter((script) => script.favorite));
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
          <p className="lede">Conexões e consultas marcadas com a estrela neste computador. A senha não entra no favorito.</p>
        </div>
      </header>
      {error ? <p className="field-error">{error}</p> : null}
      {loading ? <p className="query-empty">Carregando favoritos…</p> : null}
      {!loading && connections.length === 0 && scripts.length === 0 ? (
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
      {scripts.length > 0 ? <h2 className="history-group">Consultas</h2> : null}
      {scripts.length > 0 ? (
        <ul className="history-list">
          {scripts.map((script) => {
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
      ) : null}
    </section>
  );
}
