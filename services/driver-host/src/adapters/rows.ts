import type { Catalog, CatalogSchema, QueryColumn, QueryPage } from "@gideondb/contracts";

const CELL_CAP = 2000;
export const CATALOG_LIMIT = 4000;

export interface QueryResult {
  rows: Array<Record<string, unknown>>;
  fields?: Array<{ name: string; dataType?: string }>;
  command?: string;
  rowCount?: number | null;
}

export interface ActiveQuery {
  id: string;
  command: string;
  columns: QueryColumn[];
  rows: Array<Array<string | null>>;
  pageSize: number;
  done: boolean;
  truncated: boolean;
  closed: boolean;
  cancelRequested: boolean;
}

export function formatCell(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === "object" && value && "getData" in value) {
    return "[lob]";
  }
  let text: string;
  if (value instanceof Date) {
    text = value.toISOString();
  } else if (typeof value === "bigint") {
    text = value.toString();
  } else if (Buffer.isBuffer(value)) {
    text = `\\x${value.toString("hex")}`;
  } else if (typeof value === "object") {
    text = JSON.stringify(value);
  } else {
    text = String(value);
  }
  return text.length > CELL_CAP ? `${text.slice(0, CELL_CAP)}…` : text;
}

export function columnsFrom(result: QueryResult): QueryColumn[] {
  if (result.fields && result.fields.length > 0) {
    return result.fields.map((field) => ({
      name: field.name,
      dataType: field.dataType || "text",
    }));
  }
  const first = result.rows[0];
  if (!first) {
    return [];
  }
  return Object.keys(first).map((name) => ({ name, dataType: "text" }));
}

export function cellAt(row: Record<string, unknown>, name: string): unknown {
  if (name in row) {
    return row[name];
  }
  const upper = name.toUpperCase();
  if (upper in row) {
    return row[upper];
  }
  const lower = name.toLowerCase();
  if (lower in row) {
    return row[lower];
  }
  return undefined;
}

export function matrix(result: QueryResult, columns: QueryColumn[]): Array<Array<string | null>> {
  return result.rows.map((row) => columns.map((column) => formatCell(cellAt(row, column.name))));
}

export function pageOf(active: ActiveQuery, offset: number, durationMs: number): QueryPage {
  return {
    queryId: active.id,
    columns: active.columns,
    rows: active.rows.slice(offset, offset + active.pageSize),
    rowCount: active.done ? active.rows.length : null,
    fetched: active.rows.length,
    pageSize: active.pageSize,
    offset,
    truncated: active.truncated,
    done: active.done,
    durationMs,
    command: active.command,
  };
}

export function groupCatalog(
  rows: Array<Record<string, unknown>>,
  isSystem: (name: string) => boolean,
): Catalog {
  const truncated = rows.length > CATALOG_LIMIT;
  const source = truncated ? rows.slice(0, CATALOG_LIMIT) : rows;
  const grouped = new Map<string, CatalogSchema>();
  for (const row of source) {
    const raw = cellAt(row, "schema_name");
    const name = typeof raw === "string" ? raw : "";
    if (!name) {
      continue;
    }
    let schema = grouped.get(name);
    if (!schema) {
      schema = { name, system: isSystem(name), tables: [] };
      grouped.set(name, schema);
    }
    const table = cellAt(row, "table_name");
    if (typeof table === "string" && table !== "") {
      schema.tables.push(table);
    }
  }
  const schemas = [...grouped.values()].sort((left, right) => left.name.localeCompare(right.name));
  for (const schema of schemas) {
    schema.tables.sort((left, right) => left.localeCompare(right));
  }
  return { schemas, truncated };
}

export async function takeRows(
  active: ActiveQuery,
  getRows: (count: number) => Promise<QueryResult>,
): Promise<void> {
  if (active.done) {
    return;
  }
  const result = await getRows(active.pageSize);
  if (active.columns.length === 0) {
    active.columns = columnsFrom(result);
  }
  active.rows.push(...matrix(result, active.columns));
  if (result.rows.length < active.pageSize) {
    active.done = true;
  }
}

export function versionOf(row: Record<string, unknown> | undefined): string {
  if (!row) {
    return "";
  }
  const value = cellAt(row, "version");
  return typeof value === "string" ? value.trim() : String(value ?? "").trim();
}
