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
            O editor executa várias instruções do mesmo arquivo, empilha os resultados e deixa maximizar uma grade. Dá para abrir e salvar arquivos SQL de qualquer pasta.
          </li>
          <li>
            Consultas de outras pastas podem ser favoritadas. Você cria grupos, como Oracle ou SQL, e organiza os favoritos.
          </li>
          <li>
            Ctrl+N abre uma nova consulta. Os atalhos podem ser trocados em Configurar atalhos de teclado, na paleta de comandos.
          </li>
          <li>
            Com todas as abas fechadas, a área mostra a marca do GideonDB e os atalhos para comandos, arquivo, pasta e recentes.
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
