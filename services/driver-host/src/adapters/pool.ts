import type { Catalog, Engine } from "@gideondb/contracts";
import { DriverError, type SessionAdapter, type TestResult } from "./types.js";

const MAX_SESSIONS = 8;

interface Slot {
  adapter: SessionAdapter;
  slotId: string;
  /** Consulta ou leitura de catálogo que está usando esta sessão. `opening` reserva a vaga. */
  held: string | null;
}

interface Group {
  config: unknown;
  next: number;
  slots: Slot[];
}

function listed(slot: Slot): boolean {
  return slot.adapter.listSessions().includes(slot.slotId);
}

/**
 * Cada consulta em andamento recebe uma sessão própria da mesma conexão.
 * A leitura de uma aba não troca o banco nem interrompe a consulta da outra.
 */
export function shareConnection(engine: Engine, create: () => SessionAdapter): SessionAdapter {
  const groups = new Map<string, Group>();

  function group(connectionId: string): Group {
    const current = groups.get(connectionId);
    if (!current) {
      throw new DriverError("INVALID_CONFIG", "Abra a sessão antes de executar.");
    }
    current.slots = current.slots.filter((slot) => slot.held !== null || listed(slot));
    if (current.slots.length === 0) {
      groups.delete(connectionId);
      throw new DriverError("INVALID_CONFIG", "Abra a sessão antes de executar.");
    }
    return current;
  }

  async function openSlot(connectionId: string): Promise<{ slot: Slot; result: TestResult }> {
    const current = groups.get(connectionId);
    if (!current) {
      throw new DriverError("INVALID_CONFIG", "Abra a sessão antes de executar.");
    }
    if (current.slots.length >= MAX_SESSIONS) {
      throw new DriverError("INVALID_CONFIG", "Há muitas consultas ao mesmo tempo nesta conexão.");
    }
    const adapter = create();
    const slot: Slot = { adapter, slotId: `${connectionId}#${current.next}`, held: "opening" };
    current.next += 1;
    current.slots.push(slot);
    try {
      const result = await adapter.connect(slot.slotId, current.config);
      return { slot, result };
    } catch (error) {
      current.slots = current.slots.filter((item) => item !== slot);
      if (current.slots.length === 0) {
        groups.delete(connectionId);
      }
      throw error;
    }
  }

  async function claim(connectionId: string, token: string): Promise<Slot> {
    const current = group(connectionId);
    const free = current.slots.find((slot) => slot.held === null && listed(slot));
    if (free) {
      free.held = token;
      return free;
    }
    const created = await openSlot(connectionId);
    created.slot.held = token;
    return created.slot;
  }

  function release(slot: Slot, token: string): void {
    if (slot.held === token) {
      slot.held = null;
    }
  }

  async function useSlot<T>(connectionId: string, token: string, run: (slot: Slot) => Promise<T>): Promise<T> {
    const slot = await claim(connectionId, token);
    try {
      return await run(slot);
    } finally {
      release(slot, token);
    }
  }

  const shared: SessionAdapter = {
    engine,
    testConnection(config) {
      return create().testConnection(config);
    },
    async connect(connectionId, config) {
      const previous = groups.get(connectionId);
      if (previous) {
        groups.delete(connectionId);
        await Promise.all(previous.slots.map((slot) => slot.adapter.disconnect(slot.slotId).catch(() => undefined)));
      }
      groups.set(connectionId, { config, next: 0, slots: [] });
      const opened = await openSlot(connectionId);
      opened.slot.held = null;
      return opened.result;
    },
    async disconnect(connectionId) {
      const current = groups.get(connectionId);
      if (!current) {
        return;
      }
      groups.delete(connectionId);
      await Promise.all(current.slots.map((slot) => slot.adapter.disconnect(slot.slotId).catch(() => undefined)));
    },
    listSessions() {
      return [...groups.keys()].filter((connectionId) => {
        const current = groups.get(connectionId);
        return current?.slots.some((slot) => listed(slot)) ?? false;
      });
    },
    async executeQuery(connectionId, queryId, sql, pageSize, database) {
      const slot = await claim(connectionId, queryId);
      try {
        const page = await slot.adapter.executeQuery(slot.slotId, queryId, sql, pageSize, database);
        if (page.done) {
          release(slot, queryId);
        }
        return page;
      } catch (error) {
        release(slot, queryId);
        throw error;
      }
    },
    async fetchPage(connectionId, queryId, offset) {
      const current = group(connectionId);
      const slot = current.slots.find((item) => item.held === queryId);
      if (!slot) {
        throw new DriverError("INVALID_CONFIG", "A consulta não está mais aberta.");
      }
      try {
        const page = await slot.adapter.fetchPage(slot.slotId, queryId, offset);
        if (page.done) {
          release(slot, queryId);
        }
        return page;
      } catch (error) {
        release(slot, queryId);
        throw error;
      }
    },
    async cancelQuery(connectionId, queryId) {
      const current = groups.get(connectionId);
      const slot = current?.slots.find((item) => item.held === queryId);
      if (!slot) {
        return;
      }
      await slot.adapter.cancelQuery(slot.slotId, queryId);
    },
    listCatalog(connectionId) {
      return useSlot(connectionId, `catalog:${connectionId}`, (slot) => slot.adapter.listCatalog(slot.slotId));
    },
    listTableColumns(connectionId, schema, table, database) {
      return useSlot(
        connectionId,
        `columns:${connectionId}:${schema}.${table}`,
        (slot) => slot.adapter.listTableColumns(slot.slotId, schema, table, database),
      );
    },
  };

  if (create().listDatabaseCatalog) {
    shared.listDatabaseCatalog = (connectionId, database): Promise<Catalog> => useSlot(
      connectionId,
      `database:${connectionId}:${database}`,
      (slot) => {
        if (!slot.adapter.listDatabaseCatalog) {
          throw new DriverError("INVALID_CONFIG", "Este motor não lista outros bancos da instância.");
        }
        return slot.adapter.listDatabaseCatalog(slot.slotId, database);
      },
    );
  }

  return shared;
}
