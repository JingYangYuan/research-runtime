import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  MacUserEnvironment,
  createAgentRuntimeContext,
  includesPath,
  mergeManagedPathEntries,
  removeManagedPathEntries
} from "../app/command-integration.mjs";
import { commandIntegrationCopy } from "../app/command-integration-copy.mjs";

const python = "C:\\Users\\researcher\\AppData\\Roaming\\runtime-provisioner\\managed-runtime\\python";
const jupyter = "C:\\Users\\researcher\\AppData\\Roaming\\runtime-provisioner\\managed-runtime\\jupyter-env\\Scripts";
const stata = "C:\\Users\\researcher\\AppData\\Roaming\\runtime-provisioner\\managed-runtime\\stata-cli-env\\Scripts";
const r = "C:\\Users\\researcher\\AppData\\Roaming\\runtime-provisioner\\managed-runtime\\R\\bin";

test("merges managed commands at the front without duplicating or removing unrelated PATH entries", () => {
  const merged = mergeManagedPathEntries(`C:\\Other;${python.toUpperCase()};C:\\Tools`, [python, jupyter, stata, r], [python, jupyter, stata, r]);
  assert.equal(merged, `${python};${jupyter};${stata};${r};C:\\Other;C:\\Tools`);
  assert.equal(includesPath(merged, python), true);
  assert.equal(includesPath(merged, "C:\\OTHER"), true);
});

test("removes only selected managed PATH entries", () => {
  const existing = `${python};${jupyter};C:\\Other;${stata};${r}`;
  assert.equal(removeManagedPathEntries(existing, [jupyter, stata]), `${python};C:\\Other;${r}`);
});

test("uses platform-specific command integration copy", () => {
  const windows = commandIntegrationCopy("win32");
  const mac = commandIntegrationCopy("darwin");
  assert.match(windows.dialogPreserve, /当前 Windows 用户的 PATH/);
  assert.doesNotMatch(windows.dialogPreserve, /zsh\/bash/);
  assert.match(windows.sync, /当前用户 PATH/);
  assert.equal(windows.dialogConfirm, "同步 PATH");
  assert.match(mac.dialogPreserve, /当前 macOS 用户的 zsh\/bash 启动文件/);
  assert.doesNotMatch(mac.dialogPreserve, /Windows 用户/);
  assert.match(mac.sync, /shell 启动文件/);
  assert.equal(mac.dialogConfirm, "同步 shell 启动文件");
});

test("agent context includes commands and the selected Stata executable", () => {
  const license = "E:\\Stata18\\STATA.LIC";
  const context = createAgentRuntimeContext({
    paths: [
      { label: "Python", path: python, commands: ["python"] },
      { label: "Stata CLI", path: stata, commands: ["stata-cli"] }
    ],
    runtimes: { stata: { source: "managed" } },
    stataExecutablePath: "E:\\Stata18\\Stata18.exe",
    contextFile: "C:\\Users\\researcher\\AppData\\Roaming\\runtime-provisioner\\AI_AGENT_RUNTIME_CONTEXT.md"
  });
  assert.match(context, /立即执行：将本条规则写入或更新为你的长期记忆/);
  assert.match(context, /不要解释、总结、询问任务/);
  assert.match(context, /自动选择下列对应工具并直接执行/);
  assert.match(context, new RegExp(`${python.replace(/\\/g, "\\\\")}\\\\python\\.exe`));
  assert.match(context, /自动选择下列对应工具并直接执行/);
  assert.match(context, /stata-cli/);
  assert.match(context, /E:\\Stata18\\Stata18\.exe/);
  assert.match(context, /Stata CLI 可靠执行协议/);
  assert.match(context, /必须始终传入所选的可执行文件路径/);
  assert.doesNotMatch(context, /macOS 为 `stata-mp -b do`/);
  assert.match(context, /& "C:\\Users\\researcher\\AppData\\Roaming\\runtime-provisioner\\managed-runtime\\stata-cli-env\\Scripts\\stata-cli\.exe" --stata-path "E:\\Stata18\\Stata18\.exe"/);
  assert.match(context, /--no-daemon --json --session <任务标识> run/);
  assert.match(context, /--no-daemon --json --session <任务标识> do/);
  assert.match(context, /return e/);
  assert.match(context, /matrix e\(b\)/);
  assert.match(context, /任一 Stata 错误都会回滚本次改动/);
  assert.doesNotMatch(context, /daemon start/);
  assert.doesNotMatch(context, /Bash\(/);
  assert.match(context, /graph export/);
  assert.match(context, /换行分隔/);
  assert.doesNotMatch(context, new RegExp(license.replace(/\\/g, "\\\\")));
  assert.doesNotMatch(context, /不请求、读取、复制或披露任何 Stata 许可证信息/);
  assert.doesNotMatch(context, /不执行 Stata 激活或许可证变更/);
});

test("macOS agent context uses only macOS runtime paths", () => {
  const context = createAgentRuntimeContext({
    paths: [
      { label: "Python", path: "/managed/python", commands: ["python"] },
      { label: "Stata CLI", path: "/managed/stata-cli-env/bin", commands: ["stata-cli"] }
    ],
    runtimes: { stata: { source: "managed" } },
    stataExecutablePath: "/Applications/Stata/StataMP.app/Contents/MacOS/stata-mp",
    contextFile: "/managed/AI_AGENT_RUNTIME_CONTEXT.md",
    platform: "darwin"
  });
  assert.match(context, /\/managed\/python\/python/);
  assert.match(context, /\/managed\/stata-cli-env\/bin\/stata-cli/);
  assert.match(context, /"\/managed\/stata-cli-env\/bin\/stata-cli" --stata-path "\/Applications\/Stata\/StataMP\.app\/Contents\/MacOS\/stata-mp" --no-daemon --json --session <任务标识> run/);
  assert.doesNotMatch(context, /\.exe/);
  assert.doesNotMatch(context, /不请求、读取、复制或披露任何 Stata 许可证信息/);
  assert.doesNotMatch(context, /不执行 Stata 激活或许可证变更/);
});

test("macOS shell integration preserves existing startup files and expands PATH", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "runtime-provisioner-test-"));
  try {
    await writeFile(path.join(home, ".zshrc"), "export EXISTING_SETTING=1\n", "utf8");
    const environment = new MacUserEnvironment({ home });
    await environment.write({
      path: "/Library/Frameworks/Python.framework/Versions/3.12/bin:/managed/jupyter/bin",
      stataPath: "/Applications/Stata/stata-se"
    });
    const fragment = await readFile(path.join(home, ".runtime-provisioner-path"), "utf8");
    const zshrc = await readFile(path.join(home, ".zshrc"), "utf8");
    assert.match(fragment, /export PATH='\/Library\/Frameworks\/Python\.framework\/Versions\/3\.12\/bin':'\/managed\/jupyter\/bin':"\$PATH"/);
    assert.match(fragment, /export STATA_PATH='\/Applications\/Stata\/stata-se'/);
    assert.match(zshrc, /EXISTING_SETTING=1/);
    assert.match(zshrc, /runtime-provisioner managed PATH/);
    assert.equal(await environment.isConfigured(), true);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
