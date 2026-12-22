import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface CliCommand {
  program: string;
  args: string[];
}

export interface CliOutput {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export function findExecutable(name: string): string | null {
  const windows = process.platform === "win32";
  const result = spawnSync(windows ? "where.exe" : "which", [name], { encoding: "utf8", windowsHide: true });
  const candidates = result.status === 0
    ? String(result.stdout ?? "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
    : [];
  const found = windows
    ? candidates.find((candidate) => /\.(?:exe|cmd|bat|ps1)$/i.test(candidate)) ?? candidates[0]
    : candidates[0];
  if (found) return found;
  // O instalador nativo usa esta pasta, que pode não estar no PATH herdado pelo aplicativo.
  const local = join(homedir(), ".local", "bin", windows ? `${name}.exe` : name);
  return existsSync(local) ? local : null;
}

export async function killProcessTree(child: ChildProcess): Promise<void> {
  if (!child.pid || child.exitCode !== null) return;
  if (process.platform === "win32") {
    await new Promise<void>((resolve) => {
      const killer = spawn("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
      killer.once("close", () => resolve());
      killer.once("error", () => resolve());
    });
    return;
  }
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    child.kill("SIGTERM");
  }
}

/**
 * Executa uma consulta curta à CLI sem bloquear o host. Com `until`, mantém o stdin
 * aberto e encerra o processo assim que a linha esperada chegar.
 */
export function probeCli(
  command: CliCommand,
  env: NodeJS.ProcessEnv,
  options: { input?: string; timeoutMs: number; until?: (line: string) => boolean },
): Promise<CliOutput> {
  return new Promise((resolve) => {
    const child = spawn(command.program, command.args, {
      cwd: process.cwd(),
      env,
      stdio: "pipe",
      windowsHide: true,
      detached: process.platform !== "win32",
    });
    let stdout = "";
    let stderr = "";
    let pending = "";
    let settled = false;
    const finish = (code: number | null, timedOut: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void killProcessTree(child);
      resolve({ code, stdout, stderr, timedOut });
    };
    const timer = setTimeout(() => finish(null, true), options.timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
      if (!options.until) return;
      const lines = (pending + chunk).split(/\r?\n/);
      pending = lines.pop() ?? "";
      if (lines.some(options.until)) finish(0, false);
    });
    child.stderr.on("data", (chunk: string) => { stderr = `${stderr}${chunk}`.slice(-4_000); });
    child.stdin.on("error", () => undefined);
    child.once("error", (error) => {
      stderr = error.message;
      finish(null, false);
    });
    child.once("close", (code) => finish(code, false));
    if (options.input) child.stdin.write(options.input, "utf8");
    if (!options.until) child.stdin.end();
  });
}

export function parseJson(text: string): Record<string, unknown> | null {
  try {
    return asRecord(JSON.parse(text));
  } catch {
    return null;
  }
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
