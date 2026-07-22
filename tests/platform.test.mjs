import assert from "node:assert/strict";
import test from "node:test";
import { isAbsolutePath, managedPaths, platformKey, quotePosix, rInstallerKey } from "../app/platform.mjs";

test("maps supported release targets", () => {
  assert.equal(platformKey("win32", "x64"), "win32-x64");
  assert.equal(platformKey("darwin", "x64"), "darwin-x64");
  assert.equal(platformKey("darwin", "arm64"), "darwin-arm64");
  assert.throws(() => platformKey("linux", "x64"));
});

test("uses architecture-specific macOS R installers", () => {
  assert.equal(rInstallerKey("darwin", "arm64"), "macArm64Installer");
  assert.equal(rInstallerKey("darwin", "x64"), "macX64Installer");
});

test("uses per-platform managed executable paths", () => {
  const windows = managedPaths("C:\\data", "win32");
  const mac = managedPaths("/data", "darwin");
  assert.match(windows.pythonBinary, /python\\python\.exe$/);
  assert.match(windows.jupyterBinary, /jupyter-env\\Scripts\\jupyter\.exe$/);
  assert.match(windows.stataCliBinary, /stata-cli-env\\Scripts\\stata-cli\.exe$/);
  assert.equal(mac.pythonBinary, "/data/managed-runtime/python/Python.framework/Versions/Current/bin/python3");
  assert.match(mac.jupyterBinary, /jupyter-env\/bin\/jupyter$/);
  assert.equal(mac.rBinary, "/data/managed-runtime/R/R.framework/Resources/bin/R");
  assert.equal(mac.legacyStataPythonHome, "/data/managed-runtime/stata-python");
});

test("quotes posix shell values without interpolation", () => {
  assert.equal(quotePosix("/safe/path"), "'/safe/path'");
  assert.equal(quotePosix("a'b"), "'a'\\\"'\\\"'b'");
});

test("checks absolute paths for target platforms", () => {
  assert.equal(isAbsolutePath("C:\\Stata", "win32"), true);
  assert.equal(isAbsolutePath("relative", "win32"), false);
  assert.equal(isAbsolutePath("/Applications/Stata", "darwin"), true);
});
