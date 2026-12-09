import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const cargoBin = join(homedir(), ".cargo", "bin");
const cargoFile = join(cargoBin, process.platform === "win32" ? "cargo.exe" : "cargo");
const env = { ...process.env };

if (existsSync(cargoFile)) {
  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path") ?? "PATH";
  const current = env[pathKey] ?? "";
  const sep = process.platform === "win32" ? ";" : ":";
  const already = current.split(sep).some((entry) => entry.toLowerCase() === cargoBin.toLowerCase());
  if (!already) {
    env[pathKey] = `${cargoBin}${sep}${current}`;
  }
}

const args = process.argv.slice(2);
if (args.length === 0) {
  console.error("Informe o comando que deve enxergar o cargo.");
  process.exit(1);
}

const child = spawn(args[0], args.slice(1), {
  stdio: "inherit",
  env,
  shell: process.platform === "win32",
});

child.on("exit", (code) => {
  process.exit(code ?? 1);
});
