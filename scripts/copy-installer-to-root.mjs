import { randomUUID } from "node:crypto";
import { copyFile, readFile, rename, rm } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const tauri = new URL("apps/desktop/src-tauri/", root);
const { productName, version } = JSON.parse(await readFile(new URL("tauri.conf.json", tauri), "utf8"));
const filename = `${productName}_${version}_${process.arch}-setup.exe`;
const source = new URL(`target/release/bundle/nsis/${filename}`, tauri);
const destination = new URL(filename, root);
const temporary = new URL(`${filename}.${randomUUID()}.tmp`, root);

try {
  await copyFile(source, temporary);
  await rename(temporary, destination);
  console.log(`Instalador disponível na raiz: ${filename}`);
} catch (error) {
  if (error.code !== "ENOENT") throw error;
  console.error(`Instalador não encontrado: ${filename}. Rode corepack pnpm build primeiro.`);
  process.exitCode = 1;
} finally {
  await rm(temporary, { force: true });
}
