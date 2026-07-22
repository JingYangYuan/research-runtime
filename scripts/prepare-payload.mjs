import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { pipeline } from "node:stream/promises";
import { platformKey } from "../app/platform.mjs";
import { writeIntegrity } from "./payload-integrity.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const payloadRoot = path.join(root, "resources", "runtime-payload");
const manifest = JSON.parse(await readFile(path.join(payloadRoot, "manifest.json"), "utf8"));
const platform = process.platform;
const arch = process.arch;
const target = platformKey(platform, arch);
const python = process.env.PYTHON || (platform === "win32" ? "python" : "python3");

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: root, stdio: "inherit", shell: false });
    child.on("error", reject);
    child.on("close", (code) => code === 0 ? resolve() : reject(new Error(`${command} failed with ${code}`)));
  });
}

async function present(file) {
  return access(file).then(() => true).catch(() => false);
}

async function download(url, destination) {
  if (await present(destination)) return;
  await mkdir(path.dirname(destination), { recursive: true });
  process.stdout.write(`Downloading ${url}\n`);
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok || !response.body) throw new Error(`Download failed (${response.status}): ${url}`);
  await pipeline(response.body, createWriteStream(destination));
}

const urls = {
  pythonWindows: process.env.PYTHON_WIN_URL || "https://www.python.org/ftp/python/3.12.10/python-3.12.10-amd64.exe",
  pythonMac: process.env.PYTHON_MAC_URL || "https://www.python.org/ftp/python/3.12.10/python-3.12.10-macos11.pkg",
  rWindows: process.env.R_WIN_URL || "https://cran.r-project.org/bin/windows/base/old/4.5.3/R-4.5.3-win.exe",
  rMacArm64: process.env.R_MAC_URL || "https://cran.r-project.org/bin/macosx/big-sur-arm64/base/R-4.5.3-arm64.pkg",
  rMacX64: process.env.R_MAC_URL || "https://cran.r-project.org/bin/macosx/big-sur-x86_64/base/R-4.5.3-x86_64.pkg"
};

if (platform === "win32") {
  await download(urls.pythonWindows, path.join(payloadRoot, manifest.python.windowsInstaller));
  await download(urls.rWindows, path.join(payloadRoot, manifest.r.windowsInstaller));
} else if (platform === "darwin") {
  await download(urls.pythonMac, path.join(payloadRoot, manifest.python.macInstaller));
  await download(arch === "arm64" ? urls.rMacArm64 : urls.rMacX64, path.join(payloadRoot, manifest.r.macInstaller));
} else {
  throw new Error("Only Windows x64 and macOS x64/arm64 payloads are supported.");
}

const wheelhouse = path.join(payloadRoot, manifest.wheelhouse[target]);
await mkdir(wheelhouse, { recursive: true });
const pipArgs = ["-m", "pip", "download", "--only-binary=:all:", "--dest", wheelhouse];
if (process.env.PIP_INDEX_URL) pipArgs.push("--index-url", process.env.PIP_INDEX_URL);
pipArgs.push(...manifest.packages.jupyter, manifest.packages.stataCli);
await run(python, pipArgs);
await writeIntegrity(payloadRoot, manifest, platform, arch);
await writeFile(path.join(payloadRoot, ".prepared.json"), JSON.stringify({ schemaVersion: 1, target, preparedAt: new Date().toISOString() }, null, 2));
process.stdout.write(`Offline payload prepared for ${target}.\n`);
