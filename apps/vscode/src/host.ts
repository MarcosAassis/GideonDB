import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import type { OutputChannel } from "vscode";
import { HOST_MISSING, type HostLocation } from "./locate";
import type { SavedConnection } from "./sql";

export interface HostSources {
  mode(): "app" | "local";
  listLocal(): Promise<SavedConnection[]>;
  localAuth(id: string): Promise<{ connection: Record<string, unknown>; password: string } | null>;
}

interface HostSuccess {
  id: string;
  ok: true;
  result: unknown;
}

interface HostFailure {
  id: string;
  ok: false;
  error?: { message?: string };
}

export class GideonHost {
  private child: ChildProcessWithoutNullStreams | null = null;
  private pending = new Map<string, (message: HostSuccess | HostFailure) => void>();
  private sequence = 0;

  constructor(
    private readonly output: OutputChannel,
    private readonly locate: () => HostLocation | null,
    private readonly script: string,
    private readonly sources: HostSources,
  ) {}

  listConnections(): Promise<SavedConnection[]> {
    if (this.sources.mode() === "local") return this.sources.listLocal();
    return this.request("listConnections", {}, 30_000);
  }

  listCatalog(id: string, database?: string): Promise<unknown> {
    return this.call("listCatalog", { id, database }, 60_000);
  }

  listColumns(id: string, schema: string, table: string, database?: string | null): Promise<unknown> {
    return this.call("listColumns", { id, schema, table, database }, 30_000);
  }

  execute(id: string, sql: string, database: string | null, confirm: boolean, queryId: string): Promise<unknown> {
    return this.call("execute", { id, sql, database, confirm, queryId }, 15 * 60_000);
  }

  fetch(id: string, queryId: string, offset: number): Promise<unknown> {
    return this.call("fetch", { id, queryId, offset }, 15 * 60_000);
  }

  restart(): void {
    this.stop();
  }

  cancel(id: string, queryId: string): void {
    void this.call("cancel", { id, queryId }, 15_000).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : "Falha ao cancelar.";
      this.output.appendLine(message);
    });
  }

  stop(): void {
    const child = this.child;
    this.child = null;
    for (const resolve of this.pending.values()) {
      resolve({ id: "", ok: false, error: { message: "A extensão foi encerrada." } });
    }
    this.pending.clear();
    child?.kill();
  }

  private async call<T>(method: string, params: Record<string, unknown>, timeoutMs: number): Promise<T> {
    return this.request(method, await this.withConnection(params), timeoutMs);
  }

  private async withConnection(params: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (this.sources.mode() !== "local") return params;
    const id = typeof params.id === "string" ? params.id : "";
    const auth = await this.sources.localAuth(id);
    if (!auth) throw new Error("Esta conexão não está mais salva na extensão.");
    return { ...params, connection: auth.connection, password: auth.password };
  }

  private request<T>(method: string, params: unknown, timeoutMs: number): Promise<T> {
    let child: ChildProcessWithoutNullStreams;
    try {
      child = this.ensure();
    } catch (error) {
      return Promise.reject(error);
    }
    const id = String(++this.sequence);
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("O GideonDB não respondeu a tempo."));
      }, timeoutMs);
      this.pending.set(id, (message) => {
        clearTimeout(timer);
        if (message.ok) {
          resolve(message.result as T);
          return;
        }
        reject(new Error(message.error?.message || "Falha ao consultar."));
      });
      child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
    });
  }

  private ensure(): ChildProcessWithoutNullStreams {
    if (this.child && this.child.exitCode === null && !this.child.killed) return this.child;
    const location = this.locate();
    if (!location) throw new Error(HOST_MISSING);
    const child = spawn(location.node, ["--preserve-symlinks-main", this.script], {
      env: {
        ...process.env,
        GIDEONDB_HOST_ROOT: location.root,
        GIDEONDB_DATA_DIR: location.dataDir,
        NODE_OPTIONS: "--no-global-search-paths",
      },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.child = child;
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on("line", (line) => {
      if (!line.trim()) return;
      let message: HostSuccess | HostFailure;
      try {
        message = JSON.parse(line) as HostSuccess | HostFailure;
      } catch {
        this.output.appendLine(line);
        return;
      }
      const resolve = this.pending.get(message.id);
      if (!resolve) return;
      this.pending.delete(message.id);
      resolve(message);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      const text = chunk.toString().trim();
      if (text) this.output.appendLine(text);
    });
    child.on("exit", (code) => {
      if (this.child === child) this.child = null;
      const message = `O host de drivers encerrou (${code ?? "sem código"}).`;
      this.output.appendLine(message);
      for (const resolve of this.pending.values()) {
        resolve({ id: "", ok: false, error: { message } });
      }
      this.pending.clear();
    });
    return child;
  }
}
