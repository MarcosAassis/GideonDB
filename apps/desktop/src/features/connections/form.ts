import type {
  AppSettings,
  Connection,
  Engine,
  OracleConnectionMode,
  SaveConnectionInput,
  SqlServerAuthMode,
  SslMode,
  TestConnectionInput,
} from "@gideondb/contracts";
import { engineProfiles } from "@gideondb/dialects";

export interface FormState {
  id: string | null;
  groupId: string | null;
  name: string;
  engine: Engine;
  host: string;
  port: number;
  databaseName: string;
  schemaName: string;
  serviceName: string;
  sid: string;
  connectionMode: OracleConnectionMode;
  username: string;
  sslMode: SslMode;
  authMode: SqlServerAuthMode;
  encrypt: boolean;
  trustServerCertificate: boolean;
  readOnly: boolean;
  connectTimeoutSecs: number;
  statementTimeoutSecs: number;
  password: string;
  clearPassword: boolean;
  passwordStored: boolean;
}

export function emptyFormState(settings: AppSettings, groupId: string | null): FormState {
  return {
    id: null,
    groupId,
    name: "",
    engine: "postgres",
    host: "",
    port: engineProfiles.postgres.defaultPort,
    databaseName: "",
    schemaName: "public",
    serviceName: "",
    sid: "",
    connectionMode: "service",
    username: "",
    sslMode: "disable",
    authMode: "sql",
    encrypt: true,
    trustServerCertificate: false,
    readOnly: false,
    connectTimeoutSecs: settings.connectTimeoutSecs,
    statementTimeoutSecs: settings.statementTimeoutSecs,
    password: "",
    clearPassword: false,
    passwordStored: false,
  };
}

export function formFromConnection(connection: Connection): FormState {
  return {
    id: connection.id,
    groupId: connection.groupId,
    name: connection.name,
    engine: connection.engine,
    host: connection.host,
    port: connection.port,
    databaseName: connection.databaseName ?? "",
    schemaName: connection.schemaName ?? "",
    serviceName: connection.serviceName ?? "",
    sid: connection.sid ?? "",
    connectionMode: connection.connectionMode ?? "service",
    username: connection.username,
    sslMode: connection.sslMode ?? (connection.engine === "mysql" ? "verify-full" : "disable"),
    authMode: connection.authMode ?? "sql",
    encrypt: connection.encrypt,
    trustServerCertificate: connection.trustServerCertificate,
    readOnly: connection.readOnly,
    connectTimeoutSecs: connection.connectTimeoutSecs,
    statementTimeoutSecs: connection.statementTimeoutSecs,
    password: "",
    clearPassword: false,
    passwordStored: connection.passwordStored,
  };
}

export function withEngine(form: FormState, engine: Engine): FormState {
  const previousDefault = engineProfiles[form.engine].defaultPort;
  const nextDefault = engineProfiles[engine].defaultPort;
  return {
    ...form,
    engine,
    port: form.port === previousDefault ? nextDefault : form.port,
    schemaName: engine === "postgres"
      ? (form.schemaName.trim() === "" ? "public" : form.schemaName)
      : "",
    sslMode: engine === "mysql" && form.engine !== "mysql" ? "verify-full" :
      engine === "postgres" && form.engine === "mysql" ? "disable" : form.sslMode,
    connectionMode: engine === "oracle" ? form.connectionMode : form.connectionMode,
    authMode: engine === "sqlserver" ? form.authMode : form.authMode,
    encrypt: engine === "sqlserver" ? true : form.encrypt,
  };
}

export function validateForm(form: FormState): Record<string, string> {
  const errors: Record<string, string> = {};
  if (form.name.trim() === "") {
    errors.name = "Informe o nome da conexão.";
  } else if ([...form.name.trim()].length > 120) {
    errors.name = "O nome pode ter no máximo 120 caracteres.";
  }
  if (form.host.trim() === "") {
    errors.host = "Informe o host.";
  }
  if (!Number.isInteger(form.port) || form.port < 1 || form.port > 65535) {
    errors.port = "A porta precisa estar entre 1 e 65535.";
  }
  if (form.connectTimeoutSecs < 1 || form.connectTimeoutSecs > 120) {
    errors.connectTimeoutSecs = "Use um valor entre 1 e 120 segundos.";
  }
  if (form.statementTimeoutSecs < 1 || form.statementTimeoutSecs > 3600) {
    errors.statementTimeoutSecs = "Use um valor entre 1 e 3600 segundos.";
  }

  if (form.engine === "postgres") {
    if (form.databaseName.trim() === "") {
      errors.databaseName = "Informe o database.";
    }
  }
  if ((form.engine === "postgres" || form.engine === "mysql") && form.username.trim() === "") {
    errors.username = "Informe o usuário.";
  }
  if (form.engine === "oracle") {
    if (form.username.trim() === "") {
      errors.username = "Informe o usuário.";
    }
    if (form.connectionMode === "service" && form.serviceName.trim() === "") {
      errors.serviceName = "Informe o service name.";
    }
    if (form.connectionMode === "sid" && form.sid.trim() === "") {
      errors.sid = "Informe o SID.";
    }
  }
  if (form.engine === "sqlserver" && form.authMode === "sql" && form.username.trim() === "") {
    errors.username = "Informe o usuário.";
  }
  if (form.engine === "sqlserver" && form.authMode === "windows" && !windowsAccountOk(form.username)) {
    errors.username = "Informe a conta como DOMINIO\\usuario. Pode ser diferente da conta logada neste computador.";
  }
  if (
    form.engine === "sqlserver" &&
    form.authMode === "windows" &&
    !form.passwordStored &&
    form.password.trim() === ""
  ) {
    errors.password = "Informe a senha dessa conta do Windows.";
  }
  return errors;
}

function windowsAccountOk(username: string): boolean {
  const value = username.trim();
  const slash = value.includes("\\") ? value.indexOf("\\") : value.indexOf("/");
  if (slash >= 0) {
    const domain = value.slice(0, slash).trim();
    const user = value.slice(slash + 1).trim();
    return domain !== "" && user !== "" && !user.includes("\\") && !user.includes("/") && !user.includes("@");
  }
  const at = value.lastIndexOf("@");
  if (at <= 0 || at >= value.length - 1) {
    return false;
  }
  const user = value.slice(0, at).trim();
  const domain = value.slice(at + 1).trim();
  return user !== "" && domain !== "" && !user.includes("@");
}

function blank(value: string): string | null {
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

export function toSaveInput(form: FormState): SaveConnectionInput {
  return {
    id: form.id,
    groupId: form.groupId,
    name: form.name.trim(),
    engine: form.engine,
    host: form.host.trim(),
    port: form.port,
    databaseName: blank(form.databaseName),
    schemaName: form.engine === "postgres" ? blank(form.schemaName) : null,
    serviceName: blank(form.serviceName),
    sid: blank(form.sid),
    connectionMode: form.engine === "oracle" ? form.connectionMode : null,
    username: form.username.trim(),
    sslMode: form.engine === "postgres" || form.engine === "mysql" ? form.sslMode : null,
    authMode: form.engine === "sqlserver" ? form.authMode : null,
    encrypt: form.encrypt,
    trustServerCertificate: form.trustServerCertificate,
    readOnly: form.readOnly,
    connectTimeoutSecs: form.connectTimeoutSecs,
    statementTimeoutSecs: form.statementTimeoutSecs,
    password: form.password === "" ? null : form.password,
    clearPassword: form.clearPassword,
  };
}

export function toTestInput(form: FormState): TestConnectionInput {
  return {
    ...toSaveInput(form),
    useStoredPassword: form.password === "" && form.passwordStored && !form.clearPassword,
  };
}
