import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { access, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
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

function run(command, args, cwd = root) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: "inherit", shell: false });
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
  // Python 3.11.15 ships source archives only.  3.11.9 is the newest 3.11
  // maintenance release that Python.org provides as a signed macOS installer.
  pythonMac: process.env.PYTHON_MAC_URL || "https://www.python.org/ftp/python/3.11.9/python-3.11.9-macos11.pkg",
  rWindows: process.env.R_WIN_URL || "https://cran.r-project.org/bin/windows/base/old/4.5.3/R-4.5.3-win.exe",
  rMacArm64: process.env.R_MAC_ARM64_URL || "https://cran.r-project.org/bin/macosx/big-sur-arm64/base/R-4.5.3-arm64.pkg",
  rMacX64: process.env.R_MAC_X64_URL || "https://cran.r-project.org/bin/macosx/big-sur-x86_64/base/R-4.5.3-x86_64.pkg"
};

if (platform === "win32") {
  await download(urls.pythonWindows, path.join(payloadRoot, manifest.python.windowsInstaller));
  await download(urls.rWindows, path.join(payloadRoot, manifest.r.windowsInstaller));
} else if (platform === "darwin") {
  await download(urls.pythonMac, path.join(payloadRoot, manifest.python.macInstaller));
  const rInstaller = arch === "arm64" ? manifest.r.macArm64Installer : manifest.r.macX64Installer;
  await download(arch === "arm64" ? urls.rMacArm64 : urls.rMacX64, path.join(payloadRoot, rInstaller));
} else {
  throw new Error("Only Windows x64 and macOS x64/arm64 payloads are supported.");
}

const wheelhouse = path.join(payloadRoot, manifest.wheelhouse[target]);
// Wheels compiled for a different Python ABI can coexist by filename and make
// an otherwise valid offline payload needlessly large. Recreate only this
// target's generated wheelhouse on every prepare operation.
await rm(wheelhouse, { recursive: true, force: true });
await mkdir(wheelhouse, { recursive: true });
const pipArgs = ["-m", "pip", "download", "--only-binary=:all:", "--dest", wheelhouse];
const pythonVersion = platform === "darwin" ? manifest.python.macVersion || manifest.python.version : manifest.python.version;
const [pythonMajor, pythonMinor] = pythonVersion.split(".");
const targetPython = `${pythonMajor}.${pythonMinor}`;
if (platform === "darwin") {
  pipArgs.push(
    "--platform", arch === "arm64" ? "macosx_11_0_arm64" : "macosx_10_9_x86_64",
    "--implementation", "cp",
    "--python-version", targetPython,
    "--abi", `cp${pythonMajor}${pythonMinor}`
  );
}
if (process.env.PIP_INDEX_URL) pipArgs.push("--index-url", process.env.PIP_INDEX_URL);
pipArgs.push(...manifest.packages.jupyter, "click==8.1.8");
await run(python, pipArgs);
// Fetch the pinned upstream source only while building the payload.  Keeping
// the 2.6 MB upstream snapshot out of this repository avoids maintaining a
// duplicate copy; the small, reviewed patch below is applied before the
// pure-Python batch-mode wheel is built.
const stataCliSource = await mkdtemp(path.join(os.tmpdir(), "runtime-stata-cli-"));
try {
  await run("git", ["clone", "--quiet", "https://github.com/ashuiGordon/stata-cli.git", stataCliSource]);
  await run("git", ["checkout", "--quiet", "1d95c460b07a597d4fe849781c7ba8fe0a9c78c6"], stataCliSource);
  await run("git", ["apply", "--whitespace=nowarn", path.join(root, "patches", "stata-cli-batch.patch")], stataCliSource);
  await run(python, ["-m", "pip", "wheel", "--no-deps", "--wheel-dir", wheelhouse, stataCliSource]);
} finally {
  await rm(stataCliSource, { recursive: true, force: true });
}
await writeIntegrity(payloadRoot, manifest, platform, arch);
await writeFile(path.join(payloadRoot, ".prepared.json"), JSON.stringify({ schemaVersion: 1, target, preparedAt: new Date().toISOString() }, null, 2));
process.stdout.write(`Offline payload prepared for ${target}.\n`);
