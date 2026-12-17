import type { HostResponse } from "@gideondb/contracts";
import { asDriverError } from "../adapters/types.js";
import type { HostRegistry } from "../adapters/registry.js";

function frame(response: HostResponse): string {
  return JSON.stringify(response);
}

/**
 * Uma linha JSON entra, uma linha JSON sai.
 * stdout do processo é exclusivo deste protocolo.
 */
/** Consultas de abas diferentes, e o cancelamento, não esperam a leitura da outra sessão. */
export function runsConcurrently(method: string): boolean {
  return method === "cancelQuery"
    || method === "executeQuery"
    || method === "fetchPage"
    || method === "listCatalog"
    || method === "listDatabaseCatalog"
    || method === "listTableColumns";
}

export async function dispatch(registry: HostRegistry, line: string): Promise<string> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return frame({
      id: "",
      ok: false,
      error: { code: "INVALID_CONFIG", message: "Mensagem inválida." },
    });
  }

  const record = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  const id = typeof record.id === "string" ? record.id : "";
  const method = typeof record.method === "string" ? record.method : "";
  if (!method) {
    return frame({
      id,
      ok: false,
      error: { code: "INVALID_CONFIG", message: "Método ausente." },
    });
  }

  try {
    const result = await registry.call(method, record.params);
    return frame({ id, ok: true, result });
  } catch (error) {
    const driverError = asDriverError(error);
    return frame({
      id,
      ok: false,
      error: { code: driverError.code, message: driverError.message },
    });
  }
}
