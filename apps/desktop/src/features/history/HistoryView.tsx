import type { QueryHistoryEntry } from "@gideondb/contracts";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api, errorMessage } from "../../app/api";
import { formatDuration } from "../../shared/duration";
import { Button, Dialog } from "../../shared/ui";

const STATUS_LABEL = {
  ok: "Ok",
  error: "Erro",
  cancelled: "Cancelada",
} as const;

export function HistoryView({
  onOpen,
}: {
  onOpen: (entry: QueryHistoryEntry) => void;
}) {
  const [entries, setEntries] = useState<QueryHistoryEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [openIds, setOpenIds] = useState<Record<string, boolean>>({});

  const load = useCallback(async () => {
    const next = await api.listHistory();
    setEntries(next);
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

  async function clear() {
    try {
      await api.clearHistory();
      setEntries([]);
      setConfirmClear(false);
    } catch (caught) {
      setError(errorMessage(caught));
      setConfirmClear(false);
    }
  }

  return (
    <section className="history-view">
      <header className="pane-head">
        <div>
          <p className="eyebrow">Execuções</p>
          <h1>Histórico</h1>
          <p className="lede">As últimas 200 execuções ficam neste computador. A senha não é gravada.</p>
        </div>
        <Button variant="danger" disabled={entries.length === 0} onClick={() => setConfirmClear(true)}>
          Limpar
        </Button>
      </header>

      {error ? <p className="field-error">{error}</p> : null}
      {loading ? <p className="query-empty">Carregando histórico…</p> : null}
      {!loading && entries.length === 0 ? (
        <p className="query-empty">Nenhuma execução ainda. Rode uma instrução no editor.</p>
      ) : null}

      <ul className="history-list">
        {entries.map((entry) => {
          const when = new Date(entry.createdAt);
          const stamp = Number.isNaN(when.getTime()) ? entry.createdAt : when.toLocaleString("pt-BR");
          const open = openIds[entry.id] === true;
          return (
            <li key={entry.id}>
              <div className="history-row">
                <span className={`history-status ${entry.status}`}>{STATUS_LABEL[entry.status]}</span>
                <strong>{entry.connectionName}</strong>
                <span className="history-meta">
                  {stamp}
                  {" · "}
                  {entry.durationMs === null ? "sem tempo" : formatDuration(entry.durationMs)}
                  {" · "}
                  {entry.rowCount === null ? "sem contagem" : `${entry.rowCount} linhas`}
                </span>
                <button
                  type="button"
                  className="history-toggle"
                  aria-expanded={open}
                  onClick={() => setOpenIds((current) => ({ ...current, [entry.id]: !open }))}
                >
                  {open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
                  {open ? "Recolher" : "Expandir"}
                </button>
                <Button variant="secondary" onClick={() => onOpen(entry)}>
                  Abrir no editor
                </Button>
              </div>
              <pre className={open ? "history-sql" : "history-sql collapsed"}>{entry.sql}</pre>
              {entry.errorMessage ? <p className="history-error">{entry.errorMessage}</p> : null}
            </li>
          );
        })}
      </ul>

      {confirmClear ? (
        <Dialog title="Limpar histórico" onClose={() => setConfirmClear(false)}>
          <p>Apaga as execuções gravadas neste computador. As conexões continuam salvas.</p>
          <div className="form-actions">
            <Button variant="danger" onClick={() => void clear()}>
              Limpar
            </Button>
            <Button variant="secondary" onClick={() => setConfirmClear(false)}>
              Cancelar
            </Button>
          </div>
        </Dialog>
      ) : null}
    </section>
  );
}
