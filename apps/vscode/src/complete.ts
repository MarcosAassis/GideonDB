import type { Catalog } from "@gideondb/contracts";
import { completeSql } from "../../desktop/src/features/query/autocomplete";
import { CatalogScope } from "../../desktop/src/features/query/catalogScope";
import type { GideonHost } from "./host";
import type { QueryBinding } from "./sql";

export interface CompletionCache {
  catalog: Catalog | null;
  ready: boolean;
  scope: CatalogScope | null;
  key: string;
  loading: Promise<void> | null;
}

export interface SqlSuggestion {
  label: string;
  insertText: string;
  kind: string;
  detail?: string;
}

export function emptyCompletion(): CompletionCache {
  return { catalog: null, ready: false, scope: null, key: "", loading: null };
}

export function dropCompletion(cache: CompletionCache): void {
  cache.scope?.invalidate();
  cache.scope = null;
  cache.catalog = null;
  cache.ready = false;
  cache.key = "";
  cache.loading = null;
}

export async function suggestSql(
  host: GideonHost,
  binding: QueryBinding,
  cache: CompletionCache,
  sql: string,
  offset: number,
): Promise<{ items: SqlSuggestion[]; start: number; end: number }> {
  const key = `${binding.connectionId}\n${binding.database ?? ""}`;
  if (!cache.ready || cache.key !== key || !cache.scope) {
    if (!cache.loading || cache.key !== key) {
      dropCompletion(cache);
      cache.key = key;
      const scope = new CatalogScope(
        async (database) => asCatalog(await host.listCatalog(binding.connectionId, database)),
        async (table) => asColumns(await host.listColumns(binding.connectionId, table.schema, table.table, table.database)),
      );
      cache.scope = scope;
      cache.loading = host.listCatalog(binding.connectionId).then(
        (value) => { if (cache.key === key) cache.catalog = asCatalog(value); },
        () => { if (cache.key === key) cache.catalog = null; },
      ).then(() => { if (cache.key === key) cache.ready = true; }, () => {
        if (cache.key === key) {
          cache.catalog = null;
          cache.ready = true;
        }
      });
    }
    await cache.loading;
    if (cache.key !== key || !cache.scope) return { items: [], start: offset, end: offset };
  }
  const result = await completeSql(sql, offset, {
    engine: binding.engine,
    database: binding.engine === "sqlserver" ? binding.database : null,
    catalog: cache.catalog,
    scope: cache.scope ?? undefined,
  });
  return {
    start: result.start,
    end: result.end,
    items: result.items.map((item) => ({
      label: item.label,
      insertText: item.insertText,
      kind: item.kind,
      detail: item.detail,
    })),
  };
}

function asCatalog(value: unknown): Catalog {
  if (!value || typeof value !== "object" || !("schemas" in value) || !Array.isArray(value.schemas)) {
    throw new Error("O host não devolveu o catálogo.");
  }
  return value as Catalog;
}

function asColumns(value: unknown): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new Error("O host não devolveu as colunas.");
  }
  return value;
}
