import type { Connection } from "@gideondb/contracts";
import { engineLabel } from "@gideondb/dialects";
import { Banner, Button, EngineBadge } from "../../shared/ui";

interface ConnectionDetailProps {
  connection: Connection;
  connected: boolean;
  serverVersion: string | null;
  pending: "connect" | "disconnect" | "test" | "duplicate" | null;
  onEdit: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onTest: () => void;
  onConnect: () => void;
  onDisconnect: () => void;
}

const SSL_LABEL: Record<string, string> = {
  disable: "Desativado",
  require: "Exigir, sem validar certificado",
  "verify-full": "Exigir e validar certificado",
};

export function ConnectionDetail({
  connection,
  connected,
  serverVersion,
  pending,
  onEdit,
  onDuplicate,
  onDelete,
  onTest,
  onConnect,
  onDisconnect,
}: ConnectionDetailProps) {
  const facts = factsFor(connection);

  return (
    <section className="detail">
      <header className="pane-head">
        <div>
          <p className="eyebrow">Conexões</p>
          <h1>
            <EngineBadge engine={connection.engine} />
            {connection.name}
          </h1>
          <p className="lede">
            {engineLabel(connection.engine)} · {connection.host}:{connection.port}
          </p>
        </div>
        <span className={`status-pill${connected ? " on" : ""}`}>
          <span className={`status-dot${connected ? " on" : ""}`} />
          {connected ? "Conectado" : "Desconectado"}
        </span>
      </header>

      {connected && serverVersion ? <Banner tone="ok">Sessão ativa · {serverVersion}</Banner> : null}

      <dl className="facts">
        {facts.map((fact) => (
          <div key={fact.label}>
            <dt>{fact.label}</dt>
            <dd>{fact.value}</dd>
          </div>
        ))}
      </dl>

      <footer className="form-actions">
        {connected ? (
          <Button variant="secondary" busy={pending === "disconnect"} disabled={pending !== null} onClick={onDisconnect}>
            Desconectar
          </Button>
        ) : (
          <Button
            variant="primary"
            busy={pending === "connect"}
            disabled={pending !== null}
            title="Abrir sessão"
            onClick={onConnect}
          >
            Conectar
          </Button>
        )}
        <Button variant="secondary" busy={pending === "test"} disabled={pending !== null} onClick={onTest}>
          Testar
        </Button>
        <Button variant="secondary" disabled={pending !== null} onClick={onEdit}>
          Editar
        </Button>
        <Button variant="secondary" busy={pending === "duplicate"} disabled={pending !== null} onClick={onDuplicate}>
          Duplicar
        </Button>
        <Button variant="danger" disabled={pending !== null} onClick={onDelete}>
          Excluir
        </Button>
      </footer>
    </section>
  );
}

function factsFor(connection: Connection): Array<{ label: string; value: string }> {
  const facts: Array<{ label: string; value: string }> = [
    { label: "Host", value: connection.host },
    { label: "Porta", value: String(connection.port) },
  ];
  if (connection.engine === "postgres" || connection.engine === "mysql") {
    facts.push(
      { label: "Database", value: connection.databaseName || "—" },
      ...(connection.engine === "postgres" ? [{ label: "Schema", value: connection.schemaName || "—" }] : []),
      { label: "SSL", value: SSL_LABEL[connection.sslMode ?? (connection.engine === "mysql" ? "verify-full" : "disable")] ?? "—" },
    );
  }
  if (connection.engine === "oracle") {
    facts.push(
      { label: "Modo", value: connection.connectionMode === "sid" ? "SID" : "Service Name" },
      { label: "Service Name", value: connection.serviceName || "—" },
      { label: "SID", value: connection.sid || "—" },
    );
  }
  if (connection.engine === "sqlserver") {
    facts.push(
      { label: "Database", value: connection.databaseName || "—" },
      {
        label: "Autenticação",
        value: connection.authMode === "windows" ? "Windows" : "SQL Server",
      },
      { label: "Encrypt", value: connection.encrypt ? "Sim" : "Não" },
      { label: "Trust Server Certificate", value: connection.trustServerCertificate ? "Sim" : "Não" },
    );
  }
  facts.push(
    { label: "Usuário", value: connection.username || "—" },
    { label: "Senha", value: connection.passwordStored ? "Salva no cofre" : "Será pedida ao conectar" },
    { label: "Somente leitura", value: connection.readOnly ? "Sim" : "Não" },
    {
      label: "Timeouts",
      value: `${connection.connectTimeoutSecs}s conexão · ${connection.statementTimeoutSecs}s comando`,
    },
  );
  return facts;
}
