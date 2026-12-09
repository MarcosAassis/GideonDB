import type { Catalog, Engine, QueryPage } from "@gideondb/contracts";

export interface TestResult {
  serverVersion: string;
  latencyMs: number;
}

export class DriverError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "DriverError";
    this.code = code;
  }
}

export function asDriverError(error: unknown): DriverError {
  if (error instanceof DriverError) {
    return error;
  }
  const message = error instanceof Error ? error.message : "Falha interna do host.";
  return new DriverError("DRIVER", message);
}

export interface SessionAdapter {
  readonly engine: Engine;
  testConnection(config: unknown): Promise<TestResult>;
  connect(connectionId: string, config: unknown): Promise<TestResult>;
  disconnect(connectionId: string): Promise<void>;
  listSessions(): string[];
  executeQuery(connectionId: string, queryId: string, sql: string, pageSize: number, database?: string): Promise<QueryPage>;
  fetchPage(connectionId: string, queryId: string, offset: number): Promise<QueryPage>;
  cancelQuery(connectionId: string, queryId: string): Promise<void>;
  listCatalog(connectionId: string): Promise<Catalog>;
  listDatabaseCatalog?(connectionId: string, database: string): Promise<Catalog>;
  listTableColumns(connectionId: string, schema: string, table: string, database?: string): Promise<string[]>;
}
