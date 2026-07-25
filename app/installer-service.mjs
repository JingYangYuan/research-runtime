import childProcess from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { assertOfficialHttps, resolveLatestJupyter, resolveLatestPython, resolveLatestR } from "./latest-release.mjs";
import {
  MacUserEnvironment,
  WindowsUserEnvironment,
  createAgentRuntimeContext,
  includesPath,
  mergeManagedPathEntries,
  normalizeWindowsPath,
  removeManagedPathEntries
} from "./command-integration.mjs";
import {
  isAbsolutePath,
  managedPaths,
  platformKey,
  pythonInstallerKey,
  quotePosix,
  rInstallerKey
} from "./platform.mjs";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CHANNELS = new Set(["bundled", "latest"]);
const RUNTIMES = new Set(["python", "jupyter", "r", "stata", "legacy"]);

function exists(file) {
  return fs.access(file).then(() => true).catch(() => false);
}

function outputText(chunk) {
  return String(chunk ?? "").replace(/\r/g, "");
}

function run(command, args, { cwd, env, onLog, verbatim } = {}) {
  return new Promise((resolve, reject) => {
    const child = childProcess.spawn(command, args, {
      cwd,
      env: { ...process.env, ...env },
      windowsHide: true,
      windowsVerbatimArguments: Boolean(verbatim)
    });
    let stderr = "";
    child.stdout?.on("data", (chunk) => onLog?.(outputText(chunk)));
    child.stderr?.on("data", (chunk) => {
      const text = outputText(chunk);
      stderr += text;
      onLog?.(text);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else {
        const error = new Error(`${command} exited with ${code}: ${stderr.trim()}`);
        error.exitCode = code;
        error.stderr = stderr.trim();
        reject(error);
      }
    });
  });
}

function capture(command, args, { cwd, env } = {}) {
  return new Promise((resolve, reject) => {
    const child = childProcess.spawn(command, args, {
      cwd,
      env: { ...process.env, ...env },
      windowsHide: true
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk) => { stdout += outputText(chunk); });
    child.stderr?.on("data", (chunk) => { stderr += outputText(chunk); });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(stdout);
      else reject(new Error(`${command} exited with ${code}: ${stderr.trim()}`));
    });
  });
}

function requireFile(file, description) {
  return exists(file).then((present) => {
    if (!present) throw new Error(`The ${description} is missing: ${file}`);
    return file;
  });
}

function normalizeChannel(options) {
  const channel = options?.channel || "bundled";
  if (!CHANNELS.has(channel)) throw new Error("Installation channel must be bundled or latest.");
  return channel;
}

function requirements(packages) {
  return packages.map((item) => typeof item === "string" ? item : `${item.name}==${item.version}`);
}

function compareVersions(left, right) {
  const a = String(left).split(".").map(Number);
  const b = String(right).split(".").map(Number);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (a[index] || 0) - (b[index] || 0);
    if (difference) return difference;
  }
  return 0;
}

function normalizeExpectedPackages(value) {
  if (!Array.isArray(value)) throw new Error("Check the online Jupyter versions and confirm before installing.");
  const expected = new Map(value.map((item) => [item?.name, item?.version]));
  const names = ["jupyterlab", "notebook", "ipykernel"];
  if (expected.size !== names.length || names.some((name) => !/^\d+(?:\.\d+)+$/.test(expected.get(name) || ""))) {
    throw new Error("The confirmed Jupyter package versions are invalid. Check the online versions again.");
  }
  return names.map((name) => ({ name, version: expected.get(name) }));
}

function versionFromRequirement(requirement) {
  return String(requirement).split("==")[1] || "";
}

function packageVersion(requirement) {
  const [name, version] = String(requirement).split("==");
  return { name, version: version || "" };
}

function pythonMinorVersion(version) {
  const [major, minor] = String(version || "").split(".");
  return major && minor ? `${major}.${minor}` : "";
}

function probe(command, args) {
  return new Promise((resolve) => {
    let child;
    try {
      child = childProcess.spawn(command, args, { windowsHide: true });
    } catch {
      resolve("");
      return;
    }
    let stdout = "";
    child.stdout?.on("data", (chunk) => { stdout += outputText(chunk); });
    child.on("error", () => resolve(""));
    child.on("close", (code) => resolve(code === 0 ? stdout.trim() : ""));
  });
}

function pythonProbeArgs(platform, code) {
  return platform === "win32" ? ["-3", "-c", code] : ["-c", code];
}

async function hashFile(file) {
  const hash = createHash("sha256");
  const stream = (await import("node:fs")).createReadStream(file);
  for await (const chunk of stream) hash.update(chunk);
  return hash.digest("hex");
}

async function downloadFile({ url, destination, fetchImpl, onProgress }) {
  assertOfficialHttps(url);
  await fs.mkdir(path.dirname(destination), { recursive: true });
  if (await exists(destination)) return { file: destination, sha256: await hashFile(destination), cached: true };

  const response = await fetchImpl(url, { redirect: "follow" });
  if (!response.ok || !response.body) throw new Error(`Download failed (${response.status}): ${url}`);
  assertOfficialHttps(response.url || url);
  const total = Number(response.headers.get("content-length")) || 0;
  const temporary = `${destination}.part`;
  await fs.rm(temporary, { force: true });
  const hash = createHash("sha256");
  let received = 0;
  const progress = new Transform({
    transform(chunk, _encoding, callback) {
      received += chunk.length;
      hash.update(chunk);
      onProgress?.(received, total);
      callback(null, chunk);
    }
  });
  try {
    await pipeline(Readable.fromWeb(response.body), progress, createWriteStream(temporary));
    await fs.rename(temporary, destination);
  } catch (error) {
    await fs.rm(temporary, { force: true });
    throw error;
  }
  return { file: destination, sha256: hash.digest("hex"), cached: false };
}

function emptyRuntime(id) {
  return {
    id,
    installed: false,
    source: "none",
    removable: false,
    version: "",
    channel: "",
    executable: "",
    dependsOn: []
  };
}

export class InstallerService {
  constructor({ appData, resourcesPath, platform, arch, emitLog, emitProgress, fetchImpl = globalThis.fetch, detectSystem = true, environmentStore }) {
    this.appData = appData;
    this.resourcesPath = resourcesPath;
    this.platform = platform;
    this.arch = arch;
    this.emitLog = emitLog;
    this.emitProgress = emitProgress;
    this.fetchImpl = fetchImpl;
    this.detectSystem = detectSystem;
    this.environmentStore = environmentStore || (platform === "win32"
      ? new WindowsUserEnvironment()
      : platform === "darwin" ? new MacUserEnvironment() : null);
    this.paths = managedPaths(appData, platform);
    this.running = false;
  }

  payloadRoot() {
    return this.resourcesPath
      ? this.platformPath(this.resourcesPath, "runtime-payload")
      : this.platformPath(projectRoot, "resources", "runtime-payload");
  }

  platformPath(...segments) {
    const targetPath = this.platform === "win32" ? path.win32 : path.posix;
    return targetPath.join(...segments);
  }

  normalizeStataExecutablePath(executablePath) {
    if (this.platform !== "darwin" || path.posix.extname(executablePath).toLowerCase() !== ".app") return executablePath;
    const appName = path.posix.basename(executablePath, ".app").toLowerCase();
    const edition = appName.includes("mp") ? "mp" : appName.includes("se") ? "se" : appName.includes("be") ? "be" : "";
    return path.posix.join(executablePath, "Contents", "MacOS", edition ? `stata-${edition}` : "stata");
  }

  async manifest() {
    return JSON.parse(await fs.readFile(this.platformPath(this.payloadRoot(), "manifest.json"), "utf8"));
  }

  async config() {
    try {
      const stored = JSON.parse(await fs.readFile(this.paths.configFile, "utf8"));
      // Versions before 1.0.1 stored a directory and a license path. A directory
      // is not a valid CLI target, so deliberately do not migrate either value.
      // Users choose the executable again once, rather than risking an incorrect
      // or externally moved Stata installation.
      const { stataInstallPath: _installPath, stataLicensePath: _licensePath, ...config } = stored;
      return {
        ...config,
        schemaVersion: 4,
        stataExecutablePath: typeof config.stataExecutablePath === "string" ? this.normalizeStataExecutablePath(config.stataExecutablePath) : "",
        installations: config.installations || {}
      };
    } catch {
      return { schemaVersion: 4, stataExecutablePath: "", installations: {} };
    }
  }

  async saveConfig(patch) {
    await fs.mkdir(this.appData, { recursive: true });
    const next = { ...(await this.config()), ...patch, schemaVersion: 4 };
    const temporary = `${this.paths.configFile}.tmp`;
    await fs.writeFile(temporary, JSON.stringify(next, null, 2), "utf8");
    await fs.rename(temporary, this.paths.configFile);
    return next;
  }

  log(message) {
    this.emitLog?.(message.endsWith("\n") ? message : `${message}\n`);
  }

  progress(runtime, phase, message, percent = null) {
    this.emitProgress?.({ runtime, phase, message, percent });
  }

  commandPathCandidates() {
    if (this.platform === "win32") {
      return [
        { runtime: "python", label: "Python", path: this.paths.pythonHome, commands: ["python"] },
        { runtime: "jupyter", label: "Jupyter", path: path.win32.join(this.paths.jupyterEnv, "Scripts"), commands: ["jupyter", "jupyter-lab", "jupyter-notebook"] },
        { runtime: "stata", label: "Stata CLI", path: path.win32.join(this.paths.stataEnv, "Scripts"), commands: ["stata-cli"] },
        { runtime: "r", label: "R", path: path.win32.join(this.paths.rHome, "bin"), commands: ["R", "Rscript"] }
      ];
    }
    if (this.platform === "darwin") {
      return [
        { runtime: "python", label: "Python", path: path.posix.dirname(this.paths.pythonBinary), commands: ["python", "python3"] },
        { runtime: "jupyter", label: "Jupyter", path: path.posix.join(this.paths.jupyterEnv, "bin"), commands: ["jupyter", "jupyter-lab", "jupyter-notebook"] },
        { runtime: "stata", label: "Stata CLI", path: path.posix.join(this.paths.stataEnv, "bin"), commands: ["stata-cli"] },
        { runtime: "r", label: "R", path: path.posix.dirname(this.paths.rBinary), commands: ["R", "Rscript"] }
      ];
    }
    return [];
  }

  async managedCommandPaths(status) {
    const candidates = this.commandPathCandidates();
    const available = await Promise.all(candidates.map(async (candidate) => {
      const runtime = status.runtimes[candidate.runtime];
      return (runtime?.source === "managed" || runtime?.source === "system") && await exists(candidate.path) ? candidate : null;
    }));
    return available.filter(Boolean);
  }

  async commandIntegrationStatus(status, config) {
    if (!this.environmentStore) {
      return { supported: false, scope: "", paths: [], isSynced: false, needsSync: false, contextFile: "" };
    }
    const paths = await this.managedCommandPaths(status);
    let environment;
    try {
      environment = await this.environmentStore.read();
    } catch (error) {
      return {
        supported: true,
        scope: "user",
        paths,
        isSynced: false,
        needsSync: Boolean(paths.length),
        contextFile: this.paths.agentContextFile,
        stataPath: status.runtimes.stata?.source === "managed" ? config.stataExecutablePath || "" : "",
        userPath: "",
        userStataPath: "",
        error: error instanceof Error ? error.message : String(error)
      };
    }
    const stataPath = status.runtimes.stata?.source === "managed" ? config.stataExecutablePath || "" : "";
    const mac = this.platform === "darwin";
    const pathsSynced = mac
      ? paths.every((entry) => environment.path.includes(entry.path)) && (typeof this.environmentStore.isConfigured === "function" ? await this.environmentStore.isConfigured() : false)
      : paths.every((entry) => includesPath(environment.path, entry.path));
    const stataSynced = mac ? !stataPath || environment.path.includes(stataPath) : !stataPath || environment.stataPath === stataPath;
    return {
      supported: true,
      scope: "user",
      paths,
      isSynced: pathsSynced && stataSynced,
      needsSync: Boolean(paths.length && (!pathsSynced || !stataSynced)),
      contextFile: this.paths.agentContextFile,
      stataPath,
      userPath: environment.path,
      userStataPath: environment.stataPath || ""
    };
  }

  agentContext(status) {
    return createAgentRuntimeContext({
      paths: status.commandIntegration?.paths || [],
      runtimes: status.runtimes,
      stataExecutablePath: status.commandIntegration?.stataPath || "",
      contextFile: this.paths.agentContextFile,
      platform: this.platform
    });
  }

  async writeAgentContext(status) {
    if (!this.environmentStore) return;
    const content = this.agentContext(status);
    let previous = "";
    try {
      previous = await fs.readFile(this.paths.agentContextFile, "utf8");
    } catch { /* First generated context. */ }
    if (previous !== content) {
      await fs.mkdir(this.appData, { recursive: true });
      await fs.writeFile(this.paths.agentContextFile, content, "utf8");
    }
  }

  async syncCommandPaths() {
    if (!this.environmentStore) throw new Error("Command-line integration is unavailable on this platform.");
    return this.exclusive("Syncing command-line integration", "system", async () => {
      const [status, config] = await Promise.all([this.status(), this.config()]);
      const integration = status.commandIntegration;
      if (!integration.paths.length) throw new Error("Install at least one application-managed runtime before syncing PATH.");
      const environment = await this.environmentStore.read();
      const desiredPaths = integration.paths.map((entry) => entry.path);
      const ownedPaths = this.commandPathCandidates().map((entry) => entry.path);
      const nextPath = this.platform === "darwin"
        ? desiredPaths.join(":")
        : mergeManagedPathEntries(environment.path, desiredPaths, ownedPaths);
      const nextStataPath = integration.stataPath || environment.stataPath;
      await this.environmentStore.write({ path: nextPath, stataPath: nextStataPath });
      await this.saveConfig({
        commandIntegration: {
          ...(config.commandIntegration || {}),
          pathEntries: desiredPaths,
          stataPath: integration.stataPath || ""
        }
      });
      this.log(this.platform === "darwin"
        ? "Updated the current-user zsh/bash startup files. Open a new terminal to use the managed commands."
        : "Updated the current-user PATH. Open a new terminal to use the managed commands.");
      return this.status();
    }, "Command-line integration synced.");
  }

  async cleanupCommandIntegration(removed) {
    if (!this.environmentStore || !removed.length) return;
    const config = await this.config();
    const prior = config.commandIntegration || {};
    const configuredPaths = Array.isArray(prior.pathEntries) ? prior.pathEntries : [];
    const candidateByRuntime = new Map(this.commandPathCandidates().map((entry) => [entry.runtime, entry.path]));
    const pathsToRemove = removed.map((runtime) => candidateByRuntime.get(runtime)).filter((candidate) => configuredPaths.includes(candidate));
    const shouldRemoveStataPath = removed.includes("stata") && prior.stataPath;
    if (!pathsToRemove.length && !shouldRemoveStataPath) return;
    const environment = await this.environmentStore.read();
    const canRemoveStataPath = this.platform === "darwin" ? shouldRemoveStataPath : shouldRemoveStataPath && environment.stataPath === prior.stataPath;
    const remainingPaths = configuredPaths.filter((candidate) => !pathsToRemove.includes(candidate));
    await this.environmentStore.write({
      path: this.platform === "darwin" ? remainingPaths.join(":") : removeManagedPathEntries(environment.path, pathsToRemove),
      stataPath: canRemoveStataPath ? undefined : this.platform === "darwin" ? prior.stataPath || "" : environment.stataPath
    });
    await this.saveConfig({
      commandIntegration: {
        ...prior,
        pathEntries: remainingPaths,
        stataPath: canRemoveStataPath ? "" : prior.stataPath || ""
      }
    });
    this.log("Removed obsolete 科研运行时 entries from the current-user PATH.");
  }

  async agentPrompt() {
    if (!this.environmentStore) throw new Error("AI Agent context is unavailable on this platform.");
    const status = await this.status();
    return { text: this.agentContext(status), file: this.paths.agentContextFile };
  }

  async openAgentContext(shell) {
    const prompt = await this.agentPrompt();
    return shell.openPath(prompt.file);
  }

  async detectLocalPython() {
    if (!this.detectSystem) return { executable: "", version: "", jupyter: "", jupyterVersion: "" };
    const probeCode = "import sys; print(sys.executable); print('.'.join(map(str, sys.version_info[:3])))";
    const candidates = this.platform === "win32" ? ["py", "python", "python3"] : ["python3", "python"];
    for (const command of candidates) {
      const output = await probe(command, pythonProbeArgs(this.platform, probeCode));
      const [executable, version] = output.split(/\r?\n/).map((value) => value.trim()).filter(Boolean);
      if (!executable || !/^\d+\.\d+\.\d+$/.test(version || "")) continue;
      const jupyterCode = "import importlib.metadata as m, importlib.util; names=('jupyterlab','notebook','jupyter'); name=next((item for item in names if importlib.util.find_spec(item)), ''); print(f'{name}=={m.version(name)}' if name else '')";
      const detectedJupyter = await probe(command, pythonProbeArgs(this.platform, jupyterCode));
      const [jupyter, jupyterVersion] = detectedJupyter.split("==");
      return { executable, version, jupyter, jupyterVersion: jupyterVersion || "" };
    }
    return { executable: "", version: "", jupyter: "", jupyterVersion: "" };
  }

  async detectLocalR() {
    if (!this.detectSystem) return { executable: "", version: "" };
    const candidates = this.platform === "win32" ? ["R.exe", "R"] : ["R", "Rscript"];
    for (const command of candidates) {
      const output = await probe(command, ["--version"]);
      const version = output.match(/R version (\d+\.\d+\.\d+)/i)?.[1] || "";
      if (version) return { executable: command, version };
    }
    return { executable: "", version: "" };
  }

  async runtimeStatus({ config, manifest, localPython, localR }) {
    const installations = config.installations || {};
    const pythonRecord = installations.python || {};
    const jupyterRecord = installations.jupyter || {};
    const stataRecord = installations.stata || {};
    const rRecord = installations.r || {};
    const [managedPython, managedJupyter, managedStata, managedR, legacyEnv, legacyJupyter, legacyStata] = await Promise.all([
      exists(this.paths.pythonBinary),
      exists(this.paths.jupyterBinary),
      exists(this.paths.stataCliBinary),
      exists(this.paths.rBinary),
      exists(this.paths.legacyPythonEnv),
      exists(this.paths.legacyJupyterBinary),
      exists(this.paths.legacyStataCliBinary)
    ]);

    let python = emptyRuntime("python");
    if (managedPython) {
      python = {
        ...python,
        installed: true,
        source: "managed",
        removable: true,
        scope: "managed",
        version: pythonRecord.version || this.bundledPythonVersion(manifest) || "",
        channel: pythonRecord.channel || "bundled",
        executable: this.paths.pythonBinary
      };
    } else if (localPython.executable) {
      python = {
        ...python,
        installed: true,
        source: "local",
        version: localPython.version,
        channel: "local",
        executable: localPython.executable
      };
    }

    let jupyter = emptyRuntime("jupyter");
    if (managedJupyter) {
      jupyter = {
        ...jupyter,
        installed: true,
        source: "managed",
        removable: true,
        version: jupyterRecord.version || requirements(manifest?.packages?.jupyter || []).map(versionFromRequirement).filter(Boolean).join(" / "),
        channel: jupyterRecord.channel || "bundled",
        executable: this.paths.jupyterBinary,
        dependsOn: jupyterRecord.pythonSource === "managed" ? ["python"] : []
      };
    } else if (legacyJupyter || legacyEnv) {
      jupyter = { ...jupyter, installed: legacyJupyter, source: "legacy", version: "旧版共享环境", channel: "legacy" };
    } else if (localPython.jupyter) {
      jupyter = { ...jupyter, installed: true, source: "local", version: localPython.jupyterVersion || "本机 Python 环境", channel: "local", executable: localPython.executable };
    }

    let stata = emptyRuntime("stata");
    if (managedStata) {
      stata = {
        ...stata,
        installed: true,
        source: "managed",
        removable: true,
        // Keep the package release number in the installation record for
        // upgrades, but do not surface an implementation version to users.
        version: "适配版 stata-cli",
        channel: "bundled",
        executable: this.paths.stataCliBinary,
        dependsOn: stataRecord.pythonSource === "managed" ? ["python"] : []
      };
    } else if (legacyStata || legacyEnv) {
      stata = { ...stata, installed: legacyStata, source: "legacy", version: "旧版共享环境", channel: "legacy" };
    }

    let r = emptyRuntime("r");
    if (managedR) {
      r = {
        ...r,
        installed: true,
        source: "managed",
        removable: true,
        scope: "managed",
        version: rRecord.version || manifest?.r?.version || "",
        channel: rRecord.channel || "bundled",
        executable: this.paths.rBinary
      };
    } else if (localR.executable || managedR) {
      r = {
        ...r,
        installed: true,
        source: "local",
        version: localR.version || manifest?.r?.version || "",
        channel: "local",
        executable: localR.executable || this.paths.rBinary
      };
    }

    const legacyPresent = legacyEnv || legacyJupyter || legacyStata;
    const dependents = [jupyter, stata]
      .filter((runtime) => runtime.installed && runtime.dependsOn.includes("python"))
      .map((runtime) => runtime.id);
    python.dependents = dependents;

    return {
      runtimes: { python, jupyter, r, stata },
      legacy: { present: legacyPresent, jupyterInstalled: legacyJupyter, stataInstalled: legacyStata }
    };
  }

  async status() {
    const [config, manifest, localPython, localR] = await Promise.all([
      this.config(),
      this.manifest().catch(() => null),
      this.detectLocalPython(),
      this.detectLocalR()
    ]);
    const runtime = await this.runtimeStatus({ config, manifest, localPython, localR });
    const status = {
      ...runtime,
      platform: this.platform,
      availableVersions: manifest ? {
        python: { name: "Python", version: this.bundledPythonVersion(manifest) },
        jupyter: requirements(manifest.packages.jupyter).map(packageVersion),
        r: { name: "R", version: manifest.r.version },
        stata: { name: "适配版 stata-cli", version: "" }
      } : null,
      stataExecutablePath: config.stataExecutablePath || "",
      stataReady: Boolean(config.stataExecutablePath)
    };
    status.commandIntegration = await this.commandIntegrationStatus(status, config);
    await this.writeAgentContext(status);
    return status;
  }

  async exclusive(label, runtime, action, completeMessage = "Operation complete.") {
    if (typeof runtime === "function") {
      action = runtime;
      runtime = "system";
    }
    if (this.running) throw new Error("Another runtime operation is already in progress.");
    this.running = true;
    this.log(`== ${label} ==`);
    this.progress(runtime, "starting", label, 0);
    try {
      const result = await action();
      this.progress(runtime, "complete", completeMessage, 100);
      return result;
    } catch (error) {
      this.progress(runtime, "failed", error instanceof Error ? error.message : String(error));
      throw error;
    } finally {
      this.running = false;
    }
  }

  bundledPythonVersion(manifest) {
    return this.platform === "darwin" ? manifest?.python?.macVersion || manifest?.python?.version || "" : manifest?.python?.version || "";
  }

  async bundledInstaller(manifest, runtime) {
    const entry = runtime === "python" ? manifest.python : manifest.r;
    const key = runtime === "python" ? pythonInstallerKey(this.platform) : rInstallerKey(this.platform, this.arch);
    const installer = this.platformPath(this.payloadRoot(), entry[key]);
    await requireFile(installer, `bundled ${runtime === "r" ? "R" : "Python"} installer`);
    return {
      installer,
      version: runtime === "python" ? this.bundledPythonVersion(manifest) : entry.version,
      channel: "bundled",
      sourceUrl: "bundled payload",
      sha256: ""
    };
  }

  async latestInstaller(runtime, expectedVersion = "") {
    this.progress(runtime, "resolving", "Looking up the current stable release from the official source.");
    const release = runtime === "python"
      ? await resolveLatestPython({ platform: this.platform, fetchImpl: this.fetchImpl })
      : await resolveLatestR({ platform: this.platform, arch: this.arch, fetchImpl: this.fetchImpl });
    if (expectedVersion && release.version !== expectedVersion) throw new Error("The online version changed after it was checked. Check again before installing.");
    const destination = this.platformPath(this.paths.downloadCache, runtime, `${release.version}-${release.filename}`);
    this.log(`Downloading ${release.name} ${release.version} from its official source.`);
    this.progress(runtime, "downloading", `Downloading ${release.name} ${release.version}.`, 0);
    const download = await downloadFile({
      url: release.url,
      destination,
      fetchImpl: this.fetchImpl,
      onProgress: (received, total) => {
        const percent = total ? Math.round((received / total) * 100) : null;
        const message = total
          ? `Downloaded ${Math.round(received / 1024 / 1024)} MB of ${Math.round(total / 1024 / 1024)} MB.`
          : `Downloaded ${Math.round(received / 1024 / 1024)} MB.`;
        this.progress(runtime, "downloading", message, percent);
      }
    });
    await this.verifyDownloadedInstaller(download.file, runtime);
    this.log(`${download.cached ? "Using cached" : "Downloaded"} installer SHA-256: ${download.sha256}`);
    return { installer: download.file, version: release.version, channel: "latest", sourceUrl: release.url, sha256: download.sha256 };
  }

  async verifyDownloadedInstaller(file, runtime) {
    this.progress(runtime, "verifying", "Verifying the downloaded installer signature.");
    if (this.platform === "win32") {
      const escaped = file.replaceAll("'", "''");
      const script = `$signature = Get-AuthenticodeSignature -LiteralPath '${escaped}'; if ($signature.Status -ne 'Valid') { Write-Error \"Invalid installer signature: $($signature.Status)\"; exit 1 }; Write-Output $signature.SignerCertificate.Subject`;
      await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { onLog: (message) => this.log(message) });
    } else {
      await run("pkgutil", ["--check-signature", file], { onLog: (message) => this.log(message) });
    }
  }

  async macExecutableFiles(directory) {
    let entries;
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch {
      return [];
    }
    const files = [];
    for (const entry of entries) {
      const candidate = path.posix.join(directory, entry.name);
      if (entry.isDirectory()) files.push(...await this.macExecutableFiles(candidate));
      else if (entry.isFile() && (entry.name === "Python" || entry.name === "Rscript" || /^python(?:\d+(?:\.\d+)*)?$/.test(entry.name) || /\.(?:dylib|so)$/.test(entry.name))) files.push(candidate);
    }
    return files;
  }

  async relocateMacFramework(runtime, framework) {
    const officialPrefix = runtime === "python"
      ? "/Library/Frameworks/Python.framework"
      : "/Library/Frameworks/R.framework";
    const files = await this.macExecutableFiles(framework);
    for (const file of files) {
      let changed = false;
      let dependencies = "";
      try {
        dependencies = await capture("otool", ["-L", file]);
      } catch {
        continue;
      }
      const references = dependencies
        .split(/\r?\n/)
        .map((line) => line.trim().match(/^(\S+) \(/)?.[1] || "")
        .filter((dependency) => dependency.startsWith(officialPrefix));
      for (const reference of new Set(references)) {
        const replacement = `${framework}${reference.slice(officialPrefix.length)}`;
        await run("install_name_tool", ["-change", reference, replacement, file], { onLog: (message) => this.log(message) });
        changed = true;
      }
      if (changed) await run("codesign", ["--force", "--sign", "-", file], { onLog: (message) => this.log(message) });
    }
    if (runtime === "r") {
      const resources = path.posix.join(framework, "Resources");
      for (const file of [path.posix.join(resources, "bin", "R"), path.posix.join(resources, "etc", "Renviron")]) {
        try {
          const content = await fs.readFile(file, "utf8");
          const relocated = content.replaceAll(`${officialPrefix}/Resources`, resources);
          const shellSafe = file.endsWith("/bin/R")
            ? relocated.replace(/^([A-Za-z_][A-Za-z0-9_]*)=(\/[^\n]+)$/gm, (line, name, value) => value.startsWith(resources) ? `${name}=${quotePosix(value)}` : line)
            : relocated;
          await fs.writeFile(file, shellSafe, "utf8");
        } catch { /* Optional text configuration not present in a future R package layout. */ }
      }
    }
  }

  async extractMacFramework({ installer, runtime, source, destination, executable }) {
    if (this.platform !== "darwin") throw new Error("macOS package extraction is only available on macOS.");
    const staging = path.posix.join(this.paths.base, `.${runtime}-package-${process.pid}-${Date.now()}`);
    const expanded = path.posix.join(staging, "expanded");
    const framework = path.posix.join(staging, "framework");
    try {
      await fs.rm(staging, { recursive: true, force: true, maxRetries: 6, retryDelay: 400 });
      await fs.mkdir(staging, { recursive: true });
      this.log(`Extracting the signed ${runtime === "r" ? "R" : "Python"} package into the application-managed directory.`);
      await run("pkgutil", ["--expand-full", installer, expanded], { onLog: (message) => this.log(message) });
      const payload = path.posix.join(expanded, source);
      await requireFile(payload, `expanded ${runtime === "r" ? "R" : "Python"} framework payload`);
      await fs.cp(payload, framework, { recursive: true, verbatimSymlinks: true });
      await requireFile(path.posix.join(framework, executable), `extracted ${runtime === "r" ? "R" : "Python"} executable`);
      this.assertManagedPath(destination);
      await fs.mkdir(path.posix.dirname(destination), { recursive: true });
      await fs.rm(destination, { recursive: true, force: true, maxRetries: 6, retryDelay: 400 });
      await fs.rename(framework, destination);
      await this.relocateMacFramework(runtime, destination);
    } finally {
      await fs.rm(staging, { recursive: true, force: true, maxRetries: 6, retryDelay: 400 });
    }
  }

  async selectInstaller(manifest, runtime, channel, expectedVersion = "") {
    return channel === "latest" ? this.latestInstaller(runtime, expectedVersion) : this.bundledInstaller(manifest, runtime);
  }

  async windowsPythonRegistrations(version) {
    if (this.platform !== "win32") return [];
    const minor = pythonMinorVersion(version);
    if (!/^\d+\.\d+$/.test(minor)) return [];
    const keyPath = `Software\\Python\\PythonCore\\${minor}\\InstallPath`;
    const script = `
$registrations = @()
foreach ($entry in @(
  [PSCustomObject]@{ scope = 'HKCU'; hive = [Microsoft.Win32.Registry]::CurrentUser },
  [PSCustomObject]@{ scope = 'HKLM'; hive = [Microsoft.Win32.Registry]::LocalMachine }
)) {
  $key = $entry.hive.OpenSubKey('${keyPath}')
  if ($null -ne $key) {
    try {
      $value = $key.GetValue('')
      if ($null -ne $value) {
        $registrations += [PSCustomObject]@{ scope = $entry.scope; path = [string]$value }
      }
    } finally {
      $key.Dispose()
    }
  }
}
$registrations | ConvertTo-Json -Compress
`;
    const output = await probe("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script]);
    if (!output) return [];
    try {
      const parsed = JSON.parse(output);
      return (Array.isArray(parsed) ? parsed : [parsed]).filter((entry) => entry && typeof entry.path === "string" && entry.path);
    } catch {
      return [];
    }
  }

  pythonInstallationFailure(error) {
    const exitCode = Number.isInteger(error?.exitCode) ? `Python installer exited with ${error.exitCode}. ` : "";
    return new Error(`${exitCode}Managed Python was not created. Check ${this.paths.pythonInstallerLog} for installer details, then retry.`);
  }

  async recoverWindowsPythonInstallation({ candidate, installArguments, installerError }) {
    if (await exists(this.paths.pythonBinary)) {
      this.log("Python installer returned a non-zero exit code after creating managed Python; accepting the completed installation.");
      return;
    }

    const registrations = await this.windowsPythonRegistrations(candidate.version);
    const managedRegistration = registrations.find((entry) => normalizeWindowsPath(entry.path) === normalizeWindowsPath(this.paths.pythonHome));
    if (managedRegistration) {
      this.log("Detected a stale registration for the missing managed Python. Repairing the registered managed instance instead of uninstalling it.");
      this.progress("python", "repairing", "Repairing the missing managed Python files.");
      try {
        await run(candidate.installer, ["/repair", ...installArguments], { onLog: (message) => this.log(message) });
      } catch (error) {
        if (await exists(this.paths.pythonBinary)) {
          this.log("Python repair returned a non-zero exit code after creating managed Python; accepting the completed installation.");
          return;
        }
        throw this.pythonInstallationFailure(error);
      }
    } else {
      const foreignRegistration = registrations.find((entry) => normalizeWindowsPath(entry.path) !== normalizeWindowsPath(this.paths.pythonHome));
      if (foreignRegistration) {
        throw new Error(`Python ${pythonMinorVersion(candidate.version)} is registered at a different location (${foreignRegistration.path}, ${foreignRegistration.scope}). 科研运行时 will not modify that Python installation. Check ${this.paths.pythonInstallerLog}, repair or remove the stale registration, then try again.`);
      }
      if (await exists(this.paths.pythonHome)) {
        this.log("Removing the incomplete managed Python directory before retrying the installer.");
        this.assertManagedPath(this.paths.pythonHome);
        await this.stopManagedRuntimeProcesses(this.paths.pythonHome);
        await fs.rm(this.paths.pythonHome, { recursive: true, force: true, maxRetries: 6, retryDelay: 400 });
      } else if (installerError?.exitCode === 1603) {
        this.log("Python installer returned 1603 without creating a registration. Retrying once for a transient installer failure.");
      }
      this.progress("python", "repairing", "Retrying the isolated Python installation.");
      try {
        await run(candidate.installer, installArguments, { onLog: (message) => this.log(message) });
      } catch (error) {
        if (await exists(this.paths.pythonBinary)) {
          this.log("Python installer returned a non-zero exit code after creating managed Python; accepting the completed installation.");
          return;
        }
        throw this.pythonInstallationFailure(error);
      }
    }

    if (!(await exists(this.paths.pythonBinary))) throw this.pythonInstallationFailure(installerError);
  }

  async ensureWritableWindowsPythonTarget() {
    if (this.platform !== "win32") return;
    const target = this.paths.pythonHome;
    const probe = path.win32.join(target, `.runtime-provisioner-write-test-${process.pid}-${Date.now()}`);
    this.assertManagedPath(target);
    try {
      await fs.mkdir(target, { recursive: true });
      await fs.writeFile(probe, "", { flag: "wx" });
    } catch (error) {
      const detail = error instanceof Error && error.message ? ` (${error.message})` : "";
      throw new Error(`The managed Python directory is not writable: ${target}. Check current-user directory permissions, then retry. Installer log: ${this.paths.pythonInstallerLog}.${detail}`);
    } finally {
      await fs.rm(probe, { force: true }).catch(() => {});
    }
  }

  windowsPythonInstallArguments() {
    return [
      "/quiet",
      "InstallAllUsers=0",
      "PrependPath=0",
      "Include_launcher=0",
      "Include_pip=1",
      `TargetDir=${this.paths.pythonHome}`,
      "/log",
      this.paths.pythonInstallerLog
    ];
  }

  async recordInstallation(name, record) {
    const config = await this.config();
    await this.saveConfig({
      installations: {
        ...(config.installations || {}),
        [name]: { ...record, installedAt: new Date().toISOString() }
      }
    });
  }

  async updateInstallations(update) {
    const config = await this.config();
    await this.saveConfig({ installations: update({ ...(config.installations || {}) }) });
  }

  async installPython(options = {}) {
    const channel = normalizeChannel(options);
    const repair = Boolean(options?.repair);
    return this.exclusive("Installing managed Python", "python", async () => {
      const before = await this.status();
      if (channel === "bundled" && before.runtimes.python.source === "local") this.log("Detected local Python. Installing the bundled Python separately in the application-managed directory.");
      const manifest = await this.manifest();
      const candidate = await this.selectInstaller(manifest, "python", channel, options?.expectedVersion || "");
      const current = (await this.config()).installations?.python || {};
      await fs.mkdir(this.paths.base, { recursive: true });
      if (this.platform === "win32") {
        const currentPython = await exists(this.paths.pythonBinary);
        const updateRequested = current.version && current.version !== candidate.version;
        if (!currentPython || updateRequested || repair || !current.version || (channel === "latest" && !current.version)) {
          await this.ensureWritableWindowsPythonTarget();
          this.progress("python", "installing", "Installing CPython.");
          this.log(`Installing managed Python in ${this.paths.pythonHome}.`);
          const installArguments = this.windowsPythonInstallArguments();
          let installerError;
          try {
            await run(candidate.installer, installArguments, { onLog: (message) => this.log(message) });
          } catch (error) {
            if (error.exitCode !== 1603) throw error;
            installerError = error;
          }
          if (installerError && await exists(this.paths.pythonBinary)) {
            this.log("Python installer returned 1603 after creating managed Python; accepting the completed installation.");
          }
          if (!(await exists(this.paths.pythonBinary))) {
            await this.recoverWindowsPythonInstallation({ candidate, installArguments, installerError });
          }
        }
        await requireFile(this.paths.pythonBinary, "managed Python executable (check python-install.log for installer details)");
        this.progress("python", "pip", "Ensuring the bundled pip module is available.");
        await run(this.paths.pythonBinary, ["-m", "ensurepip", "--upgrade"], { onLog: (message) => this.log(message) });
        await run(this.paths.pythonBinary, ["-m", "pip", "--version"], { onLog: (message) => this.log(message) });
      } else {
        const currentPython = await exists(this.paths.pythonBinary);
        const updateRequested = current.version && current.version !== candidate.version;
        if (!currentPython || updateRequested || repair || !current.version || (channel === "latest" && !current.version)) {
          this.progress("python", "installing", "Extracting the CPython framework into the isolated application directory.");
          await this.extractMacFramework({
            installer: candidate.installer,
            runtime: "python",
            source: path.posix.join("Python_Framework.pkg", "Payload"),
            destination: this.paths.pythonFramework,
            executable: path.posix.join("Versions", "Current", "bin", "python3")
          });
        }
        await requireFile(this.paths.pythonBinary, "managed Python executable");
        await run(this.paths.pythonBinary, ["-c", "import ssl, sqlite3; print('Managed Python is ready.')"], { onLog: (message) => this.log(message) });
      }
      await this.recordInstallation("python", { ...candidate, scope: "managed" });
      this.log("Python is ready.");
      return this.status();
    });
  }

  async pythonBootstrap(status) {
    const python = status.runtimes.python;
    if (!python.installed || !python.executable) throw new Error("Install Python or make an existing Python available on PATH first.");
    return python;
  }

  async ensureMacStataPython(manifest) {
    if (this.platform !== "darwin") throw new Error("macOS Stata Python setup is only available on macOS.");
    const expectedVersion = this.bundledPythonVersion(manifest);
    let installedVersion = "";
    if (await exists(this.paths.pythonBinary)) {
      try {
        installedVersion = (await capture(this.paths.pythonBinary, ["-c", "import sys; print('.'.join(map(str, sys.version_info[:3])))"])).trim();
      } catch { /* Replace an incomplete managed runtime. */ }
    }
    if (installedVersion !== expectedVersion) {
      const candidate = await this.bundledInstaller(manifest, "python");
      this.progress("stata", "python", `Installing the shared isolated Python ${expectedVersion} runtime for Stata CLI.`);
      await this.extractMacFramework({
        installer: candidate.installer,
        runtime: "python",
        source: path.posix.join("Python_Framework.pkg", "Payload"),
        destination: this.paths.pythonFramework,
        executable: path.posix.join("Versions", "Current", "bin", "python3")
      });
      await this.recordInstallation("python", {
        ...candidate,
        channel: "bundled",
        scope: "managed"
      });
    }
    await requireFile(this.paths.pythonBinary, "shared Stata-compatible managed Python executable");
    await run(this.paths.pythonBinary, ["-c", "import ssl; print('Shared Stata Python is ready.')"], { onLog: (message) => this.log(message) });
    return { source: "managed", version: expectedVersion, executable: this.paths.pythonBinary };
  }

  async removeLegacyStataPythonHome() {
    if (!(await exists(this.paths.legacyStataPythonHome))) return;
    this.assertManagedPath(this.paths.legacyStataPythonHome);
    await fs.rm(this.paths.legacyStataPythonHome, { recursive: true, force: true, maxRetries: 6, retryDelay: 400 });
    this.log("Removed the obsolete dedicated Stata Python runtime; stata-cli now uses the shared managed Python.");
  }

  async installJupyter(options = {}) {
    const channel = normalizeChannel(options);
    return this.exclusive("Installing managed Jupyter", "jupyter", async () => {
      const before = await this.status();
      if (before.legacy.present) throw new Error("Migrate the legacy shared environment before installing an independent Jupyter environment.");
      const python = await this.pythonBootstrap(before);
      const manifest = await this.manifest();
      const jupyterRequirements = requirements(manifest.packages.jupyter);
      let confirmedPackages = [];
      if (channel === "bundled") {
        const requiredPython = pythonMinorVersion(this.bundledPythonVersion(manifest));
        const availablePython = pythonMinorVersion(python.version);
        if (!requiredPython || availablePython !== requiredPython) {
          throw new Error(`The bundled Jupyter wheelhouse requires Python ${requiredPython || "3.12"}, but the available Python is ${availablePython || "an unknown version"}. Repair or install the managed Python ${requiredPython || "3.12"} runtime, or use the latest (online) channel.`);
        }
      }
      if (channel === "latest") {
        confirmedPackages = normalizeExpectedPackages(options?.expectedPackages);
        const release = await resolveLatestJupyter({ fetchImpl: this.fetchImpl });
        if (release.packages.some((item) => confirmedPackages.find((entry) => entry.name === item.name)?.version !== item.version)) {
          throw new Error("The online Jupyter versions changed after they were checked. Check again before installing.");
        }
      }
      await fs.mkdir(this.paths.base, { recursive: true });
      const hasJupyter = await exists(this.paths.jupyterBinary);
      const hasJupyterPython = await exists(this.jupyterPythonBinary());
      let jupyterPythonVersion = "";
      if (hasJupyter && hasJupyterPython && this.platform === "darwin" && python.source === "managed") {
        try {
          jupyterPythonVersion = (await capture(this.jupyterPythonBinary(), ["-c", "import sys; print('.'.join(map(str, sys.version_info[:3])))"])).trim();
        } catch { /* Recreate an incomplete environment. */ }
      }
      const recreateJupyterEnvironment = !hasJupyter || !hasJupyterPython
        || (this.platform === "darwin" && python.source === "managed" && jupyterPythonVersion !== this.bundledPythonVersion(manifest));
      if (recreateJupyterEnvironment) {
        if (await exists(this.paths.jupyterEnv)) {
          this.log("Removing the incomplete or incompatible managed Jupyter environment before recreating it.");
          this.assertManagedPath(this.paths.jupyterEnv);
          await this.stopManagedRuntimeProcesses(this.paths.jupyterEnv);
          await fs.rm(this.paths.jupyterEnv, { recursive: true, force: true, maxRetries: 6, retryDelay: 400 });
        }
        this.progress("jupyter", "environment", "Creating the isolated Jupyter environment.");
        await run(python.executable, ["-m", "venv", this.paths.jupyterEnv], { onLog: (message) => this.log(message) });
      }
      this.progress("jupyter", "packages", channel === "latest" ? "Installing the latest Jupyter packages from PyPI." : "Installing the bundled Jupyter packages.");
      if (channel === "bundled") {
        const wheelhouse = this.platformPath(this.payloadRoot(), manifest.wheelhouse[platformKey(this.platform, this.arch)]);
        await requireFile(wheelhouse, "offline Python wheelhouse");
        await run(this.jupyterPythonBinary(), ["-m", "pip", "install", "--no-index", "--find-links", wheelhouse, "--upgrade", ...jupyterRequirements], { onLog: (message) => this.log(message) });
      } else {
        await run(this.jupyterPythonBinary(), ["-m", "pip", "install", "--index-url", "https://pypi.org/simple", "--upgrade", ...confirmedPackages.map((item) => `${item.name}==${item.version}`)], { onLog: (message) => this.log(message) });
      }
      await this.recordInstallation("jupyter", {
        channel,
        version: channel === "bundled" ? jupyterRequirements.map(versionFromRequirement).filter(Boolean).join(" / ") : confirmedPackages.map((item) => item.version).join(" / "),
        pythonSource: python.source,
        pythonExecutable: python.executable
      });
      this.log("Jupyter is ready.");
      return this.status();
    });
  }

  jupyterPythonBinary() {
    return this.platform === "win32"
      ? path.win32.join(this.paths.jupyterEnv, "Scripts", "python.exe")
      : path.posix.join(this.paths.jupyterEnv, "bin", "python");
  }

  stataPythonBinary() {
    return this.platform === "win32"
      ? path.win32.join(this.paths.stataEnv, "Scripts", "python.exe")
      : path.posix.join(this.paths.stataEnv, "bin", "python");
  }

  async installR(options = {}) {
    const channel = normalizeChannel(options);
    const repair = Boolean(options?.repair);
    return this.exclusive("Installing managed R", "r", async () => {
      const before = await this.status();
      if (channel === "bundled" && before.runtimes.r.source === "local") this.log("Detected local R. Installing the bundled R separately in the application-managed directory.");
      const manifest = await this.manifest();
      const candidate = await this.selectInstaller(manifest, "r", channel, options?.expectedVersion || "");
      const current = (await this.config()).installations?.r || {};
      await fs.mkdir(this.paths.base, { recursive: true });
      const existing = await exists(this.paths.rBinary);
      const updateRequested = current.version && current.version !== candidate.version;
      const shouldInstall = !existing || updateRequested || repair || !current.version || (channel === "latest" && !current.version);
      if (shouldInstall && this.platform === "win32") {
        this.progress("r", "installing", "Installing R.");
        const args = ["/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART", `\"/DIR=${this.paths.rHome}\"`, `\"/LOG=${this.paths.rInstallerLog}\"`];
        try {
          await run(candidate.installer, args, { verbatim: true, onLog: (message) => this.log(message) });
        } catch (error) {
          if (await exists(this.paths.rBinary)) {
            this.log("R installer returned a non-zero exit code after creating R; accepting the completed installation.");
          } else {
            this.log("The R installer failed before R was created; retrying once after transient locks.");
            await new Promise((resolve) => setTimeout(resolve, 2000));
            await run(candidate.installer, args, { verbatim: true, onLog: (message) => this.log(message) });
          }
        }
      } else if (shouldInstall) {
        this.progress("r", "installing", "Extracting the R framework into the isolated application directory.");
        await this.extractMacFramework({
          installer: candidate.installer,
          runtime: "r",
          source: path.posix.join("R-fw.pkg", "Payload", "R.framework"),
          destination: this.paths.rFramework,
          executable: path.posix.join("Resources", "bin", "R")
        });
      }
      await requireFile(this.paths.rBinary, "R executable (check r-install.log for installer details)");
      if (this.platform === "darwin") await run(this.paths.rBinary, ["--version"], { onLog: (message) => this.log(message) });
      await this.recordInstallation("r", { ...candidate, scope: "managed" });
      this.log("R is ready.");
      return this.status();
    });
  }

  async setStataExecutable(executablePath) {
    if (!isAbsolutePath(executablePath, this.platform)) throw new Error("Select an absolute path to the Stata executable.");
    if (this.platform === "win32" && path.win32.extname(executablePath).toLowerCase() !== ".exe") {
      throw new Error("Select the Stata .exe file, such as Stata18.exe.");
    }
    const resolvedExecutable = this.normalizeStataExecutablePath(executablePath);
    await requireFile(resolvedExecutable, "selected Stata executable");
    await this.saveConfig({ stataExecutablePath: resolvedExecutable });
    return this.status();
  }

  async installStataCli() {
    return this.exclusive("Installing managed stata-cli", "stata", async () => {
      const current = await this.status();
      if (current.legacy.present) throw new Error("Migrate the legacy shared environment before installing an independent stata-cli environment.");
      if (!current.stataReady) throw new Error("Select the installed Stata executable before installing stata-cli.");
      const manifest = await this.manifest();
      const python = this.platform === "darwin" ? await this.ensureMacStataPython(manifest) : await this.pythonBootstrap(current);
      if (this.platform === "darwin") await this.removeLegacyStataPythonHome();
      const wheelhouse = this.platformPath(this.payloadRoot(), manifest.wheelhouse[platformKey(this.platform, this.arch)]);
      await requireFile(wheelhouse, "offline Python wheelhouse");
      const expectedMinor = pythonMinorVersion(python.version);
      let existingMinor = "";
      if (await exists(this.stataPythonBinary())) {
        try {
          existingMinor = pythonMinorVersion(await capture(this.stataPythonBinary(), ["-c", "import sys; print('.'.join(map(str, sys.version_info[:3])))"]));
        } catch { /* Recreate incomplete environments. */ }
      }
      const recreateEnvironment = !(await exists(this.paths.stataCliBinary)) || (expectedMinor && existingMinor !== expectedMinor);
      if (recreateEnvironment) {
        if (await exists(this.paths.stataEnv)) {
          this.log("Replacing the previous stata-cli environment with the shared Stata-compatible Python runtime.");
          this.assertManagedPath(this.paths.stataEnv);
          await fs.rm(this.paths.stataEnv, { recursive: true, force: true, maxRetries: 6, retryDelay: 400 });
        }
        this.progress("stata", "environment", "Creating the isolated stata-cli environment.");
        await run(python.executable, ["-m", "venv", this.paths.stataEnv], { onLog: (message) => this.log(message) });
      }
      this.progress("stata", "packages", "Installing bundled stata-cli.");
      await run(this.stataPythonBinary(), ["-m", "pip", "install", "--no-index", "--find-links", wheelhouse, "--upgrade", manifest.packages.stataCli], { onLog: (message) => this.log(message) });
      await this.recordInstallation("stata", {
        channel: "bundled",
        version: manifest.packages.stataCli.replace(/^stata-cli==/, ""),
        pythonSource: python.source,
        pythonExecutable: python.executable
      });
      await this.validateStata();
      this.log("stata-cli is ready.");
      return this.status();
    });
  }

  async validateStata() {
    const config = await this.config();
    if (!config.stataExecutablePath) throw new Error("Select the installed Stata executable first.");
    await requireFile(this.paths.stataCliBinary, "stata-cli executable");
    await requireFile(config.stataExecutablePath, "selected Stata executable");
    this.progress("stata", "validating", "Checking the selected Stata executable through batch-mode stata-cli.");
    await run(this.paths.stataCliBinary, ["--stata-path", config.stataExecutablePath, "--no-daemon", "run", "display 1"], {
      env: { STATA_PATH: config.stataExecutablePath },
      onLog: (message) => this.log(message)
    });
    return this.status();
  }

  async checkLatest(runtime) {
    if (!new Set(["python", "jupyter", "r"]).has(runtime)) throw new Error("Online version checks are available for Python, Jupyter, and R only.");
    return this.exclusive(`Checking the latest ${runtime} version`, runtime, async () => {
      const current = (await this.status()).runtimes[runtime];
      if (runtime === "jupyter") {
        const release = await resolveLatestJupyter({ fetchImpl: this.fetchImpl });
        const availableVersion = release.packages.map((item) => item.version).join(" / ");
        const currentVersion = current.version || "";
        const updateAvailable = !currentVersion || release.packages.some((item, index) => compareVersions(item.version, currentVersion.split("/").map((value) => value.trim())[index] || "0") > 0);
        return { runtime, currentVersion, availableVersion, packages: release.packages, updateAvailable };
      }
      const release = runtime === "python"
        ? await resolveLatestPython({ platform: this.platform, fetchImpl: this.fetchImpl })
        : await resolveLatestR({ platform: this.platform, arch: this.arch, fetchImpl: this.fetchImpl });
      return {
        runtime,
        currentVersion: current.version || "",
        availableVersion: release.version,
        updateAvailable: !current.version || compareVersions(release.version, current.version) > 0
      };
    }, "Online version check complete.");
  }

  assertManagedPath(candidate) {
    const targetPath = this.platform === "win32" ? path.win32 : path.posix;
    const relative = targetPath.relative(this.paths.base, candidate);
    if (!relative || relative.startsWith("..") || targetPath.isAbsolute(relative)) {
      throw new Error("Refusing to remove a path outside the managed runtime directory.");
    }
  }

  async stopManagedRuntimeProcesses(destination) {
    if (this.platform !== "win32") return;
    const escaped = destination.replaceAll("'", "''");
    const script = `
$root = [IO.Path]::GetFullPath('${escaped}').TrimEnd('\\')
function Test-ManagedRuntimePath([string]$value) {
  if ([string]::IsNullOrWhiteSpace($value)) { return $false }
  $candidate = $value.Trim().TrimStart('"')
  return $candidate.Equals($root, [StringComparison]::OrdinalIgnoreCase) -or $candidate.StartsWith("$root\\", [StringComparison]::OrdinalIgnoreCase)
}
$processes = @(Get-CimInstance Win32_Process | Where-Object {
  (Test-ManagedRuntimePath ([string]$_.ExecutablePath)) -or (Test-ManagedRuntimePath ([string]$_.CommandLine))
})
foreach ($process in $processes) {
  try {
    Stop-Process -Id $process.ProcessId -Force -ErrorAction Stop
    Write-Output "Stopped managed process $($process.ProcessId): $($process.Name)"
  } catch {
    if ($_.Exception.Message -notmatch 'not found|Cannot find') { throw }
  }
}
`;
    await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { onLog: (message) => this.log(message) });
  }

  async removeManagedRuntimes({ targets } = {}) {
    const selected = [...new Set(Array.isArray(targets) ? targets : [])];
    if (!selected.length || selected.some((target) => !RUNTIMES.has(target))) {
      throw new Error("Select one or more managed runtimes to remove.");
    }
    return this.exclusive("Removing managed runtimes", "system", async () => {
      const before = await this.status();
      const targetPaths = {
        python: this.paths.pythonHome,
        jupyter: this.paths.jupyterEnv,
        r: this.paths.rHome,
      stata: this.paths.stataEnv,
        legacy: this.paths.legacyPythonEnv
      };
      if (selected.includes("python")) {
        const missingDependents = before.runtimes.python.dependents.filter((id) => !selected.includes(id));
        if (missingDependents.length) throw new Error(`Removing Python also requires removing: ${missingDependents.join(", ")}.`);
      }
      for (const target of selected) {
        if (target === "legacy") {
          if (!before.legacy.present) throw new Error("No legacy shared environment is available to migrate.");
          continue;
        }
        const runtime = before.runtimes[target];
        const staleManagedDirectory = await exists(targetPaths[target]);
        if ((!runtime?.installed || !runtime.removable) && !staleManagedDirectory) {
          throw new Error(`${target} is not an application-managed runtime that can be removed.`);
        }
      }
      const removed = [];
      try {
        for (const target of selected) {
          const destination = targetPaths[target];
          this.assertManagedPath(destination);
          this.progress(target, "removing", `Removing managed ${target === "stata" ? "stata-cli" : target}.`);
          await this.stopManagedRuntimeProcesses(destination);
          await fs.rm(destination, { recursive: true, force: true, maxRetries: 6, retryDelay: 400 });
          removed.push(target);
          this.log(`Removed managed ${target === "stata" ? "stata-cli" : target}.`);
          this.progress(target, "complete", `Removed managed ${target === "stata" ? "stata-cli" : target}.`, 100);
        }
      } finally {
        if (removed.length) {
          await this.updateInstallations((installations) => {
            for (const target of removed) {
              if (target === "legacy") {
                delete installations.jupyter;
                delete installations.stata;
                if (installations.python) delete installations.python.jupyterVersion;
              } else {
                delete installations[target];
              }
            }
            return installations;
          });
          await this.cleanupCommandIntegration(removed);
        }
      }
      return this.status();
    }, "Managed runtimes removed.");
  }

  async migrateLegacyEnvironment() {
    return this.removeManagedRuntimes({ targets: ["legacy"] });
  }

  async openManagedFolder(shell) {
    await fs.mkdir(this.paths.base, { recursive: true });
    return shell.openPath(this.paths.base);
  }
}
