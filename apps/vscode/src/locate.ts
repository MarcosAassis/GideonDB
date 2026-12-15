import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

export interface HostLocation {
  node: string;
  root: string;
  dataDir: string;
}

export interface HostHints {
  hostRoot?: string;
  nodePath?: string;
}

export const HOST_MISSING = "Instale o GideonDB ou informe a pasta do host de drivers e o Node.js em Configurações → GideonDB.";

export function findHost(env: NodeJS.ProcessEnv = process.env, hints: HostHints = {}): HostLocation | null {
  const root = hostRoot(env, hints.hostRoot);
  if (!root) return null;
  const node = nodeBinary(env, root, hints.nodePath);
  if (!node) return null;
  return { node, root, dataDir: dataDirectory(env) };
}

function hostRoot(env: NodeJS.ProcessEnv, configured: string | undefined): string | null {
  const local = env.LOCALAPPDATA?.trim();
  const candidates = [configured?.trim(), env.GIDEONDB_HOST_ROOT?.trim(), local ? path.join(local, "GideonDB", "driver-host") : ""];
  for (const root of candidates) {
    if (root && existsSync(path.join(root, "dist", "index.js"))) return root;
  }
  return null;
}

function nodeBinary(env: NodeJS.ProcessEnv, root: string, configured: string | undefined): string | null {
  const bundled = path.join(root, "node.exe");
  if (existsSync(bundled)) return bundled;
  const explicit = configured?.trim() || env.GIDEONDB_NODE?.trim();
  if (explicit && existsSync(explicit)) return explicit;
  try {
    const found = execFileSync("where.exe", ["node"], { encoding: "utf8", windowsHide: true });
    const first = found.split(/\r?\n/).map((line) => line.trim()).find((line) => line !== "");
    return first || null;
  } catch {
    return null;
  }
}

function dataDirectory(env: NodeJS.ProcessEnv): string {
  const configured = env.GIDEONDB_DATA_DIR?.trim();
  if (configured) return configured;
  const appData = env.APPDATA?.trim();
  return appData ? path.join(appData, "com.gideondb.desktop") : "";
}
