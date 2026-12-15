import * as vscode from "vscode";
import { newId, type Engine, type LocalConnection, type LocalStore } from "./localStore";

const PORTS: Record<Engine, number> = { postgres: 5432, oracle: 1521, sqlserver: 1433, mysql: 3306 };

export async function askConnection(store: LocalStore, current?: LocalConnection): Promise<{ connection: LocalConnection; password: string } | undefined> {
  const name = await askText("Nome da conexão", current?.name, "DW, ERP, homologação");
  if (!name) return undefined;
  const duplicate = store.list().some((item) => item.id !== current?.id && item.name.localeCompare(name, "pt-BR", { sensitivity: "accent" }) === 0);
  if (duplicate) {
    void vscode.window.showWarningMessage("Já existe uma conexão com esse nome nesta extensão.");
    return undefined;
  }
  const engine = await askEngine(current?.engine);
  if (!engine) return undefined;
  const host = await askText("Servidor", current?.host ?? "localhost", "localhost");
  if (!host) return undefined;
  const port = await askPort(current?.port ?? PORTS[engine]);
  if (port === undefined) return undefined;
  const oracleMode = engine === "oracle"
    ? await askPick("Oracle", [
      { label: "Service name", id: "service" as const },
      { label: "SID", id: "sid" as const },
    ], current?.connectionMode === "sid" ? "sid" : "service")
    : null;
  if (engine === "oracle" && !oracleMode) return undefined;
  const databaseLabel = engine === "oracle" ? (oracleMode === "sid" ? "SID" : "Service name") : "Banco";
  const database = await askText(databaseLabel, current?.database ?? "", engine === "oracle" ? "ORCL" : "app", true);
  if (database === undefined) return undefined;
  const authMode = engine === "sqlserver"
    ? await askPick("Autenticação", [
      { label: "Usuário e senha", id: "sql" as const },
      { label: "Windows", id: "windows" as const },
    ], current?.authMode === "windows" ? "windows" : "sql")
    : "sql";
  if (!authMode) return undefined;
  const username = authMode === "windows" ? "" : await askText("Usuário", current?.username, "usuario");
  if (username === undefined) return undefined;
  const password = authMode === "windows"
    ? ""
    : await vscode.window.showInputBox({
      title: "GideonDB",
      prompt: current ? "Senha. Deixe em branco para manter a atual." : "Senha",
      password: true,
      ignoreFocusOut: true,
    });
  if (password === undefined) return undefined;
  if (!current && authMode !== "windows" && password === "") {
    void vscode.window.showWarningMessage("Informe a senha desta conexão.");
    return undefined;
  }
  const sslMode = engine === "postgres" || engine === "mysql"
    ? await askPick("SSL", [
      { label: "Desligado", id: "disable" as const },
      { label: "Exigir", id: "require" as const },
      { label: "Verificar certificado", id: "verify-full" as const },
    ], current?.sslMode ?? (engine === "mysql" ? "verify-full" : "disable"))
    : "disable";
  if (!sslMode) return undefined;
  const encrypt = engine === "sqlserver" ? await askYesNo("Criptografar a conexão", current?.encrypt ?? true) : false;
  if (encrypt === undefined) return undefined;
  const trust = engine === "sqlserver" ? await askYesNo("Confiar no certificado do servidor", current?.trustServerCertificate ?? false) : false;
  if (trust === undefined) return undefined;
  const readOnly = await askYesNo("Somente leitura", current?.readOnly ?? false);
  if (readOnly === undefined) return undefined;
  return {
    password,
    connection: {
      id: current?.id ?? newId(),
      name,
      engine,
      host,
      port,
      database: database === "" ? null : database,
      username: username ?? "",
      readOnly,
      authMode: engine === "sqlserver" ? authMode : "sql",
      sslMode,
      encrypt,
      trustServerCertificate: trust,
      connectionMode: engine === "oracle" ? oracleMode ?? "service" : null,
      schemaName: current?.schemaName ?? null,
      connectTimeoutSecs: current?.connectTimeoutSecs ?? 15,
      statementTimeoutSecs: current?.statementTimeoutSecs ?? 30,
    },
  };
}

async function askEngine(current?: Engine): Promise<Engine | undefined> {
  const picked = await askPick("Motor", [
    { label: "PostgreSQL", id: "postgres" as const },
    { label: "Oracle", id: "oracle" as const },
    { label: "SQL Server", id: "sqlserver" as const },
    { label: "MySQL", id: "mysql" as const },
  ], current);
  return picked;
}

async function askText(title: string, value?: string | null, placeHolder?: string, allowEmpty = false): Promise<string | undefined> {
  const text = await vscode.window.showInputBox({
    title: "GideonDB",
    prompt: title,
    value: value ?? "",
    placeHolder,
    ignoreFocusOut: true,
    validateInput: (input) => allowEmpty || input.trim() !== "" ? undefined : "Preencha este campo.",
  });
  if (text === undefined) return undefined;
  return text.trim();
}

async function askPort(value: number): Promise<number | undefined> {
  const text = await askText("Porta", String(value), "5432");
  if (text === undefined) return undefined;
  const port = Number(text);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    void vscode.window.showWarningMessage("A porta precisa ser um número de 1 a 65535.");
    return undefined;
  }
  return port;
}

async function askYesNo(title: string, current: boolean): Promise<boolean | undefined> {
  return askPick(title, [
    { label: "Sim", id: true },
    { label: "Não", id: false },
  ], current);
}

async function askPick<T extends string | boolean>(
  title: string,
  choices: { label: string; id: T }[],
  current?: T,
): Promise<T | undefined> {
  const picked = await vscode.window.showQuickPick(choices.map((choice) => ({
    label: choice.label,
    description: choice.id === current ? "atual" : undefined,
    id: choice.id,
  })), { title: `GideonDB · ${title}`, ignoreFocusOut: true });
  return picked?.id;
}
