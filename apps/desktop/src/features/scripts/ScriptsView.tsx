import type { SavedScript } from "@gideondb/contracts";
import { engineLabel } from "@gideondb/dialects";
import { ChevronDown, ChevronRight, Star } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api, errorMessage } from "../../app/api";
import { Button, Dialog } from "../../shared/ui";

export function ScriptsView({ onOpen }: { onOpen: (script: SavedScript) => void }) {
  const [scripts, setScripts] = useState<SavedScript[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [removeTarget, setRemoveTarget] = useState<SavedScript | null>(null);
  const [openIds, setOpenIds] = useState<Record<string, boolean>>({});

  const load = useCallback(async () => {
    setScripts(await api.listScripts());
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

  async function toggleFavorite(script: SavedScript) {
    const next = !script.favorite;
    try {
      await api.setScriptFavorite(script.id, next);
      setScripts((current) => current.map((item) => (item.id === script.id ? { ...item, favorite: next } : item)));
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }

  async function remove(script: SavedScript) {
    try {
      await api.deleteScript(script.id);
      setScripts((current) => current.filter((item) => item.id !== script.id));
      setRemoveTarget(null);
    } catch (caught) {
      setError(errorMessage(caught));
      setRemoveTarget(null);
    }
  }

  return (
    <section className="history-view">
      <header className="pane-head">
        <div>
          <p className="eyebrow">Guardados</p>
          <h1>Scripts SQL</h1>
          <p className="lede">Os scripts ficam neste computador. A senha não entra no arquivo.</p>
        </div>
      </header>
      {error ? <p className="field-error">{error}</p> : null}
      {loading ? <p className="query-empty">Carregando scripts…</p> : null}
      {!loading && scripts.length === 0 ? (
        <p className="query-empty">Nenhum script. No editor, use Salvar script.</p>
      ) : null}
      <ul className="history-list">
        {scripts.map((script) => {
          const when = new Date(script.updatedAt);
          const stamp = Number.isNaN(when.getTime()) ? script.updatedAt : when.toLocaleString("pt-BR");
          const open = openIds[script.id] === true;
          return (
            <li key={script.id}>
              <div className="history-row">
                <button
                  type="button"
                  className={`fav-toggle${script.favorite ? " on" : ""}`}
                  aria-pressed={script.favorite}
                  aria-label={script.favorite ? `Remover ${script.name} dos favoritos` : `Favoritar ${script.name}`}
                  title={script.favorite ? "Remover dos favoritos" : "Favoritar"}
                  onClick={() => void toggleFavorite(script)}
                >
                  <Star size={14} fill={script.favorite ? "currentColor" : "none"} aria-hidden="true" />
                </button>
                <strong>{script.name}</strong>
                <span>{engineLabel(script.engine)}</span>
                <span className="history-meta">{stamp}</span>
                <button
                  type="button"
                  className="history-toggle"
                  aria-expanded={open}
                  onClick={() => setOpenIds((current) => ({ ...current, [script.id]: !open }))}
                >
                  {open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
                  {open ? "Recolher" : "Expandir"}
                </button>
                <Button variant="secondary" onClick={() => onOpen(script)}>
                  Abrir no editor
                </Button>
                <Button variant="danger" onClick={() => setRemoveTarget(script)}>
                  Excluir
                </Button>
              </div>
              <pre className={open ? "history-sql" : "history-sql collapsed"}>{script.sql}</pre>
            </li>
          );
        })}
      </ul>
      {removeTarget ? (
        <Dialog title="Excluir script" onClose={() => setRemoveTarget(null)}>
          <p>Apaga «{removeTarget.name}» deste computador. A conexão continua salva.</p>
          <div className="form-actions">
            <Button variant="danger" onClick={() => void remove(removeTarget)}>
              Excluir
            </Button>
            <Button variant="secondary" onClick={() => setRemoveTarget(null)}>
              Cancelar
            </Button>
          </div>
        </Dialog>
      ) : null}
    </section>
  );
}
