import { access, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { platformKey, pythonInstallerKey, rInstallerKey } from "../app/platform.mjs";
import { verifyIntegrity } from "./payload-integrity.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const payloadRoot = path.join(root, "resources", "runtime-payload");
const manifest = JSON.parse(await readFile(path.join(payloadRoot, "manifest.json"), "utf8"));
const key = platformKey(process.platform, process.arch);
const required = [
  process.platform === "darwin" && process.arch === "arm64" && manifest.python.macArm64Archive
    ? path.join(payloadRoot, manifest.python.macArm64Archive)
    : path.join(payloadRoot, manifest.python[pythonInstallerKey(process.platform)]),
  path.join(payloadRoot, manifest.r[rInstallerKey(process.platform, process.arch)]),
  path.join(payloadRoot, manifest.wheelhouse[key])
];

for (const item of required) {
  await access(item).catch(() => { throw new Error(`Required offline payload is missing: ${item}`); });
}
const wheelhouse = path.join(payloadRoot, manifest.wheelhouse[key]);
const wheelFiles = await readdir(wheelhouse);
if (wheelFiles.filter((file) => file.endsWith(".whl")).length === 0) throw new Error("The offline wheelhouse contains no wheels.");
for (const requirement of manifest.packages.jupyter) {
  if (!String(requirement).includes("==")) throw new Error(`Bundled Jupyter requirement must be pinned: ${requirement}`);
}
if (!/^stata-cli==\d+(?:\.\d+)+(?:\.post\d+)?$/.test(manifest.packages.stataCli || "")) {
  throw new Error("Bundled patched stata-cli requirement must be pinned.");
}
if (!wheelFiles.some((file) => file.startsWith("stata_cli-") && file.endsWith(".whl"))) {
  throw new Error("The offline wheelhouse is missing the patched stata-cli wheel.");
}
await verifyIntegrity(payloadRoot, manifest, process.platform, process.arch);
process.stdout.write(`Offline payload verified for ${key}.\n`);
