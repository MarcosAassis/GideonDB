import type { Engine } from "@gideondb/contracts";

/**
 * Identidade, portas e palavras-chave de cada banco.
 * A interface consulta este pacote em vez de espalhar números e rótulos.
 * O autocomplete do editor usa estas palavras e o catálogo da sessão.
 */
export interface EngineProfile {
  readonly engine: Engine;
  readonly label: string;
  readonly shortLabel: string;
  readonly defaultPort: number;
  /** Fase em que o driver real passa a aceitar teste e sessão. */
  readonly livePhase: 1 | 3;
}

export const engineProfiles: Record<Engine, EngineProfile> = {
  postgres: {
    engine: "postgres",
    label: "PostgreSQL",
    shortLabel: "PG",
    defaultPort: 5432,
    livePhase: 1,
  },
  oracle: {
    engine: "oracle",
    label: "Oracle Database",
    shortLabel: "ORA",
    defaultPort: 1521,
    livePhase: 3,
  },
  sqlserver: {
    engine: "sqlserver",
    label: "SQL Server",
    shortLabel: "MS",
    defaultPort: 1433,
    livePhase: 3,
  },
  mysql: {
    engine: "mysql",
    label: "MySQL",
    shortLabel: "MY",
    defaultPort: 3306,
    livePhase: 3,
  },
};

export const engineOrder: readonly Engine[] = ["postgres", "oracle", "sqlserver", "mysql"];

export function engineIsAvailable(engine: Engine): boolean {
  return engineProfiles[engine].livePhase <= 3;
}

export function engineLabel(engine: Engine): string {
  return engineProfiles[engine].label;
}

const commonKeywords = [
  "select", "from", "where", "and", "or", "not", "in", "is", "null", "insert", "into", "values",
  "update", "set", "delete", "create", "table", "alter", "drop", "index", "view", "join", "left",
  "right", "inner", "outer", "full", "on", "group", "by", "order", "having", "offset",
  "as", "distinct", "union", "all", "case", "when", "then", "else", "end", "with",
  "begin", "commit", "rollback", "primary", "key", "foreign", "references", "constraint",
  "default", "unique", "check", "exists", "between", "like", "cast", "coalesce", "nullif",
  "count", "sum", "avg", "min", "max", "over", "partition", "asc", "desc", "cross",
  "truncate", "replace", "schema", "only", "fetch", "next", "rows", "integer", "varchar",
  "date", "numeric", "merge",
];

export const postgresKeywords: readonly string[] = [
  ...commonKeywords, "limit", "recursive", "returning", "explain", "analyze", "show", "true",
  "false", "ilike", "using", "lateral", "conflict", "do", "nothing", "excluded", "cascade",
  "restrict", "if", "database", "window", "filter", "interval", "boolean", "bigint", "text",
  "timestamp", "serial", "materialized", "jsonb", "distinct on",
];

export const engineKeywords: Record<Engine, readonly string[]> = {
  postgres: postgresKeywords,
  oracle: [
    ...commonKeywords, "nvl", "nvl2", "rownum", "rowid", "dual", "connect by", "start with",
    "prior", "minus", "decode", "listagg", "sysdate", "systimestamp", "number", "varchar2",
    "timestamp", "interval", "returning", "using", "cascade", "explain plan", "materialized",
  ],
  sqlserver: [
    ...commonKeywords, "top", "output", "apply", "cross apply", "outer apply", "isnull",
    "getdate", "sysdatetime", "nvarchar", "bit", "bigint", "uniqueidentifier", "datetime2",
    "dbo", "use", "database", "declare", "exec", "execute", "try_cast", "try_convert",
    "pivot", "unpivot", "identity", "if", "nocount", "using",
  ],
  mysql: [
    ...commonKeywords, "limit", "recursive", "explain", "show", "describe", "use", "database",
    "ifnull", "group_concat", "auto_increment", "unsigned", "duplicate", "key", "engine",
    "json_extract", "datetime", "timestamp", "bigint", "text", "boolean", "true", "false",
  ],
};
