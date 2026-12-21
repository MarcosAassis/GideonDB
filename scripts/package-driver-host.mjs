import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve, toNamespacedPath } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = join(root, "apps/desktop/src-tauri/target/installer");
const host = "services/driver-host";
const assistantHost = "services/assistant-host";
const contracts = "packages/contracts";
const nodeVersion = "22.23.5";
const nodeArchives = {
  x64: { target: "x86_64-pc-windows-msvc", sha256: "4a191082e9706866830379d577d2cc8a50c776fcd9436a8d061b063ed0d9a0e3" },
  arm64: { target: "aarch64-pc-windows-msvc", sha256: "c1856817f611738c77534efbff8a5a17990593eab24046bc8d2c23a77a160d13" },
};
const recursiveRemove = { recursive: true, force: true, maxRetries: 5, retryDelay: 200 };

function run(command, args, options) {
  const result = spawnSync(command, args, { stdio: "inherit", ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} falhou (${result.signal ?? result.status}).`);
}

async function addNode(payload, scratch, archive) {
  const basename = `node-v${nodeVersion}-win-${process.arch}`;
  const url = `https://nodejs.org/dist/v${nodeVersion}/${basename}.zip`;
  const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`Não foi possível baixar ${url} (HTTP ${response.status}).`);
  const zip = Buffer.from(await response.arrayBuffer());
  if (createHash("sha256").update(zip).digest("hex") !== archive.sha256) {
    throw new Error(`SHA-256 inválido para ${basename}.zip.`);
  }
  const zipPath = join(scratch, `${basename}.zip`);
  await writeFile(zipPath, zip);
  run("tar.exe", ["-xf", zipPath, "-C", scratch, `${basename}/node.exe`, `${basename}/LICENSE`]);
  await rename(join(scratch, basename, "node.exe"), join(payload, "node.exe"));
  await rename(join(scratch, basename, "LICENSE"), join(payload, "LICENSE-Node.txt"));
}

async function addHost(payload, scratch) {
  // Keep the lockfile's workspace-relative importer paths, but install only the host and contracts.
  for (const workspace of [host, assistantHost, contracts]) {
    const destination = join(scratch, workspace);
    await mkdir(destination, { recursive: true });
    await cp(join(root, workspace, "package.json"), join(destination, "package.json"));
  }
  for (const file of ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", ".npmrc"]) {
    await cp(join(root, file), join(scratch, file));
  }
  // A hoisted install gives the NSIS resource walker real directories, not pnpm junctions.
  run("corepack pnpm install", [
    "--prod", "--frozen-lockfile", "--ignore-scripts", "--prefer-offline", "--config.node-linker=hoisted",
  ], { cwd: scratch, shell: true });

  const modules = join(scratch, "node_modules");
  for (const metadata of [".bin", ".modules.yaml", ".pnpm-workspace-state.json"]) {
    await rm(join(modules, metadata), recursiveRemove);
  }
  const contractPackage = join(modules, "@gideondb/contracts");
  await rm(contractPackage, recursiveRemove);
  await mkdir(contractPackage, { recursive: true });
  await cp(join(root, contracts, "package.json"), join(contractPackage, "package.json"));
  await cp(join(root, contracts, "dist"), join(contractPackage, "dist"), { recursive: true });
  await rename(modules, join(payload, "node_modules"));
  await cp(join(root, host, "dist"), join(payload, "dist"), {
    recursive: true,
    filter: (path) => !/\.test\.[^.]+$/.test(basename(path)),
  });
  await mkdir(join(payload, "assistant-host"), { recursive: true });
  await cp(join(root, assistantHost, "dist"), join(payload, "assistant-host", "dist"), {
    recursive: true,
    filter: (path) => !/\.test\.[^.]+$/.test(basename(path)),
  });
  await cp(join(root, assistantHost, "skills"), join(payload, "assistant-host", "skills"), { recursive: true });
  await writeFile(join(payload, "package.json"), '{ "type": "module" }\n');
}

async function assertPortable(directory) {
  for (const item of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, item.name);
    if (item.isSymbolicLink()) throw new Error(`O payload contém um link de filesystem: ${path}`);
    if (item.isDirectory()) await assertPortable(path);
  }
}

async function verify(payload) {
  await assertPortable(payload);
  const cwd = await mkdtemp(join(tmpdir(), "gideondb-check-"));
  try {
    const env = Object.fromEntries(Object.entries(process.env)
      .filter(([name]) => !/^(?:PATH$|NODE_)/i.test(name)));
    env.PATH = "";
    env.NODE_OPTIONS = "--no-global-search-paths";
    const node = join(payload, "node.exe");
    const options = { cwd, env, timeout: 15_000, encoding: "utf8" };
    // Oracle is imported lazily by the host; load it (without a connection) separately.
    const oracle = spawnSync(node, ["--input-type=module", "-"], {
      ...options,
      input: `import {createRequire} from "node:module";
        const require = createRequire(${JSON.stringify(pathToFileURL(join(payload, "package.json")).href)});
        require("oracledb");`,
    });
    if (oracle.error) throw oracle.error;
    if (oracle.status !== 0) throw new Error(`Falha ao carregar o driver Oracle: ${oracle.stderr}`);

    const entry = join(payload, "dist/index.js");
    // O build deve verificar também o caminho estendido usado pelo Tauri instalado.
    for (const [label, args] of [
      ["normal", [entry]],
      ["estendido", ["--preserve-symlinks-main", toNamespacedPath(entry)]],
    ]) {
      const ping = spawnSync(node, args, {
        ...options,
        input: `${JSON.stringify({ id: "installer", method: "ping", params: {} })}\n`,
      });
      if (ping.error) throw ping.error;
      if (ping.status !== 0) throw new Error(`O host empacotado não iniciou com caminho ${label}: ${ping.stderr}`);
      const reply = JSON.parse(ping.stdout);
      if (reply.id !== "installer" || reply.ok !== true || reply.result?.pong !== true) {
        throw new Error(`Resposta inesperada do payload (${label}): ${ping.stdout}`);
      }
    }
    console.log(`Host empacotado: Node ${nodeVersion} ${process.arch}; ping OK com caminhos normal e estendido (PATH vazio).`);
  } finally {
    await rm(cwd, recursiveRemove);
  }
}

async function main() {
  const [mode, directory] = process.argv.slice(2);
  if (mode === "--verify" && directory) {
    await verify(resolve(directory));
    return;
  }
  if (mode) throw new Error("Uso: package-driver-host.mjs [--verify <diretório-do-payload>]");

  const archive = nodeArchives[process.arch];
  if (process.platform !== "win32" || !archive ||
      (process.env.TAURI_ENV_TARGET_TRIPLE && process.env.TAURI_ENV_TARGET_TRIPLE !== archive.target)) {
    throw new Error("O instalador exige Windows x64/ARM64 e Node de build da mesma arquitetura do alvo MSVC.");
  }
  await mkdir(output, { recursive: true });
  const scratch = await mkdtemp(join(tmpdir(), "gideondb-installer-"));
  const payload = join(scratch, "driver-host");
  const destination = join(output, "driver-host");
  try {
    await mkdir(payload);
    await addHost(payload, scratch);
    await addNode(payload, scratch, archive);
    await verify(payload);
    // Stage under the destination before replacing it, even when TEMP is on a different drive.
    const staging = await mkdtemp(join(output, "stage-"));
    try {
      const stagedPayload = join(staging, "driver-host");
      try {
        await rename(payload, stagedPayload);
      } catch (error) {
        if (error.code !== "EXDEV") throw error;
        await cp(payload, stagedPayload, { recursive: true });
      }
      const previousPayload = join(staging, "previous");
      try {
        await rename(destination, previousPayload);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      await rename(stagedPayload, destination);
    } finally {
      await rm(staging, recursiveRemove);
    }
  } finally {
    await rm(scratch, recursiveRemove);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
