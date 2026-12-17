import type { Engine } from "@gideondb/contracts";
import { createMysqlAdapter } from "./mysql.js";
import { createOracleAdapter } from "./oracle.js";
import { readConfig, readConnectionId, readDatabase, readEngine, readOffset, readOptionalDatabase, readPageSize, readQueryId, readSql, readTableColumns } from "./parse.js";
import { shareConnection } from "./pool.js";
import { createPostgresAdapter, type PgFactory } from "./postgres.js";
import { createSqlServerAdapter } from "./sqlserver.js";
import { DriverError, type SessionAdapter } from "./types.js";

export interface HostRegistry {
  call(method: string, params: unknown): Promise<unknown>;
}

export function createRegistry(postgresFactory?: PgFactory): HostRegistry {
  const adapters: Record<Engine, SessionAdapter> = {
    postgres: shareConnection("postgres", () => createPostgresAdapter(postgresFactory)),
    oracle: shareConnection("oracle", () => createOracleAdapter()),
    sqlserver: shareConnection("sqlserver", () => createSqlServerAdapter()),
    mysql: shareConnection("mysql", () => createMysqlAdapter()),
  };

  return {
    async call(method, params) {
      if (method === "ping") {
        return { pong: true };
      }
      if (method === "listSessions") {
        const connectionIds = [...new Set(Object.values(adapters).flatMap((adapter) => adapter.listSessions()))];
        return { connectionIds };
      }

      const engine = readEngine(params);
      const adapter = adapters[engine];
      if (method === "testConnection") {
        return adapter.testConnection(readConfig(params));
      }
      if (method === "connect") {
        return adapter.connect(readConnectionId(params), readConfig(params));
      }
      if (method === "disconnect") {
        const connectionId = readConnectionId(params);
        await adapter.disconnect(connectionId);
        return { connectionId };
      }
      if (method === "executeQuery") {
        return adapter.executeQuery(
          readConnectionId(params),
          readQueryId(params),
          readSql(params),
          readPageSize(params),
          readOptionalDatabase(params),
        );
      }
      if (method === "fetchPage") {
        return adapter.fetchPage(readConnectionId(params), readQueryId(params), readOffset(params));
      }
      if (method === "cancelQuery") {
        const connectionId = readConnectionId(params);
        await adapter.cancelQuery(connectionId, readQueryId(params));
        return { connectionId };
      }
      if (method === "listCatalog") {
        return adapter.listCatalog(readConnectionId(params));
      }
      if (method === "listDatabaseCatalog") {
        if (!adapter.listDatabaseCatalog) {
          throw new DriverError("INVALID_CONFIG", "Este motor não lista outros bancos da instância.");
        }
        return adapter.listDatabaseCatalog(readConnectionId(params), readDatabase(params));
      }
      if (method === "listTableColumns") {
        const { database, schema, table } = readTableColumns(params);
        if ((engine === "sqlserver") !== (database !== undefined)) {
          throw new DriverError("INVALID_CONFIG", "Banco inválido para carregar as colunas deste motor.");
        }
        return adapter.listTableColumns(readConnectionId(params), schema, table, database);
      }
      throw new DriverError("INVALID_CONFIG", `Operação desconhecida: ${method}`);
    },
  };
}
