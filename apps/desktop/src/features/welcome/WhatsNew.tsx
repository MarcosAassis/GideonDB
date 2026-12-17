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
          <li>A barra da consulta acompanha a largura. No lado estreito, os comandos ficam só com o ícone e a conexão encolhe.</li>
          <li>Enter insere a linha na consulta em que o cursor está. Com a tela dividida, não passa para a outra aba.</li>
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
