import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const tauri = new URL("../apps/desktop/src-tauri/", import.meta.url);
const { productName, version, plugins } = JSON.parse(await readFile(new URL("tauri.conf.json", tauri), "utf8"));
const architectures = { x64: ["x64", "x86_64"], arm64: ["arm64", "aarch64"] };
const architecture = architectures[process.arch];

if (process.platform !== "win32" || !architecture) {
  throw new Error("Os artefatos de atualização do GideonDB usam instaladores NSIS para Windows.");
}

const [installerArch, platformArch] = architecture;
const tag = `v${version}`;
const installerName = `${productName}_${version}_${installerArch}-setup.exe`;
const installer = new URL(`target/release/bundle/nsis/${installerName}`, tauri);
const signatureFile = new URL(`${installer.href}.sig`);
const signature = (await readFile(signatureFile, "utf8")).trim();
if (!signature) {
  throw new Error("O instalador não tem uma assinatura de atualização.");
}

const releases = new URL("../../", plugins.updater.endpoints[0]);
const downloadUrl = new URL(`download/${tag}/${encodeURIComponent(installerName)}`, releases);
const manifest = {
  version,
  platforms: {
    [`windows-${platformArch}`]: { signature, url: downloadUrl.href },
  },
};

const destination = new URL(`target/gideondb-release/${tag}/`, tauri);
await mkdir(destination, { recursive: true });
await copyFile(installer, new URL(installerName, destination));
await copyFile(signatureFile, new URL(`${installerName}.sig`, destination));
await writeFile(new URL("latest.json", destination), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`Artefatos da release ${tag}: ${fileURLToPath(destination)}`);
