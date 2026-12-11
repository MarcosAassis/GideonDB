import { useEffect, useState } from "react";
import { Button } from "../../shared/ui";

export function WhatsNew({
  version,
  onClose,
}: {
  version: string;
  onClose: (dismiss: boolean) => void;
}) {
  const [dismiss, setDismiss] = useState(false);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        onClose(false);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="dialog-backdrop" onMouseDown={() => onClose(false)}>
      <div
        className="dialog whats-new"
        role="dialog"
        aria-modal="true"
        aria-label={`Novidades da versão ${version}`}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <h2>Novidades da versão {version}</h2>
        <ul className="news-list">
          <li>
            O tempo da consulta corre abaixo da grade enquanto ela executa e continua visível ao terminar, em segundos.
          </li>
          <li>
            A paleta de comandos e a configuração de atalhos mostram os atalhos da execução, do editor e da grade.
          </li>
          <li>
            As abas abertas voltam ao reabrir o aplicativo, com o SQL que ainda estava nelas.
          </li>
          <li>
            O autocomplete sugere colunas da tabela em uso, mesmo sem qualificador, inclusive as de CTEs e subconsultas.
          </li>
        </ul>
        <label className="check-row">
          <input type="checkbox" checked={dismiss} onChange={(event) => setDismiss(event.target.checked)} />
          Não mostrar mais isso
        </label>
        <div className="dialog-actions">
          <Button variant="primary" onClick={() => onClose(dismiss)}>
            Entendi
          </Button>
        </div>
      </div>
    </div>
  );
}
