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
          <li>Ao abrir a consulta, o cursor já fica no editor.</li>
          <li>Uma nova aba repete a conexão e o banco da consulta que está aberta.</li>
          <li>Ctrl+Tab passa para a próxima consulta aberta e Ctrl+Shift+Tab volta para a anterior.</li>
          <li>Aspas, parênteses, colchetes e chaves fecham sozinhos. Com texto selecionado, o par envolve a seleção.</li>
          <li>Cada nível de parêntese, colchete e chave tem uma cor. O que abre e o que fecha usam a mesma, e o que ficou sem par fica vermelho.</li>
          <li>Enter mantém o recuo da linha. Dentro de um parêntese, colchete ou chave, a linha nova continua nesse nível.</li>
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
