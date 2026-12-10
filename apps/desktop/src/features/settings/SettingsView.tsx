import type { AppPaths, AppSettings, ThemePreference } from "@gideondb/contracts";
import { useEffect, useState } from "react";
import { api, errorMessage } from "../../app/api";
import { useToast } from "../../app/toast";
import { updateStatus, type AppUpdate } from "../../app/updates";
import { Banner, Button, Field } from "../../shared/ui";

const THEMES: Array<{ id: ThemePreference; label: string; hint: string }> = [
  { id: "system", label: "Sistema", hint: "Acompanha o Windows" },
  { id: "dark", label: "Escuro", hint: "Superfície grafite" },
  { id: "light", label: "Claro", hint: "Superfície clara" },
];

export function SettingsView({
  settings,
  onChange,
  updates,
}: {
  settings: AppSettings;
  onChange: (settings: AppSettings) => void;
  updates: AppUpdate;
}) {
  const pushToast = useToast();
  const [paths, setPaths] = useState<AppPaths | null>(null);
  const [hostMessage, setHostMessage] = useState<string | null>(null);
  const [hostTone, setHostTone] = useState<"ok" | "error">("ok");
  const [pending, setPending] = useState<"save" | "ping" | null>(null);
  const [connectTimeout, setConnectTimeout] = useState(settings.connectTimeoutSecs);
  const [statementTimeout, setStatementTimeout] = useState(settings.statementTimeoutSecs);

  useEffect(() => {
    void api.appPaths().then(setPaths).catch(() => setPaths(null));
  }, []);

  useEffect(() => {
    setConnectTimeout(settings.connectTimeoutSecs);
    setStatementTimeout(settings.statementTimeoutSecs);
  }, [settings]);

  async function chooseTheme(theme: ThemePreference) {
    try {
      const next = await api.updateSettings({ theme });
      onChange(next);
    } catch (error) {
      pushToast("error", errorMessage(error));
    }
  }

  return (
    <section className="settings">
      <header className="pane-head">
        <div>
          <p className="eyebrow">Aplicativo</p>
          <h1>Configurações</h1>
        </div>
      </header>

      {updates.enabled ? (
        <section aria-labelledby="updates-heading">
          <h2 id="updates-heading">Atualizações</h2>
          {updates.installedVersion ? <p className="prose">Versão instalada: {updates.installedVersion}</p> : null}
          <p className="prose" role="status">{updateStatus(updates.state)}</p>
          <div className="update-actions">
            <Button disabled={updates.busy} onClick={() => void updates.checkForUpdate(true)}>
              Verificar atualizações
            </Button>
            {updates.canInstall ? (
              <Button variant="primary" onClick={() => void updates.installUpdate()}>
                {updates.state.phase === "install-error" ? "Tentar instalar novamente" : "Instalar atualização"}
              </Button>
            ) : null}
          </div>
        </section>
      ) : null}

      <h2>Tema</h2>
      <div className="theme-picker">
        {THEMES.map((theme) => (
          <button
            key={theme.id}
            type="button"
            className={`theme-option${settings.theme === theme.id ? " selected" : ""}`}
            onClick={() => void chooseTheme(theme.id)}
          >
            <strong>{theme.label}</strong>
            <small>{theme.hint}</small>
          </button>
        ))}
      </div>

      <h2>Padrões de nova conexão</h2>
      <form
        className="settings-form"
        onSubmit={(event) => {
          event.preventDefault();
          setPending("save");
          void api
            .updateSettings({
              connectTimeoutSecs: connectTimeout,
              statementTimeoutSecs: statementTimeout,
            })
            .then((next) => {
              onChange(next);
              pushToast("success", "Padrões salvos.");
            })
            .catch((error: unknown) => pushToast("error", errorMessage(error)))
            .finally(() => setPending(null));
        }}
      >
        <div className="form-grid">
          <Field label="Timeout de conexão (s)" hint="Entre 1 e 120 segundos.">
            <input
              type="number"
              min={1}
              max={120}
              value={connectTimeout}
              onChange={(event) => setConnectTimeout(Number(event.target.value))}
            />
          </Field>
          <Field label="Timeout de comando (s)" hint="Não cancela a consulta. Ela segue até terminar, até você cancelar ou até a conexão cair.">
            <input
              type="number"
              min={1}
              max={3600}
              value={statementTimeout}
              onChange={(event) => setStatementTimeout(Number(event.target.value))}
            />
          </Field>
        </div>
        <Button type="submit" variant="primary" busy={pending === "save"}>
          Salvar padrões
        </Button>
      </form>

      <h2>Segurança</h2>
      <p className="prose">
        As senhas ficam no Gerenciador de Credenciais do Windows. Cada conexão gera uma credencial genérica com destino igual ao id seguido de `.GideonDB`. O arquivo local guarda host, usuário e se existe senha, nunca a senha. Os logs também não registram segredo.
      </p>

      <h2>Dados locais</h2>
      {paths ? (
        <dl className="facts">
          <div>
            <dt>Conexões</dt>
            <dd>{paths.dataDir}</dd>
          </div>
          <div>
            <dt>Logs</dt>
            <dd>{paths.logDir}</dd>
          </div>
        </dl>
      ) : (
        <p className="prose">A pasta de dados aparece aqui depois que o aplicativo localiza o perfil.</p>
      )}

      <h2>Host de drivers</h2>
      <p className="prose">
        O processo Node conecta ao PostgreSQL, Oracle, SQL Server e MySQL. Ele só inicia quando você testa, conecta ou pede a verificação abaixo.
      </p>
      {hostMessage ? <Banner tone={hostTone}>{hostMessage}</Banner> : null}
      <Button
        variant="secondary"
        busy={pending === "ping"}
        onClick={() => {
          setPending("ping");
          setHostMessage(null);
          void api
            .pingDriverHost()
            .then(() => {
              setHostTone("ok");
              setHostMessage("O host de drivers respondeu.");
            })
            .catch((error: unknown) => {
              setHostTone("error");
              setHostMessage(errorMessage(error));
            })
            .finally(() => setPending(null));
        }}
      >
        Verificar host de drivers
      </Button>
    </section>
  );
}
