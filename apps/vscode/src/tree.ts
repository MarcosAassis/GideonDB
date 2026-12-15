import * as vscode from "vscode";
import type { GideonHost } from "./host";
import { selectAll, type SavedConnection } from "./sql";

interface CatalogSchema {
  name: string;
  system: boolean;
  tables: string[];
}

interface CatalogDatabase {
  name: string;
  system: boolean;
}

interface Catalog {
  schemas?: CatalogSchema[];
  databases?: CatalogDatabase[];
  truncated?: boolean;
}

type Node =
  | { kind: "connection"; connection: SavedConnection }
  | { kind: "database"; connection: SavedConnection; database: string; system: boolean }
  | { kind: "schema"; connection: SavedConnection; database: string | null; schema: string; system: boolean; tables: string[] }
  | { kind: "table"; connection: SavedConnection; database: string | null; schema: string; table: string }
  | { kind: "note"; message: string };

export type ConnectionNode = Node;

export class ConnectionTree implements vscode.TreeDataProvider<Node>, vscode.Disposable {
  private readonly change = new vscode.EventEmitter<Node | undefined>();
  readonly onDidChangeTreeData = this.change.event;

  constructor(
    private readonly host: GideonHost,
    private readonly list: () => Promise<SavedConnection[]>,
  ) {}

  dispose(): void {
    this.change.dispose();
  }

  refresh(): void {
    this.change.fire(undefined);
  }

  getTreeItem(node: Node): vscode.TreeItem {
    if (node.kind === "note") {
      const item = new vscode.TreeItem(node.message);
      item.iconPath = new vscode.ThemeIcon("info");
      return item;
    }
    if (node.kind === "connection") {
      const item = new vscode.TreeItem(node.connection.name, vscode.TreeItemCollapsibleState.Collapsed);
      const database = node.connection.database ? ` · ${node.connection.database}` : "";
      item.description = `${node.connection.engine}${database}`;
      item.tooltip = `${node.connection.username}@${node.connection.host}:${node.connection.port}`;
      item.iconPath = new vscode.ThemeIcon("server");
      item.contextValue = "connection";
      return item;
    }
    if (node.kind === "database") {
      const item = new vscode.TreeItem(node.database, vscode.TreeItemCollapsibleState.Collapsed);
      item.description = node.system ? "sistema" : "";
      item.iconPath = new vscode.ThemeIcon("database");
      return item;
    }
    if (node.kind === "schema") {
      const item = new vscode.TreeItem(node.schema, vscode.TreeItemCollapsibleState.Collapsed);
      item.description = node.system ? "sistema" : "";
      item.iconPath = new vscode.ThemeIcon("symbol-namespace");
      return item;
    }
    const item = new vscode.TreeItem(node.table);
    item.iconPath = new vscode.ThemeIcon("table");
    item.command = {
      command: "gideondb.openTable",
      title: "Abrir SELECT da tabela",
      arguments: [selectAll(node.connection.engine, node.schema, node.table), {
        connectionId: node.connection.id,
        name: node.connection.name,
        engine: node.connection.engine,
        database: node.database ?? node.connection.database,
        readOnly: node.connection.readOnly,
      }],
    };
    return item;
  }

  async getChildren(node?: Node): Promise<Node[]> {
    try {
      if (!node) return await this.connections();
      if (node.kind === "connection") return await this.connectionChildren(node.connection);
      if (node.kind === "database") return await this.schemas(node.connection, node.database);
      if (node.kind === "schema") return this.tables(node);
      return [];
    } catch (error) {
      const message = error instanceof Error ? error.message : "Falha ao ler o catálogo.";
      return [{ kind: "note", message }];
    }
  }

  private async connections(): Promise<Node[]> {
    const rows = await this.list();
    return rows.map((connection) => ({ kind: "connection", connection }));
  }

  private async connectionChildren(connection: SavedConnection): Promise<Node[]> {
    const catalog = asCatalog(await this.host.listCatalog(connection.id));
    if (catalog.databases && catalog.databases.length > 0) {
      return catalog.databases.map((database) => ({
        kind: "database",
        connection,
        database: database.name,
        system: database.system,
      }));
    }
    return this.schemaNodes(connection, null, catalog);
  }

  private async schemas(connection: SavedConnection, database: string): Promise<Node[]> {
    return this.schemaNodes(connection, database, asCatalog(await this.host.listCatalog(connection.id, database)));
  }

  private schemaNodes(connection: SavedConnection, database: string | null, catalog: Catalog): Node[] {
    const schemas = catalog.schemas ?? [];
    if (schemas.length === 0) return [{ kind: "note", message: "Nenhum schema encontrado." }];
    const nodes: Node[] = schemas.map((schema) => ({
      kind: "schema",
      connection,
      database,
      schema: schema.name,
      system: schema.system,
      tables: schema.tables ?? [],
    }));
    if (catalog.truncated) nodes.push({ kind: "note", message: "A lista de tabelas foi limitada." });
    return nodes;
  }

  private tables(node: Extract<Node, { kind: "schema" }>): Node[] {
    if (node.tables.length === 0) return [{ kind: "note", message: "Nenhuma tabela." }];
    return node.tables.map((table) => ({
      kind: "table",
      connection: node.connection,
      database: node.database,
      schema: node.schema,
      table,
    }));
  }
}

function asCatalog(value: unknown): Catalog {
  if (!value || typeof value !== "object") throw new Error("O host não devolveu o catálogo.");
  return value as Catalog;
}
