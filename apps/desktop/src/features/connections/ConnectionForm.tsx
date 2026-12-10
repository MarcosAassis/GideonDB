import type { Connection, ConnectionGroup, Engine } from "@gideondb/contracts";
import { engineLabel, engineOrder, engineProfiles } from "@gideondb/dialects";
import { Eye, EyeOff } from "lucide-react";
import { useState } from "react";
import { api, errorMessage } from "../../app/api";
import { useToast } from "../../app/toast";
import { Banner, Button, Field } from "../../shared/ui";
import {
  toSaveInput,
  toTestInput,
  validateForm,
  withEngine,
  type FormState,
} from "./form";

interface ConnectionFormProps {
  title: string;
  initial: FormState;
  groups: ConnectionGroup[];
  onCancel: () => void;
  onSaved: (connection: Connection) => void;
}

export function ConnectionForm({ title, initial, groups, onCancel, onSaved }: ConnectionFormProps) {
  const pushToast = useToast();
  const [form, setForm] = useState(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [pending, setPending] = useState<"save" | "test" | null>(null);
  const windowsAuth = form.engine === "sqlserver" && form.authMode === "windows";

  function update<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  async function save() {
    const nextErrors = validateForm(form);
    setErrors(nextErrors);
    setFormError(null);
    const first = Object.keys(nextErrors)[0];
    if (first) {
      document.getElementById(first)?.focus();
      return;
    }
    setPending("save");
    try {
      const saved = await api.saveConnection(toSaveInput(form));
      pushToast("success", "Conexão salva.");
      onSaved(saved);
    } catch (error) {
      setFormError(errorMessage(error));
    } finally {
      setPending(null);
    }
  }

  async function test() {
    const nextErrors = validateForm(form);
    setErrors(nextErrors);
    setFormError(null);
    setTestResult(null);
    if (Object.keys(nextErrors).length > 0) {
      return;
    }
    setPending("test");
    try {
      const result = await api.testConnection(toTestInput(form));
      const message = `${engineLabel(form.engine)} ${result.serverVersion} respondeu em ${result.latencyMs} ms.`;
      setTestResult(message);
      pushToast("success", message);
    } catch (error) {
      setFormError(errorMessage(error));
    } finally {
      setPending(null);
    }
  }

  return (
    <form
      className="connection-form"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <header className="pane-head">
        <div>
          <p className="eyebrow">Conexões</p>
          <h1>{title}</h1>
        </div>
      </header>

      <div className="engine-picker" role="radiogroup" aria-label="Tipo de banco">
        {engineOrder.map((engine) => {
          const profile = engineProfiles[engine];
          const selected = form.engine === engine;
          return (
            <button
              key={engine}
              type="button"
              role="radio"
              aria-checked={selected}
              className={`engine-option engine-${engine}${selected ? " selected" : ""}`}
              onClick={() => setForm((current) => withEngine(current, engine as Engine))}
            >
              <span className="engine-badge">{profile.shortLabel}</span>
              <span>
                <strong>{profile.label}</strong>
                <small>Porta {profile.defaultPort}</small>
              </span>
            </button>
          );
        })}
      </div>

      {formError ? <Banner tone="error">{formError}</Banner> : null}
      {testResult ? <Banner tone="ok">{testResult}</Banner> : null}

      <div className="form-grid">
        <Field label="Nome da conexão" error={errors.name}>
          <input id="name" value={form.name} onChange={(event) => update("name", event.target.value)} autoFocus />
        </Field>
        <Field label="Grupo">
          <select
            value={form.groupId ?? ""}
            onChange={(event) => update("groupId", event.target.value === "" ? null : event.target.value)}
          >
            <option value="">Sem grupo</option>
            {groups.map((group) => (
              <option key={group.id} value={group.id}>
                {group.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Host" error={errors.host}>
          <input
            id="host"
            value={form.host}
            placeholder="localhost"
            onChange={(event) => update("host", event.target.value)}
          />
        </Field>
        <Field label="Porta" error={errors.port}>
          <input
            id="port"
            type="number"
            min={1}
            max={65535}
            value={form.port}
            onChange={(event) => update("port", Number(event.target.value))}
          />
        </Field>

        {form.engine === "postgres" || form.engine === "mysql" ? (
          <>
            <Field label="Database" error={errors.databaseName} hint={form.engine === "mysql" ? "Opcional. Sem database padrão, use banco.tabela nas consultas." : undefined}>
              <input
                id="databaseName"
                value={form.databaseName}
                onChange={(event) => update("databaseName", event.target.value)}
              />
            </Field>
            {form.engine === "postgres" ? (
              <Field label="Schema padrão" hint="Opcional. O padrão comum é public.">
                <input value={form.schemaName} onChange={(event) => update("schemaName", event.target.value)} />
              </Field>
            ) : null}
            <Field label="SSL">
              <select value={form.sslMode} onChange={(event) => update("sslMode", event.target.value as FormState["sslMode"])}>
                <option value="disable">Desativado</option>
                <option value="require">Exigir, sem validar certificado</option>
                <option value="verify-full">Exigir e validar certificado</option>
              </select>
            </Field>
          </>
        ) : null}

        {form.engine === "oracle" ? (
          <>
            <Field label="Modo de conexão">
              <select
                value={form.connectionMode}
                onChange={(event) => update("connectionMode", event.target.value as FormState["connectionMode"])}
              >
                <option value="service">Service Name</option>
                <option value="sid">SID</option>
              </select>
            </Field>
            <Field label="Service Name" error={errors.serviceName}>
              <input
                id="serviceName"
                value={form.serviceName}
                disabled={form.connectionMode !== "service"}
                onChange={(event) => update("serviceName", event.target.value)}
              />
            </Field>
            <Field label="SID" error={errors.sid}>
              <input
                id="sid"
                value={form.sid}
                disabled={form.connectionMode !== "sid"}
                onChange={(event) => update("sid", event.target.value)}
              />
            </Field>
          </>
        ) : null}

        {form.engine === "sqlserver" ? (
          <>
            <Field label="Database" hint="Opcional. Em branco, o SQL Server abre o banco padrão dessa conta.">
              <input value={form.databaseName} onChange={(event) => update("databaseName", event.target.value)} />
            </Field>
            <Field label="Autenticação">
              <select
                value={form.authMode}
                onChange={(event) => update("authMode", event.target.value as FormState["authMode"])}
              >
                <option value="sql">SQL Server</option>
                <option value="windows">Conta do Windows</option>
              </select>
            </Field>
            <label className="check">
              <input
                type="checkbox"
                checked={form.encrypt}
                onChange={(event) => update("encrypt", event.target.checked)}
              />
              <span>Encrypt</span>
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={form.trustServerCertificate}
                onChange={(event) => update("trustServerCertificate", event.target.checked)}
              />
              <span>Trust Server Certificate</span>
            </label>
          </>
        ) : null}

        <Field
          label={windowsAuth ? "Conta Windows" : "Usuário"}
          hint={
            windowsAuth
              ? "DOMINIO\\usuario ou usuario@dominio. Pode ser uma conta diferente da que está logada neste computador."
              : undefined
          }
          error={errors.username}
        >
          <input
            id="username"
            value={form.username}
            onChange={(event) => update("username", event.target.value)}
          />
        </Field>
        <Field
          label={windowsAuth ? "Senha da conta Windows" : "Senha"}
          hint={
            windowsAuth
              ? "Senha dessa conta, mesmo que ela não seja a que está logada. Fica no cofre, nunca no arquivo da conexão."
              : form.passwordStored
                ? "Em branco mantém a senha já guardada no cofre do Windows."
                : "A senha fica no cofre do Windows, nunca no arquivo da conexão."
          }
          error={errors.password}
        >
          <span className="password-row">
            <input
              type={showPassword ? "text" : "password"}
              value={form.password}
              autoComplete="new-password"
              onChange={(event) => update("password", event.target.value)}
            />
            <button
              type="button"
              className="icon-button"
              aria-label={showPassword ? "Ocultar senha" : "Mostrar senha"}
              onClick={() => setShowPassword((current) => !current)}
            >
              {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
            </button>
          </span>
        </Field>

        <Field label="Timeout de conexão (s)" error={errors.connectTimeoutSecs}>
          <input
            id="connectTimeoutSecs"
            type="number"
            min={1}
            max={120}
            value={form.connectTimeoutSecs}
            onChange={(event) => update("connectTimeoutSecs", Number(event.target.value))}
          />
        </Field>
        <Field
          label="Timeout de comando (s)"
          hint="Não cancela a consulta. Ela segue até terminar, até você cancelar ou até a conexão cair."
          error={errors.statementTimeoutSecs}
        >
          <input
            id="statementTimeoutSecs"
            type="number"
            min={1}
            max={3600}
            value={form.statementTimeoutSecs}
            onChange={(event) => update("statementTimeoutSecs", Number(event.target.value))}
          />
        </Field>
      </div>

      <div className="check-row">
        <label className="check">
          <input
            type="checkbox"
            checked={form.readOnly}
            onChange={(event) => update("readOnly", event.target.checked)}
          />
          <span>Conexão somente leitura</span>
        </label>
        {form.passwordStored ? (
          <label className="check">
            <input
              type="checkbox"
              checked={form.clearPassword}
              onChange={(event) => update("clearPassword", event.target.checked)}
            />
            <span>Remover senha do cofre</span>
          </label>
        ) : null}
      </div>

      <footer className="form-actions">
        <Button
          type="button"
          variant="secondary"
          busy={pending === "test"}
          disabled={pending !== null}
          title="Testar antes de salvar"
          onClick={() => void test()}
        >
          Testar conexão
        </Button>
        <span className="spacer" />
        <Button type="button" variant="ghost" onClick={onCancel} disabled={pending !== null}>
          Cancelar
        </Button>
        <Button type="submit" variant="primary" busy={pending === "save"} disabled={pending !== null}>
          Salvar conexão
        </Button>
      </footer>
    </form>
  );
}
