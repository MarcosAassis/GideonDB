import type { AppSettings, Connection, McpClient, McpClientStatus } from "@gideondb/contracts";
import { engineProfiles } from "@gideondb/dialects";
import { useEffect, useState } from "react";
import { api, errorMessage } from "../../app/api";
import { useToast } from "../../app/toast";
import { Button, Dialog } from "../../shared/ui";

const LABELS: Record<McpClient, string> = {
  cursor: "Cursor",
  vscode: "VS Code",
  claude: "Claude",
  windsurf: "Windsurf",
};

export function AgentPanel({
  settings,
  onChange,
}: {
  settings: AppSettings;
  onChange: (settings: AppSettings) => void;
}) {
  const pushToast = useToast();
  const [connections, setConnections] = useState<Connection[]>([]);
  const [clients, setClients] = useState<McpClientStatus[]>([]);
  const [pending, setPending] = useState<McpClient | "grants" | null>(null);
  const [editing, setEditing] = useState<McpClientStatus | null>(null);
  const [removing, setRemoving] = useState<McpClientStatus | null>(null);

  function refreshClients() {
    void api.mcpClients().then(setClients).catch((error: unknown) => pushToast("error", errorMessage(error)));
  }

  useEffect(() => {
    void api.listConnections().then(setConnections).catch(() => setConnections([]));
    refreshClients();
  }, []);

  const granted = settings.mcpConnectionIds ?? [];

  async function saveClient(client: McpClient, editingExisting: boolean) {
    setPending(client);
    try {
      const result = await api.installMcp(client);
      pushToast(
        "success",
        editingExisting
          ? `O registro do ${LABELS[client]} foi atualizado. Reinicie o ${LABELS[client]}.`
          : `O GideonDB foi adicionado em ${result.path}. Reinicie o ${LABELS[client]}.`,
      );
      setEditing(null);
      refreshClients();
    } catch (error: unknown) {
      pushToast("error", errorMessage(error));
    } finally {
      setPending(null);
    }
  }

  async function removeClient(status: McpClientStatus) {
    setPending(status.client);
    try {
      await api.removeMcp(status.client);
      pushToast("success", `O GideonDB saiu do ${LABELS[status.client]}. Reinicie o ${LABELS[status.client]}.`);
      setRemoving(null);
      refreshClients();
    } catch (error: unknown) {
      pushToast("error", errorMessage(error));
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="agent-panel">
      <p className="prose">
        Marque as conexões que o assistente pode consultar. Ele vê schemas, tabelas, colunas e o resultado inteiro, só em leitura. A senha fica no cofre.
      </p>
      {connections.length === 0 ? (
        <p className="prose">Salve uma conexão para liberá-la ao agente.</p>
      ) : (
        <div className="agent-grants">
          {connections.map((connection) => {
            const enabled = granted.includes(connection.id);
            const engine = engineProfiles[connection.engine].label;
            return (
              <label key={connection.id}>
                <input
                  type="checkbox"
                  checked={enabled}
                  disabled={pending === "grants"}
                  onChange={(event) => {
                    const ids = event.target.checked
                      ? [...granted, connection.id]
                      : granted.filter((id) => id !== connection.id);
                    setPending("grants");
                    void api
                      .updateSettings({ mcpConnectionIds: ids })
                      .then(onChange)
                      .catch((error: unknown) => pushToast("error", errorMessage(error)))
                      .finally(() => setPending(null));
                  }}
                />
                <span>
                  {connection.name} <small>{engine}{connection.databaseName ? ` · ${connection.databaseName}` : ""}</small>
                  {enabled ? <small className="agent-badge">Adicionado</small> : null}
                </span>
              </label>
            );
          })}
        </div>
      )}
      <h2>Agentes</h2>
      <div className="agent-clients">
        {clients.map((status) => (
          <div key={status.client} className="agent-client">
            <div className="agent-client-head">
              <strong>{LABELS[status.client]}</strong>
              <small className={status.installed ? "agent-badge" : "agent-muted"}>
                {status.installed ? "Adicionado" : "Não adicionado"}
              </small>
            </div>
            <div className="agent-client-actions">
              {status.installed ? (
                <>
                  <Button disabled={pending !== null} onClick={() => setEditing(status)}>
                    Editar
                  </Button>
                  <Button variant="danger" disabled={pending !== null} onClick={() => setRemoving(status)}>
                    Excluir
                  </Button>
                </>
              ) : (
                <Button
                  variant="primary"
                  busy={pending === status.client}
                  disabled={pending !== null && pending !== status.client}
                  onClick={() => void saveClient(status.client, false)}
                >
                  Adicionar
                </Button>
              )}
            </div>
          </div>
        ))}
      </div>
      {editing ? (
        <Dialog title={`Editar ${LABELS[editing.client]}`} onClose={() => setEditing(null)}>
          <p>
            O GideonDB já está neste agente. Atualizar grava de novo o comando e a pasta de dados em {editing.path}.
          </p>
          <div className="dialog-actions">
            <Button onClick={() => setEditing(null)}>Cancelar</Button>
            <Button variant="primary" busy={pending === editing.client} onClick={() => void saveClient(editing.client, true)}>
              Atualizar
            </Button>
          </div>
        </Dialog>
      ) : null}
      {removing ? (
        <Dialog title={`Excluir do ${LABELS[removing.client]}`} onClose={() => setRemoving(null)}>
          <p>
            Excluir o GideonDB do {LABELS[removing.client]}? Os outros servidores configurados nesse agente continuam.
          </p>
          <div className="dialog-actions">
            <Button onClick={() => setRemoving(null)}>Cancelar</Button>
            <Button variant="danger" busy={pending === removing.client} onClick={() => void removeClient(removing)}>
              Excluir
            </Button>
          </div>
        </Dialog>
      ) : null}
    </div>
  );
}
