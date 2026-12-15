export interface SavedConnection {
  id: string;
  name: string;
  engine: "postgres" | "oracle" | "sqlserver" | "mysql";
  host: string;
  port: number;
  database: string | null;
  username: string;
  readOnly: boolean;
  passwordStored: boolean;
  authMode: string | null;
}

export interface QueryBinding {
  connectionId: string;
  name: string;
  engine: SavedConnection["engine"];
  database: string | null;
  readOnly: boolean;
}

export function quoteIdent(engine: SavedConnection["engine"], name: string): string {
  if (engine === "mysql") return `\`${name.replaceAll("`", "``")}\``;
  if (engine === "sqlserver") return `[${name.replaceAll("]", "]]")}]`;
  return `"${name.replaceAll("\"", "\"\"")}"`;
}

export function selectAll(engine: SavedConnection["engine"], schema: string, table: string): string {
  return `SELECT *\nFROM ${quoteIdent(engine, schema)}.${quoteIdent(engine, table)}`;
}
