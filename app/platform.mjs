import path from "node:path";

export function platformKey(platform, arch) {
  if (platform === "win32" && arch === "x64") return "win32-x64";
  if (platform === "darwin" && arch === "x64") return "darwin-x64";
  if (platform === "darwin" && arch === "arm64") return "darwin-arm64";
  throw new Error(`Unsupported release target: ${platform}-${arch}`);
}

export function managedPaths(dataRoot, platform) {
  const targetPath = platform === "win32" ? path.win32 : path.posix;
  const base = targetPath.join(dataRoot, "managed-runtime");
  const pythonHome = targetPath.join(base, "python");
  const pythonFramework = targetPath.join(pythonHome, "Python.framework");
  const jupyterEnv = targetPath.join(base, "jupyter-env");
  const stataEnv = targetPath.join(base, "stata-cli-env");
  const legacyStataPythonHome = targetPath.join(base, "stata-python");
  const legacyPythonEnv = targetPath.join(base, "python-env");
  const rHome = targetPath.join(base, "R");
  const rFramework = targetPath.join(rHome, "R.framework");
  return {
    base,
    downloadCache: targetPath.join(base, "downloads"),
    pythonHome,
    pythonFramework,
    jupyterEnv,
    stataEnv,
    legacyStataPythonHome,
    legacyPythonEnv,
    rHome,
    rFramework,
    configFile: targetPath.join(dataRoot, "runtime-provisioner.json"),
    agentContextFile: targetPath.join(dataRoot, "AI_AGENT_RUNTIME_CONTEXT.md"),
    pythonInstallerLog: targetPath.join(base, "python-install.log"),
    rInstallerLog: targetPath.join(base, "r-install.log"),
    pythonBinary: platform === "win32"
      ? targetPath.join(pythonHome, "python.exe")
      : targetPath.join(pythonFramework, "Versions", "Current", "bin", "python3"),
    stataCliBinary: platform === "win32"
      ? targetPath.join(stataEnv, "Scripts", "stata-cli.exe")
      : targetPath.join(stataEnv, "bin", "stata-cli"),
    jupyterBinary: platform === "win32"
      ? targetPath.join(jupyterEnv, "Scripts", "jupyter.exe")
      : targetPath.join(jupyterEnv, "bin", "jupyter"),
    legacyJupyterBinary: platform === "win32"
      ? targetPath.join(legacyPythonEnv, "Scripts", "jupyter.exe")
      : targetPath.join(legacyPythonEnv, "bin", "jupyter"),
    legacyStataCliBinary: platform === "win32"
      ? targetPath.join(legacyPythonEnv, "Scripts", "stata-cli.exe")
      : targetPath.join(legacyPythonEnv, "bin", "stata-cli"),
    rBinary: platform === "win32"
      ? targetPath.join(rHome, "bin", "R.exe")
      : targetPath.join(rFramework, "Resources", "bin", "R")
  };
}

export function pythonInstallerKey(platform) {
  if (platform === "win32") return "windowsInstaller";
  if (platform === "darwin") return "macInstaller";
  throw new Error(`Unsupported platform: ${platform}`);
}

export function rInstallerKey(platform, arch) {
  if (platform === "win32") return "windowsInstaller";
  if (platform === "darwin" && arch === "arm64") return "macArm64Installer";
  if (platform === "darwin" && arch === "x64") return "macX64Installer";
  throw new Error(`Unsupported platform: ${platform}`);
}

export function quotePosix(value) {
  return `'${String(value).replaceAll("'", "'\\\"'\\\"'")}'`;
}

export function isAbsolutePath(value, platform) {
  if (!value) return false;
  return platform === "win32" ? path.win32.isAbsolute(value) : path.posix.isAbsolute(value);
}
