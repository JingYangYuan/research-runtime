import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, mock, test } from "node:test";
import { InstallerService } from "../app/installer-service.mjs";

const manifest = {
  schemaVersion: 2,
  python: {
    version: "3.12.10",
    windowsInstaller: "python/py-setup.exe",
    macVersion: "3.11.15",
    macInstaller: "python/py-setup.pkg"
  },
  r: { version: "4.5.3", windowsInstaller: "r/r-setup.exe", macArm64Installer: "r/r-setup-arm64.pkg", macX64Installer: "r/r-setup-x64.pkg" },
  wheelhouse: {
    "win32-x64": "wheels/win32-x64",
    "darwin-x64": "wheels/darwin-x64",
    "darwin-arm64": "wheels/darwin-arm64"
  },
  packages: { jupyter: ["jupyterlab==4.6.2", "notebook==7.6.0", "ipykernel==7.3.0"], stataCli: "stata-cli==0.5.2.post6" }
};

let existingPaths;
let configStore;
let spawnCalls;
let removalCalls;
let spawnImpl;
let removeImpl;
let writeFileImpl;
let environmentStore;

function fakeChild({ code = 0, stderr = "", stdout = "" } = {}) {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  setImmediate(() => {
    if (stdout) child.stdout.emit("data", stdout);
    if (stderr) child.stderr.emit("data", stderr);
    child.emit("close", code);
  });
  return child;
}

function sameOrChild(candidate, parent) {
  const value = String(candidate).toLowerCase();
  const root = String(parent).toLowerCase().replace(/[\\/]$/, "");
  return value === root || value.startsWith(`${root}\\`) || value.startsWith(`${root}/`);
}

function installMocks() {
  existingPaths = new Set();
  configStore = undefined;
  spawnCalls = [];
  removalCalls = [];
  spawnImpl = undefined;
  removeImpl = undefined;
  writeFileImpl = undefined;
  environmentStore = {
    state: { path: "C:\\existing", stataPath: "" },
    writes: [],
    async read() { return { ...this.state }; },
    async write(next) {
      this.writes.push(next);
      this.state = { path: next.path, stataPath: next.stataPath === undefined ? "" : next.stataPath };
    }
  };
  mock.method(fs, "access", async (candidate) => {
    if (existingPaths.has(String(candidate))) return;
    throw new Error("ENOENT");
  });
  mock.method(fs, "readFile", async (file) => {
    const name = String(file);
    if (name.endsWith("manifest.json")) return JSON.stringify(manifest);
    if (name.endsWith("runtime-provisioner.json")) {
      if (configStore) return configStore;
      throw new Error("ENOENT");
    }
    throw new Error("ENOENT");
  });
  mock.method(fs, "mkdir", async () => {});
  mock.method(fs, "cp", async (source, destination) => {
    const from = String(source);
    const to = String(destination);
    if (from.includes("Python_Framework.pkg")) existingPaths.add(path.posix.join(to, "Versions", "Current", "bin", "python3"));
    if (from.includes("R-fw.pkg")) existingPaths.add(path.posix.join(to, "Resources", "bin", "R"));
  });
  mock.method(fs, "writeFile", async (file, content) => {
    if (writeFileImpl) return writeFileImpl(file, content);
    if (String(file).endsWith("runtime-provisioner.json.tmp")) configStore = String(content);
  });
  mock.method(fs, "rename", async (source, destination) => {
    const from = String(source);
    const to = String(destination);
    for (const entry of [...existingPaths]) {
      if (sameOrChild(entry, from)) {
        const relative = path.posix.relative(from, entry);
        existingPaths.add(relative ? path.posix.join(to, relative) : to);
      }
    }
  });
  mock.method(fs, "rm", async (file, options) => {
    removalCalls.push({ file: String(file), options });
    if (removeImpl) return removeImpl({ file: String(file), options });
    for (const entry of [...existingPaths]) {
      if (sameOrChild(entry, file)) existingPaths.delete(entry);
    }
  });
  mock.method(childProcess, "spawn", (command, args, options) => {
    const record = { command: String(command), args: (args ?? []).map(String), options };
    spawnCalls.push(record);
    return spawnImpl ? spawnImpl(record) : fakeChild();
  });
}

function makeService({ platform = "win32", arch = "x64", fetchImpl, detectSystem = false, userEnvironment = environmentStore } = {}) {
  const logs = [];
  const progress = [];
  const service = new InstallerService({
    appData: platform === "win32" ? "C:\\fake\\appData" : "/fake/appData",
    resourcesPath: platform === "win32" ? "C:\\fake\\resources" : "/fake/resources",
    platform,
    arch,
    emitLog: (message) => logs.push(message),
    emitProgress: (message) => progress.push(message),
    fetchImpl,
    detectSystem,
    environmentStore: userEnvironment
  });
  return { service, logs, progress };
}

function managed(...segments) {
  return path.win32.join("C:\\fake\\appData", "managed-runtime", ...segments);
}

function payload(...segments) {
  return path.win32.join("C:\\fake\\resources", "runtime-payload", ...segments);
}

function macPayload(...segments) {
  return path.posix.join("/fake/resources", "runtime-payload", ...segments);
}

function managedPython() {
  return managed("python", "python.exe");
}

function jupyterPython() {
  return managed("jupyter-env", "Scripts", "python.exe");
}

function jupyterBinary() {
  return managed("jupyter-env", "Scripts", "jupyter.exe");
}

function stataPython() {
  return managed("stata-cli-env", "Scripts", "python.exe");
}

function stataBinary() {
  return managed("stata-cli-env", "Scripts", "stata-cli.exe");
}

afterEach(() => mock.restoreAll());

test("rejects concurrent runtime operations and releases the lock afterwards", async () => {
  installMocks();
  const { service } = makeService();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const first = service.exclusive("first", () => gate);
  await assert.rejects(service.exclusive("second", async () => {}), /already in progress/);
  release();
  await first;
  await service.exclusive("third", async () => {});
});

test("fails when the bundled Python installer is missing", async () => {
  installMocks();
  const { service } = makeService();
  await assert.rejects(service.installPython(), /bundled Python installer is missing/);
});

test("does not silently fall back to the bundled Python installer when latest lookup fails", async () => {
  installMocks();
  const { service } = makeService({ fetchImpl: async () => { throw new Error("network unavailable"); } });
  await assert.rejects(service.installPython({ channel: "latest" }), /network unavailable/);
  assert.equal(spawnCalls.length, 0);
});

test("checks the online Python version without downloading or installing", async () => {
  installMocks();
  const page = '<a href="3.13.2/">3.13.2</a>';
  const { service } = makeService({ fetchImpl: async (url) => ({ ok: true, text: async () => page, url }) });
  const result = await service.checkLatest("python");
  assert.deepEqual(result, {
    runtime: "python",
    currentVersion: "",
    availableVersion: "3.13.2",
    updateAvailable: true
  });
  assert.equal(spawnCalls.length, 0);
});

test("refuses an online Python install when the confirmed version has changed", async () => {
  installMocks();
  const page = '<a href="3.13.3/">3.13.3</a>';
  const { service } = makeService({ fetchImpl: async (url) => ({ ok: true, text: async () => page, url }) });
  await assert.rejects(service.installPython({ channel: "latest", expectedVersion: "3.13.2" }), /version changed after it was checked/);
  assert.equal(spawnCalls.length, 0);
});

test("requires confirmed online Jupyter package versions before changing its environment", async () => {
  installMocks();
  existingPaths.add(managedPython());
  const packages = { jupyterlab: "4.7.0", notebook: "7.7.0", ipykernel: "7.4.0" };
  const { service } = makeService({
    fetchImpl: async (url) => ({ ok: true, json: async () => ({ info: { version: packages[url.match(/pypi\/([^/]+)\/json$/)?.[1]] } }), url })
  });
  await assert.rejects(service.installJupyter({ channel: "latest" }), /Check the online Jupyter versions and confirm/);
  await assert.rejects(service.installJupyter({
    channel: "latest",
    expectedPackages: [
      { name: "jupyterlab", version: "4.6.2" },
      { name: "notebook", version: "7.6.0" },
      { name: "ipykernel", version: "7.3.0" }
    ]
  }), /versions changed after they were checked/);
  assert.equal(spawnCalls.length, 0);
});

test("installs only the managed Python base before Jupyter is requested", async () => {
  installMocks();
  existingPaths.add(payload("python", "py-setup.exe"));
  spawnImpl = (record) => {
    if (record.command.endsWith("py-setup.exe")) existingPaths.add(managedPython());
    return fakeChild();
  };
  const { service } = makeService();
  await service.installPython();
  const installer = spawnCalls.find((call) => call.command.endsWith("py-setup.exe"));
  assert.ok(installer);
  assert.ok(installer.args.includes("/quiet"));
  assert.ok(installer.args.includes("InstallAllUsers=0"));
  assert.ok(installer.args.includes("PrependPath=0"));
  assert.ok(installer.args.includes("Include_launcher=0"));
  assert.ok(installer.args.includes(`TargetDir=${managed("python")}`));
  assert.equal(installer.args.some((arg) => arg.startsWith("TargetDir=") && arg !== `TargetDir=${managed("python")}`), false);
  assert.equal(installer.args.some((arg) => /D:\\python/i.test(arg)), false);
  assert.ok(spawnCalls.some((call) => call.command === managedPython() && call.args.join(" ") === "-m ensurepip --upgrade"));
  assert.ok(spawnCalls.some((call) => call.command === managedPython() && call.args.join(" ") === "-m pip --version"));
  assert.equal(spawnCalls.some((call) => call.args.includes("venv")), false);
  assert.equal(spawnCalls.some((call) => call.args.includes("jupyterlab==4.6.2")), false);
  assert.match(configStore, /"python"/);
  assert.doesNotMatch(configStore, /"jupyter"/);
});

test("reports an unwritable managed Python target before starting the Windows installer", async () => {
  installMocks();
  existingPaths.add(payload("python", "py-setup.exe"));
  writeFileImpl = async (file) => {
    if (String(file).includes(".runtime-provisioner-write-test-")) {
      const error = new Error("EACCES: permission denied");
      error.code = "EACCES";
      throw error;
    }
  };
  const { service } = makeService();
  await assert.rejects(service.installPython(), (error) => {
    assert.match(error.message, /managed Python directory is not writable/);
    assert.match(error.message, /C:\\fake\\appData\\managed-runtime\\python/);
    assert.match(error.message, /python-install\.log/);
    return true;
  });
  assert.equal(spawnCalls.some((call) => call.command.endsWith("py-setup.exe")), false);
});

test("reinstalls the bundled Python base when repair is explicitly requested", async () => {
  installMocks();
  existingPaths.add(managedPython());
  existingPaths.add(payload("python", "py-setup.exe"));
  configStore = JSON.stringify({ schemaVersion: 3, installations: { python: { version: "3.12.10", channel: "bundled" } } });
  const { service } = makeService();
  await service.installPython({ channel: "bundled", repair: true });
  assert.ok(spawnCalls.some((call) => call.command.endsWith("py-setup.exe")));
});

test("repairs a managed Python registration after installer error 1603 even when an external Python has the same version", async () => {
  installMocks();
  existingPaths.add(payload("python", "py-setup.exe"));
  spawnImpl = (record) => {
    if (record.command.endsWith("py-setup.exe")) {
      if (record.args.includes("/repair")) {
        existingPaths.add(managedPython());
        return fakeChild();
      }
      return fakeChild({ code: 1603 });
    }
    if (record.command === "powershell.exe" && record.args.at(-1).includes("PythonCore\\3.12\\InstallPath")) {
      return fakeChild({ stdout: JSON.stringify([
        { scope: "HKCU", path: managed("python") },
        { scope: "HKLM", path: "E:\\ProgramFiles\\Anaconda" }
      ]) });
    }
    return fakeChild();
  };
  const { service, logs } = makeService();
  await service.installPython();
  const installerCalls = spawnCalls.filter((call) => call.command.endsWith("py-setup.exe"));
  assert.equal(installerCalls.length, 2);
  assert.equal(installerCalls.filter((call) => call.args.includes("/repair")).length, 1);
  assert.equal(installerCalls.filter((call) => call.args.includes("/uninstall")).length, 0);
  assert.ok(logs.some((line) => line.includes("stale registration")));
  assert.equal(existingPaths.has(managedPython()), true);
});

test("repairs a missing managed Python when the installed bundle returns success and an external registration exists", async () => {
  installMocks();
  existingPaths.add(payload("python", "py-setup.exe"));
  spawnImpl = (record) => {
    if (record.command.endsWith("py-setup.exe")) {
      if (record.args.includes("/repair")) existingPaths.add(managedPython());
      return fakeChild();
    }
    if (record.command === "powershell.exe" && record.args.at(-1).includes("PythonCore\\3.12\\InstallPath")) {
      return fakeChild({ stdout: JSON.stringify([
        { scope: "HKCU", path: managed("python") },
        { scope: "HKLM", path: "E:\\ProgramFiles\\Anaconda" }
      ]) });
    }
    return fakeChild();
  };
  const { service } = makeService();
  await service.installPython();
  const installerCalls = spawnCalls.filter((call) => call.command.endsWith("py-setup.exe"));
  assert.equal(installerCalls.length, 2);
  assert.ok(installerCalls.at(-1).args.includes("/repair"));
  assert.equal(existingPaths.has(managedPython()), true);
});

test("accepts Python created despite installer error 1603", async () => {
  installMocks();
  existingPaths.add(payload("python", "py-setup.exe"));
  spawnImpl = (record) => {
    if (record.command.endsWith("py-setup.exe")) {
      existingPaths.add(managedPython());
      return fakeChild({ code: 1603 });
    }
    return fakeChild();
  };
  const { service, logs } = makeService();
  await service.installPython();
  assert.equal(spawnCalls.filter((call) => call.command.endsWith("py-setup.exe")).length, 1);
  assert.ok(logs.some((line) => line.includes("returned 1603 after creating managed Python")));
  assert.equal(existingPaths.has(managedPython()), true);
});

test("does not remove a differently registered Python when installer error 1603 leaves the managed install missing", async () => {
  installMocks();
  existingPaths.add(payload("python", "py-setup.exe"));
  spawnImpl = (record) => {
    if (record.command.endsWith("py-setup.exe")) return fakeChild({ code: 1603 });
    if (record.command === "powershell.exe" && record.args.at(-1).includes("PythonCore\\3.12\\InstallPath")) {
      return fakeChild({ stdout: JSON.stringify([{ scope: "HKLM", path: "C:\\Users\\researcher\\Python312" }]) });
    }
    return fakeChild();
  };
  const { service } = makeService();
  await assert.rejects(service.installPython(), (error) => {
    assert.match(error.message, /will not modify that Python installation/);
    assert.match(error.message, /python-install\.log/);
    return true;
  });
  assert.equal(spawnCalls.filter((call) => call.command.endsWith("py-setup.exe") && call.args.includes("/uninstall")).length, 0);
  assert.equal(removalCalls.some((call) => call.file === managed("python")), false);
});

test("removes only an incomplete managed Python directory before retrying error 1603", async () => {
  installMocks();
  existingPaths.add(payload("python", "py-setup.exe"));
  existingPaths.add(managed("python"));
  existingPaths.add(managed("python", "partial-file"));
  let installerAttempts = 0;
  spawnImpl = (record) => {
    if (record.command.endsWith("py-setup.exe")) {
      installerAttempts += 1;
      if (installerAttempts === 2) existingPaths.add(managedPython());
      return fakeChild({ code: installerAttempts === 1 ? 1603 : 0 });
    }
    if (record.command === "powershell.exe" && record.args.at(-1).includes("PythonCore\\3.12\\InstallPath")) return fakeChild({ stdout: "[]" });
    return fakeChild();
  };
  const { service, logs } = makeService();
  await service.installPython();
  assert.equal(installerAttempts, 2);
  assert.ok(removalCalls.some((call) => call.file === managed("python")));
  assert.ok(logs.some((line) => line.includes("incomplete managed Python directory")));
  assert.equal(existingPaths.has(managedPython()), true);
});

test("reports the installer log after repeated error 1603", async () => {
  installMocks();
  existingPaths.add(payload("python", "py-setup.exe"));
  spawnImpl = (record) => {
    if (record.command.endsWith("py-setup.exe")) return fakeChild({ code: 1603 });
    if (record.command === "powershell.exe" && record.args.at(-1).includes("PythonCore\\3.12\\InstallPath")) return fakeChild({ stdout: "[]" });
    return fakeChild();
  };
  const { service } = makeService();
  await assert.rejects(service.installPython(), /exited with 1603.*python-install\.log/);
});

test("installs Jupyter in an isolated environment from the offline wheelhouse", async () => {
  installMocks();
  existingPaths.add(managedPython());
  existingPaths.add(payload("wheels", "win32-x64"));
  spawnImpl = (record) => {
    if (record.command === managedPython() && record.args[1] === "venv") existingPaths.add(jupyterPython());
    if (record.command === jupyterPython() && record.args.includes("jupyterlab==4.6.2")) existingPaths.add(jupyterBinary());
    return fakeChild();
  };
  const { service } = makeService();
  await service.installJupyter();
  const venv = spawnCalls.find((call) => call.command === managedPython() && call.args[1] === "venv");
  assert.deepEqual(venv.args, ["-m", "venv", managed("jupyter-env")]);
  const pip = spawnCalls.find((call) => call.command === jupyterPython() && call.args[1] === "pip");
  assert.ok(pip.args.includes("--no-index"));
  assert.ok(pip.args.includes("jupyterlab==4.6.2"));
  assert.match(configStore, /"jupyter"/);
  assert.match(configStore, /"pythonSource": "managed"/);
});

test("rejects bundled Jupyter before creating an environment with incompatible local Python", async () => {
  installMocks();
  spawnImpl = (record) => {
    if (record.command === "py" && record.args.at(-1).includes("sys.executable")) {
      return fakeChild({ stdout: "C:\\Users\\researcher\\Python313\\python.exe\n3.13.2\n" });
    }
    if (record.command === "py" && record.args.at(-1).includes("importlib.util")) return fakeChild({ stdout: "\n" });
    return fakeChild({ code: 1 });
  };
  const { service } = makeService({ detectSystem: true });
  await assert.rejects(service.installJupyter(), /requires Python 3\.12/);
  assert.equal(spawnCalls.some((call) => call.args.includes("venv")), false);
  assert.equal(spawnCalls.some((call) => call.args.includes("pip")), false);
});

test("removes an incomplete Jupyter environment before recreating it", async () => {
  installMocks();
  existingPaths.add(managedPython());
  existingPaths.add(managed("jupyter-env"));
  existingPaths.add(jupyterBinary());
  existingPaths.add(payload("wheels", "win32-x64"));
  spawnImpl = (record) => {
    if (record.command === managedPython() && record.args[1] === "venv") existingPaths.add(jupyterPython());
    if (record.command === jupyterPython() && record.args.includes("jupyterlab==4.6.2")) existingPaths.add(jupyterBinary());
    return fakeChild();
  };
  const { service, logs } = makeService();
  await service.installJupyter();
  assert.ok(removalCalls.some((call) => call.file === managed("jupyter-env")));
  assert.ok(logs.some((line) => line.includes("incomplete or incompatible managed Jupyter environment")));
  assert.equal(existingPaths.has(jupyterBinary()), true);
});

test("installs stata-cli in its own environment without creating a Jupyter environment", async () => {
  installMocks();
  existingPaths.add(managedPython());
  existingPaths.add(payload("wheels", "win32-x64"));
  existingPaths.add("C:\\Stata18\\Stata18.exe");
  configStore = JSON.stringify({ schemaVersion: 4, stataExecutablePath: "C:\\Stata18\\Stata18.exe", installations: {} });
  spawnImpl = (record) => {
    if (record.command === managedPython() && record.args[1] === "venv") existingPaths.add(stataPython());
    if (record.command === stataPython() && record.args.includes("stata-cli==0.5.2.post6")) existingPaths.add(stataBinary());
    return fakeChild();
  };
  const { service } = makeService();
  await service.installStataCli();
  assert.ok(spawnCalls.some((call) => call.command === managedPython() && call.args.includes(managed("stata-cli-env"))));
  assert.equal(spawnCalls.some((call) => call.args.includes(managed("jupyter-env"))), false);
  assert.equal(spawnCalls.some((call) => call.args.some((arg) => arg.includes("runtime_provisioner_stata.pth"))), false);
  assert.equal(spawnCalls.some((call) => call.args.some((arg) => arg.includes("import sfi"))), false);
  const validation = spawnCalls.find((call) => call.command === stataBinary() && call.args.includes("run"));
  assert.ok(validation.args.includes("--no-daemon"));
  assert.ok(validation.args.includes("C:\\Stata18\\Stata18.exe"));
  assert.equal(validation.options.env.PYTHONPATH, undefined);
  assert.match(configStore, /"stata"/);
});

test("requires a selected Stata executable and never reuses legacy directory or license settings", async () => {
  installMocks();
  configStore = JSON.stringify({ schemaVersion: 3, stataInstallPath: "C:\\Stata18", stataLicensePath: "C:\\Stata18\\stata.lic", installations: {} });
  const { service } = makeService();
  const status = await service.status();
  assert.equal(status.stataExecutablePath, "");
  assert.equal(status.stataReady, false);
  await assert.rejects(service.installStataCli(), /Select the installed Stata executable/);
});

test("stores only an absolute Stata executable path", async () => {
  installMocks();
  existingPaths.add("C:\\Stata18\\Stata18.exe");
  configStore = JSON.stringify({ schemaVersion: 3, stataInstallPath: "C:\\Stata18", stataLicensePath: "C:\\Stata18\\stata.lic", installations: {} });
  const { service } = makeService();
  const status = await service.setStataExecutable("C:\\Stata18\\Stata18.exe");
  assert.equal(status.stataExecutablePath, "C:\\Stata18\\Stata18.exe");
  const config = JSON.parse(configStore);
  assert.equal(config.stataExecutablePath, "C:\\Stata18\\Stata18.exe");
  assert.equal("stataInstallPath" in config, false);
  assert.equal("stataLicensePath" in config, false);
  await assert.rejects(service.setStataExecutable("C:\\Stata18"), /Stata \.exe file/);
});

test("normalizes a selected macOS Stata app bundle to its console executable", async () => {
  installMocks();
  existingPaths.add("/Applications/Stata/StataMP.app/Contents/MacOS/stata-mp");
  const { service } = makeService({ platform: "darwin", arch: "arm64" });
  const status = await service.setStataExecutable("/Applications/Stata/StataMP.app");
  assert.equal(status.stataExecutablePath, "/Applications/Stata/StataMP.app/Contents/MacOS/stata-mp");
  assert.equal(JSON.parse(configStore).stataExecutablePath, "/Applications/Stata/StataMP.app/Contents/MacOS/stata-mp");
});

test("macOS Stata CLI reuses the shared managed Python and removes the obsolete dedicated runtime", async () => {
  installMocks();
  existingPaths.add(macPayload("python", "py-setup.pkg"));
  try {
    existingPaths.add(macPayload("wheels", "darwin-arm64"));
    existingPaths.add("/Applications/Stata/StataMP.app/Contents/MacOS/stata-mp");
    existingPaths.add("/fake/appData/managed-runtime/stata-python");
    existingPaths.add("/fake/appData/managed-runtime/stata-python/bin/python3");
    configStore = JSON.stringify({ schemaVersion: 4, stataExecutablePath: "/Applications/Stata/StataMP.app/Contents/MacOS/stata-mp", installations: {} });
    spawnImpl = (record) => {
      if (record.command === "pkgutil" && record.args.includes(macPayload("python", "py-setup.pkg"))) {
        existingPaths.add(`${record.args.at(-1)}/Python_Framework.pkg/Payload`);
      }
      if (record.command === "/fake/appData/managed-runtime/python/Python.framework/Versions/Current/bin/python3" && record.args[1] === "venv") {
        existingPaths.add("/fake/appData/managed-runtime/stata-cli-env/bin/python");
      }
      if (record.command === "/fake/appData/managed-runtime/stata-cli-env/bin/python" && record.args.includes("stata-cli==0.5.2.post6")) {
        existingPaths.add("/fake/appData/managed-runtime/stata-cli-env/bin/stata-cli");
      }
      return fakeChild();
    };
    const { service } = makeService({ platform: "darwin", arch: "arm64" });
    await service.installStataCli();
    assert.ok(spawnCalls.some((call) => call.command === "/fake/appData/managed-runtime/python/Python.framework/Versions/Current/bin/python3" && call.args.includes("/fake/appData/managed-runtime/stata-cli-env")));
    assert.equal(spawnCalls.some((call) => call.command === "/fake/appData/managed-runtime/stata-python/bin/python3"), false);
    assert.ok(removalCalls.some((call) => call.file === "/fake/appData/managed-runtime/stata-python"));
  } finally { /* Fixture state is unchanged. */ }
});

test("runs the bundled R installer silently with a managed destination", async () => {
  installMocks();
  existingPaths.add(payload("r", "r-setup.exe"));
  spawnImpl = (record) => {
    if (record.command.endsWith("r-setup.exe")) existingPaths.add(managed("R", "bin", "R.exe"));
    return fakeChild();
  };
  const { service } = makeService();
  await service.installR();
  const installer = spawnCalls.find((call) => call.command.endsWith("r-setup.exe"));
  assert.ok(installer.args.includes("/VERYSILENT"));
  assert.ok(installer.args.some((arg) => arg === `"/DIR=${managed("R")}"`));
  assert.equal(installer.options.windowsVerbatimArguments, true);
});

test("extracts macOS Python and R package payloads into isolated managed directories", async () => {
  installMocks();
  const pythonInstaller = macPayload("python", "py-setup.pkg");
  const rInstaller = macPayload("r", "r-setup-arm64.pkg");
  existingPaths.add(pythonInstaller);
  existingPaths.add(rInstaller);
  configStore = JSON.stringify({ schemaVersion: 3, installations: {} });
  spawnImpl = (record) => {
    if (record.command === "pkgutil" && record.args.includes(pythonInstaller)) existingPaths.add(record.args.at(-1) + "/Python_Framework.pkg/Payload");
    if (record.command === "pkgutil" && record.args.includes(rInstaller)) existingPaths.add(record.args.at(-1) + "/R-fw.pkg/Payload/R.framework");
    return fakeChild();
  };
  const { service } = makeService({ platform: "darwin", arch: "arm64" });
  await service.installPython();
  await service.installR();
  const installers = spawnCalls.filter((call) => call.command === "pkgutil" && call.args[0] === "--expand-full");
  assert.deepEqual(installers.map((call) => call.args[1]), [pythonInstaller, rInstaller]);
  assert.equal(spawnCalls.some((call) => call.command === "osascript"), false);
  assert.ok(existingPaths.has("/fake/appData/managed-runtime/python/Python.framework/Versions/Current/bin/python3"));
  assert.ok(existingPaths.has("/fake/appData/managed-runtime/R/R.framework/Resources/bin/R"));
});

test("status distinguishes managed, local, system and legacy sources", async () => {
  installMocks();
  existingPaths.add(managedPython());
  existingPaths.add(jupyterBinary());
  existingPaths.add(stataBinary());
  existingPaths.add(managed("R", "bin", "R.exe"));
  configStore = JSON.stringify({
    schemaVersion: 4,
    stataExecutablePath: "C:\\Stata18\\Stata18.exe",
    installations: {
      python: { version: "3.12.10", channel: "bundled" },
      jupyter: { version: "4.6.2", channel: "bundled", pythonSource: "managed" },
      stata: { version: "0.5.2", pythonSource: "managed" },
      r: { version: "4.5.3", channel: "bundled" }
    }
  });
  const { service } = makeService();
  const status = await service.status();
  assert.equal(status.platform, "win32");
  assert.equal(status.runtimes.python.source, "managed");
  assert.deepEqual(status.runtimes.python.dependents, ["jupyter", "stata"]);
  assert.equal(status.runtimes.jupyter.removable, true);
  assert.equal(status.runtimes.stata.removable, true);
  assert.equal(status.runtimes.stata.version, "适配版 stata-cli");
  assert.equal(status.runtimes.r.removable, true);
  assert.equal(status.legacy.present, false);
  assert.deepEqual(status.availableVersions.python, { name: "Python", version: "3.12.10" });
  assert.deepEqual(status.availableVersions.jupyter[0], { name: "jupyterlab", version: "4.6.2" });
});

test("detects external Python, Jupyter and R but does not make them removable", async () => {
  installMocks();
  spawnImpl = (record) => {
    if (record.command === "py" && record.args.at(-1).includes("sys.executable")) return fakeChild({ stdout: "C:\\Users\\researcher\\Python\\python.exe\n3.13.2\n" });
    if (record.command === "py" && record.args.at(-1).includes("importlib.util")) return fakeChild({ stdout: "jupyterlab==4.6.2\n" });
    if (record.command === "R.exe") return fakeChild({ stdout: "R version 4.6.0 (2026-01-01)\n" });
    return fakeChild({ code: 1 });
  };
  const { service } = makeService({ detectSystem: true });
  const status = await service.status();
  assert.equal(status.runtimes.python.source, "local");
  assert.equal(status.runtimes.jupyter.source, "local");
  assert.equal(status.runtimes.jupyter.version, "4.6.2");
  assert.equal(status.runtimes.r.source, "local");
  assert.equal(status.runtimes.python.removable, false);
  await assert.rejects(service.removeManagedRuntimes({ targets: ["python"] }), /not an application-managed/);
});

test("installs bundled Python and R separately when local Windows versions are detected", async () => {
  installMocks();
  existingPaths.add(payload("python", "py-setup.exe"));
  existingPaths.add(payload("r", "r-setup.exe"));
  spawnImpl = (record) => {
    if (record.command === "py" && record.args.at(-1).includes("sys.executable")) return fakeChild({ stdout: "C:\\Users\\researcher\\Python\\python.exe\n3.13.2\n" });
    if (record.command === "py" && record.args.at(-1).includes("importlib.util")) return fakeChild({ stdout: "\n" });
    if (record.command === "R.exe") return fakeChild({ stdout: "R version 4.6.0 (2026-01-01)\n" });
    if (record.command.endsWith("py-setup.exe")) existingPaths.add(managedPython());
    if (record.command.endsWith("r-setup.exe")) existingPaths.add(managed("R", "bin", "R.exe"));
    return fakeChild();
  };
  const { service, logs } = makeService({ detectSystem: true });
  await service.installPython();
  await service.installR();
  assert.ok(spawnCalls.some((call) => call.command.endsWith("py-setup.exe")));
  assert.ok(spawnCalls.some((call) => call.command.endsWith("r-setup.exe")));
  assert.ok(logs.some((line) => line.includes("Installing the bundled Python separately")));
  assert.ok(logs.some((line) => line.includes("Installing the bundled R separately")));
});

test("syncs managed command paths in priority order without replacing unrelated user PATH entries", async () => {
  installMocks();
  existingPaths.add(managedPython());
  existingPaths.add(managed("python"));
  existingPaths.add(jupyterBinary());
  existingPaths.add(managed("jupyter-env", "Scripts"));
  existingPaths.add(stataBinary());
  existingPaths.add(managed("stata-cli-env", "Scripts"));
  existingPaths.add(managed("R", "bin", "R.exe"));
  existingPaths.add(managed("R", "bin"));
  configStore = JSON.stringify({
    schemaVersion: 4,
    stataExecutablePath: "E:\\Stata18\\Stata18.exe",
    installations: {
      python: { version: "3.12.10", channel: "bundled" },
      jupyter: { version: "4.6.2", pythonSource: "managed" },
      stata: { version: "0.5.2", pythonSource: "managed" },
      r: { version: "4.5.3", channel: "bundled" }
    }
  });
  environmentStore.state.path = "C:\\Existing;C:\\Tools";
  const { service } = makeService();
  const status = await service.syncCommandPaths();
  assert.equal(status.commandIntegration.isSynced, true);
  assert.equal(environmentStore.writes.at(-1).path, [
    managed("python"),
    managed("jupyter-env", "Scripts"),
    managed("stata-cli-env", "Scripts"),
    managed("R", "bin"),
    "C:\\Existing",
    "C:\\Tools"
  ].join(";"));
  assert.equal(environmentStore.writes.at(-1).stataPath, "E:\\Stata18\\Stata18.exe");
  assert.doesNotMatch(await service.agentPrompt().then((prompt) => prompt.text), /STATA\.LIC/);
});

test("removing a managed runtime cleans only its recorded PATH entry", async () => {
  installMocks();
  existingPaths.add(jupyterBinary());
  existingPaths.add(managed("jupyter-env", "Scripts"));
  configStore = JSON.stringify({
    schemaVersion: 3,
    installations: { jupyter: { version: "4.6.2", pythonSource: "local" } },
    commandIntegration: { pathEntries: [managed("jupyter-env", "Scripts")], stataPath: "" }
  });
  environmentStore.state.path = `${managed("jupyter-env", "Scripts")};C:\\Existing`;
  const { service } = makeService();
  await service.removeManagedRuntimes({ targets: ["jupyter"] });
  assert.equal(environmentStore.writes.at(-1).path, "C:\\Existing");
});

test("removing Stata CLI preserves an externally changed STATA_PATH", async () => {
  installMocks();
  existingPaths.add(stataBinary());
  existingPaths.add(managed("stata-cli-env", "Scripts"));
  configStore = JSON.stringify({
    schemaVersion: 4,
    stataExecutablePath: "E:\\Stata18\\Stata18.exe",
    installations: { stata: { version: "0.5.2", pythonSource: "local" } },
    commandIntegration: { pathEntries: [managed("stata-cli-env", "Scripts")], stataPath: "E:\\Stata18\\Stata18.exe" }
  });
  environmentStore.state = { path: `${managed("stata-cli-env", "Scripts")};C:\\Existing`, stataPath: "E:\\ExternalStata" };
  const { service } = makeService();
  await service.removeManagedRuntimes({ targets: ["stata"] });
  assert.equal(environmentStore.writes.at(-1).stataPath, "E:\\ExternalStata");
  assert.equal(environmentStore.writes.at(-1).path, "C:\\Existing");
  const stopCommand = spawnCalls.find((call) => call.command === "powershell.exe" && call.args.includes("-Command") && call.args.at(-1).includes("Stop-Process"));
  assert.ok(stopCommand);
  assert.match(stopCommand.args.at(-1), /stata-cli-env/);
});

test("removes a partial managed runtime when its executable was already deleted", async () => {
  installMocks();
  existingPaths.add(managed("stata-cli-env"));
  existingPaths.add(managed("stata-cli-env", "Scripts"));
  configStore = JSON.stringify({
    schemaVersion: 3,
    installations: { stata: { version: "0.5.2", pythonSource: "local" } }
  });
  const { service } = makeService();
  await service.removeManagedRuntimes({ targets: ["stata"] });
  assert.ok(removalCalls.some((call) => call.file === managed("stata-cli-env")));
  assert.equal(JSON.parse(configStore).installations.stata, undefined);
});

test("removes only the selected managed Jupyter environment and preserves diagnostic data and the Stata executable selection", async () => {
  installMocks();
  existingPaths.add(jupyterBinary());
  existingPaths.add(managed("downloads", "python", "cached.exe"));
  existingPaths.add(managed("python-install.log"));
  configStore = JSON.stringify({
    schemaVersion: 4,
    stataExecutablePath: "C:\\Stata18\\Stata18.exe",
    installations: { jupyter: { version: "4.6.2", pythonSource: "local" } }
  });
  const { service } = makeService();
  await service.removeManagedRuntimes({ targets: ["jupyter"] });
  assert.deepEqual(removalCalls.map((call) => call.file), [managed("jupyter-env")]);
  assert.equal(existingPaths.has(managed("downloads", "python", "cached.exe")), true);
  assert.equal(existingPaths.has(managed("python-install.log")), true);
  const config = JSON.parse(configStore);
  assert.equal(config.stataExecutablePath, "C:\\Stata18\\Stata18.exe");
  assert.equal(config.installations.jupyter, undefined);
});

test("requires Python dependents to be included and then cascades removal safely", async () => {
  installMocks();
  existingPaths.add(managedPython());
  existingPaths.add(jupyterBinary());
  existingPaths.add(stataBinary());
  configStore = JSON.stringify({
    schemaVersion: 3,
    installations: {
      python: { version: "3.12.10" },
      jupyter: { version: "4.6.2", pythonSource: "managed" },
      stata: { version: "0.5.2", pythonSource: "managed" }
    }
  });
  const { service } = makeService();
  await assert.rejects(service.removeManagedRuntimes({ targets: ["python"] }), /also requires removing: jupyter, stata/);
  await service.removeManagedRuntimes({ targets: ["python", "jupyter", "stata"] });
  assert.deepEqual(removalCalls.map((call) => call.file), [managed("python"), managed("jupyter-env"), managed("stata-cli-env")]);
  const installations = JSON.parse(configStore).installations;
  assert.deepEqual(installations, {});
});

test("migrates a legacy shared environment without deleting the Python base or Stata executable selection", async () => {
  installMocks();
  existingPaths.add(managed("python-env", "Scripts", "jupyter.exe"));
  existingPaths.add(managed("python-env", "Scripts", "stata-cli.exe"));
  existingPaths.add(managedPython());
  configStore = JSON.stringify({
    schemaVersion: 4,
    stataExecutablePath: "C:\\Stata18\\Stata18.exe",
    installations: { python: { version: "3.12.10", jupyterVersion: "4.6.2" } }
  });
  const { service } = makeService();
  const before = await service.status();
  assert.equal(before.legacy.present, true);
  await service.migrateLegacyEnvironment();
  assert.deepEqual(removalCalls.map((call) => call.file), [managed("python-env")]);
  const config = JSON.parse(configStore);
  assert.equal(config.installations.python.version, "3.12.10");
  assert.equal(config.installations.python.jupyterVersion, undefined);
  assert.equal(config.stataExecutablePath, "C:\\Stata18\\Stata18.exe");
});

test("reports macOS frameworks extracted into the application directory as managed and removable", async () => {
  installMocks();
  existingPaths.add("/fake/appData/managed-runtime/python/Python.framework/Versions/Current/bin/python3");
  existingPaths.add("/fake/appData/managed-runtime/python/Python.framework/Versions/Current/bin");
  existingPaths.add("/fake/appData/managed-runtime/R/R.framework/Resources/bin/R");
  existingPaths.add("/fake/appData/managed-runtime/R/R.framework/Resources/bin");
  configStore = JSON.stringify({
    schemaVersion: 3,
    installations: { python: { version: "3.11.15" }, r: { version: "4.5.3" } }
  });
  const { service } = makeService({ platform: "darwin", arch: "arm64" });
  const status = await service.status();
  assert.equal(status.platform, "darwin");
  assert.equal(status.runtimes.python.source, "managed");
  assert.equal(status.runtimes.python.scope, "managed");
  assert.equal(status.runtimes.r.source, "managed");
  assert.equal(status.runtimes.r.scope, "managed");
  assert.equal(status.runtimes.python.removable, true);
  assert.equal(status.commandIntegration.supported, true);
  assert.equal(status.commandIntegration.paths.find((entry) => entry.runtime === "python")?.path, "/fake/appData/managed-runtime/python/Python.framework/Versions/Current/bin");
  assert.equal(environmentStore.writes.length, 0);
});

test("refuses to remove an external macOS framework", async () => {
  installMocks();
  existingPaths.add("/Library/Frameworks/R.framework");
  existingPaths.add("/Library/Frameworks/R.framework/Resources/bin/R");
  const { service } = makeService({ platform: "darwin", arch: "arm64" });
  await assert.rejects(service.removeManagedRuntimes({ targets: ["r"] }), /not an application-managed/);
});

test("removes only the isolated macOS R framework", async () => {
  installMocks();
  existingPaths.add("/fake/appData/managed-runtime/R/R.framework");
  existingPaths.add("/fake/appData/managed-runtime/R/R.framework/Resources/bin/R");
  configStore = JSON.stringify({ schemaVersion: 3, installations: { r: { version: "4.5.3", scope: "managed" } } });
  const { service } = makeService({ platform: "darwin", arch: "arm64" });
  await service.removeManagedRuntimes({ targets: ["r"] });
  assert.ok(removalCalls.some((call) => call.file === "/fake/appData/managed-runtime/R"));
  assert.equal(spawnCalls.some((call) => call.command === "osascript"), false);
});
