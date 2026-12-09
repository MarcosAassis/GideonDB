import type { Catalog, TableColumnsInput } from "@gideondb/contracts";

type TableName = Omit<TableColumnsInput, "id">;

/** Um escopo por conexão, substituído em refresh ou ao trocar de sessão. */
export class CatalogScope {
  private readonly databases = new Map<string, Promise<Catalog | undefined>>();
  private readonly columns = new Map<string, Promise<string[] | undefined>>();
  private readonly readDatabase: (database: string) => Promise<Catalog>;
  private readonly readColumns: (table: TableName) => Promise<string[]>;
  private open = true;

  constructor(
    readDatabase: (database: string) => Promise<Catalog>,
    readColumns: (table: TableName) => Promise<string[]>,
  ) {
    this.readDatabase = readDatabase;
    this.readColumns = readColumns;
  }

  get valid() {
    return this.open;
  }

  invalidate() {
    this.open = false;
    this.databases.clear();
    this.columns.clear();
  }

  database(name: string) {
    return this.read(this.databases, name, async () => {
      const catalog = await this.readDatabase(name);
      if (catalog.currentDatabase !== name) {
        throw new Error("O catálogo recebido não corresponde ao banco solicitado.");
      }
      return catalog;
    });
  }

  tableColumns(table: TableName) {
    return this.read(this.columns, JSON.stringify([table.database, table.schema, table.table]), () => this.readColumns(table));
  }

  private read<T>(cache: Map<string, Promise<T | undefined>>, key: string, load: () => Promise<T>) {
    if (!this.open) {
      return Promise.resolve(undefined);
    }
    const cached = cache.get(key);
    if (cached) {
      return cached;
    }
    const pending = Promise.resolve().then(() => this.open ? load() : undefined).then(
      (result) => this.open ? result : undefined,
      (error: unknown) => {
        cache.delete(key);
        if (this.open) throw error;
        return undefined;
      },
    );
    cache.set(key, pending);
    return pending;
  }
}
