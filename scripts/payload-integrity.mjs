import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { access, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { platformKey, pythonInstallerKey, rInstallerKey } from "../app/platform.mjs";

export const integrityFileName = "payload-integrity.json";

async function hashFile(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

function relativeFile(payloadRoot, file) {
  return path.relative(payloadRoot, file).split(path.sep).join("/");
}

async function fileRecord(payloadRoot, file) {
  await access(file);
  return { file: relativeFile(payloadRoot, file), sha256: await hashFile(file) };
}

export async function createIntegrityEntry(payloadRoot, manifest, platform, arch) {
  const key = platformKey(platform, arch);
  const python = platform === "darwin" && arch === "arm64" && manifest.python.macArm64Archive
    ? path.join(payloadRoot, manifest.python.macArm64Archive)
    : path.join(payloadRoot, manifest.python[pythonInstallerKey(platform)]);
  const r = path.join(payloadRoot, manifest.r[rInstallerKey(platform, arch)]);
  const wheelhouse = path.join(payloadRoot, manifest.wheelhouse[key]);
  const wheelNames = (await readdir(wheelhouse)).filter((file) => file.endsWith(".whl")).sort();
  if (!wheelNames.length) throw new Error(`The offline wheelhouse contains no wheels: ${wheelhouse}`);
  return {
    python: await fileRecord(payloadRoot, python),
    r: await fileRecord(payloadRoot, r),
    wheels: await Promise.all(wheelNames.map((file) => fileRecord(payloadRoot, path.join(wheelhouse, file))))
  };
}

export async function writeIntegrity(payloadRoot, manifest, platform, arch) {
  const file = path.join(payloadRoot, integrityFileName);
  let document = { schemaVersion: 1, platforms: {} };
  try {
    document = JSON.parse(await readFile(file, "utf8"));
  } catch { /* First build for this payload. */ }
  const key = platformKey(platform, arch);
  document.schemaVersion = 1;
  document.platforms = { ...(document.platforms || {}), [key]: await createIntegrityEntry(payloadRoot, manifest, platform, arch) };
  await writeFile(file, `${JSON.stringify(document, null, 2)}\n`, "utf8");
}

export async function verifyIntegrity(payloadRoot, manifest, platform, arch) {
  const key = platformKey(platform, arch);
  const file = path.join(payloadRoot, integrityFileName);
  let document;
  try {
    document = JSON.parse(await readFile(file, "utf8"));
  } catch {
    throw new Error(`Payload integrity lock is missing: ${file}`);
  }
  const expected = document.platforms?.[key];
  if (!expected) throw new Error(`Payload integrity lock has no entry for ${key}.`);
  const actual = await createIntegrityEntry(payloadRoot, manifest, platform, arch);
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`Payload integrity verification failed for ${key}. Re-run prepare:payload before packaging.`);
  }
}
