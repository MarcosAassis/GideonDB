import * as vscode from "vscode";
import { askConnection } from "./connectionForm";
import { GideonHost } from "./host";
import { findHost, type HostHints } from "./locate";
import { hostRow, LocalStore, type ConnectionOrigin } from "./localStore";
import { QueryPanels } from "./queryScreen";
import type { QueryBinding, SavedConnection } from "./sql";
import { ConnectionTree, type ConnectionNode } from "./tree";

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel("GideonDB");
  const store = new LocalStore(context);
  const hints = (): HostHints => {
    const settings = vscode.workspace.getConfiguration("gideondb");
    return {
      hostRoot: settings.get<string>("driverHost") ?? "",
      nodePath: settings.get<string>("nodePath") ?? "",
    };
  };
  const available = () => findHost(process.env, hints()) !== null;
  const host = new GideonHost(output, () => findHost(process.env, hints()), context.asAbsolutePath("host/editor.mjs"), {
    mode: () => store.origin(available()),
    listLocal: () => store.listSaved(),
    localAuth: async (id) => {
      const connection = store.get(id);
      if (!connection) return null;
      return { connection: hostRow(connection), password: await store.password(id) };
    },
  });
  const tree = new ConnectionTree(host, () => host.listConnections());
  const queries = new QueryPanels(host, vscode.Uri.file(context.asAbsolutePath("media/icon.png")), (active) => {
    void vscode.commands.executeCommand("setContext", "gideondb.queryActive", active);
  });
  const view = vscode.window.createTreeView("gideondb.connections", { treeDataProvider: tree });

  const applyOrigin = (origin: ConnectionOrigin) => {
    view.description = origin === "app" ? "Aplicativo" : "Extensão";
    void vscode.commands.executeCommand("setContext", "gideondb.local", origin === "local");
    tree.refresh();
  };
  applyOrigin(store.origin(available()));

  context.subscriptions.push(
    output,
    tree,
    queries,
    view,
    { dispose: () => host.stop() },
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("gideondb")) host.restart();
    }),
    vscode.commands.registerCommand("gideondb.refresh", () => tree.refresh()),
    vscode.commands.registerCommand("gideondb.switchOrigin", () => report(switchOrigin(store, available(), host, applyOrigin))),
    vscode.commands.registerCommand("gideondb.addConnection", () => report(saveConnection(store, host, tree))),
    vscode.commands.registerCommand("gideondb.editConnection", (node?: ConnectionNode) => report(editConnection(store, host, tree, node))),
    vscode.commands.registerCommand("gideondb.deleteConnection", (node?: ConnectionNode) => report(deleteConnection(store, host, tree, node))),
    vscode.commands.registerCommand("gideondb.newQuery", () => report(openQuery(host, queries, store, available()))),
    vscode.commands.registerCommand("gideondb.openTable", (sql?: string, binding?: QueryBinding) => {
      if (!sql || !binding) return;
      return report(queries.open(sql, binding));
    }),
    vscode.commands.registerCommand("gideondb.run", () => queries.requestRun()),
  );
}

export function deactivate(): void {
  void vscode.commands.executeCommand("setContext", "gideondb.queryActive", false);
}

function report(work: Promise<unknown>): Promise<void> {
  return work.then(() => undefined, (error: unknown) => {
    const message = error instanceof Error ? error.message : "Falha ao consultar.";
    void vscode.window.showErrorMessage(message);
  });
}

async function switchOrigin(
  store: LocalStore,
  appAvailable: boolean,
  host: GideonHost,
  apply: (origin: ConnectionOrigin) => void,
): Promise<void> {
  const current = store.origin(appAvailable);
  const picked = await vscode.window.showQuickPick([
    { label: "Aplicativo GideonDB", description: current === "app" ? "em uso" : "", detail: "Usa as conexões e senhas salvas no aplicativo.", id: "app" as const },
    { label: "Esta extensão", description: current === "local" ? "em uso" : "", detail: "Cria conexões aqui. A senha fica no cofre do editor.", id: "local" as const },
  ], { title: "Origem das conexões", ignoreFocusOut: true });
  if (!picked || picked.id === current) return;
  await store.setOrigin(picked.id);
  host.restart();
  apply(picked.id);
}

async function saveConnection(store: LocalStore, host: GideonHost, tree: ConnectionTree, current?: Parameters<typeof askConnection>[1]): Promise<void> {
  const drafted = await askConnection(store, current);
  if (!drafted) return;
  await store.save(drafted.connection, drafted.password);
  host.restart();
  tree.refresh();
}

async function editConnection(store: LocalStore, host: GideonHost, tree: ConnectionTree, node?: ConnectionNode): Promise<void> {
  const current = node?.kind === "connection" ? store.get(node.connection.id) : undefined;
  if (!current) return;
  await saveConnection(store, host, tree, current);
}

async function deleteConnection(store: LocalStore, host: GideonHost, tree: ConnectionTree, node?: ConnectionNode): Promise<void> {
  if (node?.kind !== "connection") return;
  const choice = await vscode.window.showWarningMessage(`Excluir a conexão ${node.connection.name}?`, { modal: true }, "Excluir");
  if (choice !== "Excluir") return;
  await store.remove(node.connection.id);
  host.restart();
  tree.refresh();
}

async function openQuery(host: GideonHost, queries: QueryPanels, store: LocalStore, appAvailable: boolean): Promise<void> {
  const rows = await host.listConnections();
  if (rows.length === 0) {
    const local = store.origin(appAvailable) === "local";
    void vscode.window.showInformationMessage(local
      ? "Nenhuma conexão nesta extensão. Use Nova conexão."
      : "Nenhuma conexão salva no GideonDB.");
    return;
  }
  const picked = await vscode.window.showQuickPick(rows.map((row) => ({
    label: row.name,
    description: `${row.engine}${row.database ? ` · ${row.database}` : ""}`,
    row,
  })), { title: "Conexão da consulta" });
  if (!picked) return;
  await queries.open("", bindingOf(picked.row));
}

function bindingOf(row: SavedConnection): QueryBinding {
  return {
    connectionId: row.id,
    name: row.name,
    engine: row.engine,
    database: row.database,
    readOnly: row.readOnly,
  };
}
