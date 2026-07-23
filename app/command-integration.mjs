import childProcess from "node:child_process";
import { access, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

function runPowerShell(script) {
  return new Promise((resolve, reject) => {
    const child = childProcess.spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], { windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk) => { stdout += String(chunk); });
    child.stderr?.on("data", (chunk) => { stderr += String(chunk); });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(stdout.trim());
      else reject(new Error(`Unable to update the current-user environment (${code}): ${stderr.trim()}`));
    });
  });
}

function payloadScript(payload, body) {
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64");
  return `$payload = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}')) | ConvertFrom-Json\n${body}`;
}

const broadcastEnvironmentChange = `
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class RuntimeProvisionerNative {
  [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Auto)]
  public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint msg, UIntPtr wParam, string lParam, uint flags, uint timeout, out UIntPtr result);
}
'@
$result = [UIntPtr]::Zero
[RuntimeProvisionerNative]::SendMessageTimeout([IntPtr]0xffff, 0x1a, [UIntPtr]::Zero, 'Environment', 0x2, 5000, [ref]$result) | Out-Null
`;

export class WindowsUserEnvironment {
  async read() {
    const output = await runPowerShell(`
$key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment')
$path = if ($null -eq $key) { '' } else { [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames) }
$stataPath = if ($null -eq $key) { '' } else { [string]$key.GetValue('STATA_PATH', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames) }
if ($null -ne $key) { $key.Dispose() }
@{ path = $path; stataPath = $stataPath } | ConvertTo-Json -Compress
`);
    try {
      const value = JSON.parse(output || "{}");
      return { path: String(value.path || ""), stataPath: String(value.stataPath || "") };
    } catch {
      throw new Error("Unable to read the current-user environment variables.");
    }
  }

  async write({ path: nextPath, stataPath }) {
    await runPowerShell(payloadScript({ path: String(nextPath || ""), stataPath: stataPath === undefined ? undefined : String(stataPath || "") }, `
$key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
$pathKind = if ($payload.path -match '%[^%]+%') { [Microsoft.Win32.RegistryValueKind]::ExpandString } else { [Microsoft.Win32.RegistryValueKind]::String }
$key.SetValue('Path', [string]$payload.path, $pathKind)
if ($null -eq $payload.stataPath) {
  $key.DeleteValue('STATA_PATH', $false)
} else {
  $stataKind = if ([string]$payload.stataPath -match '%[^%]+%') { [Microsoft.Win32.RegistryValueKind]::ExpandString } else { [Microsoft.Win32.RegistryValueKind]::String }
  $key.SetValue('STATA_PATH', [string]$payload.stataPath, $stataKind)
}
$key.Dispose()
${broadcastEnvironmentChange}
`));
  }
}

const macMarkerStart = "# >>> runtime-provisioner managed PATH >>>";
const macMarkerEnd = "# <<< runtime-provisioner managed PATH <<<";

function shellQuote(value) {
  return `'${String(value).replaceAll("'", "'\\\"'\\\"'")}'`;
}

function replaceMarkedBlock(content, block) {
  const expression = new RegExp(`${macMarkerStart}[\\s\\S]*?${macMarkerEnd}\\n?`, "g");
  return `${String(content || "").replace(expression, "").replace(/\s*$/, "\n")}${block}`;
}

/** Maintains a user-owned shell fragment without changing the system PATH. */
export class MacUserEnvironment {
  constructor({ home = os.homedir() } = {}) {
    this.home = home;
    this.fragment = path.posix.join(home, ".runtime-provisioner-path");
    this.profiles = [".zprofile", ".zshrc", ".bash_profile", ".bashrc"].map((file) => path.posix.join(home, file));
  }

  async read() {
    try { return { path: await readFile(this.fragment, "utf8"), stataPath: "" }; }
    catch { return { path: "", stataPath: "" }; }
  }

  async write({ path: nextPath, stataPath }) {
    const entries = String(nextPath || "").split(":").filter(Boolean);
    const exports = entries.length ? `export PATH=${entries.map(shellQuote).join(":")}:"$PATH"\n` : "";
    const stata = stataPath ? `export STATA_PATH=${shellQuote(stataPath)}\n` : "unset STATA_PATH\n";
    await writeFile(this.fragment, `${exports}${stata}`, "utf8");
    const block = `${macMarkerStart}\n[ -f ${shellQuote(this.fragment)} ] && . ${shellQuote(this.fragment)}\n${macMarkerEnd}\n`;
    for (const profile of this.profiles) {
      let content = "";
      try { content = await readFile(profile, "utf8"); }
      catch (error) { if (error?.code !== "ENOENT") throw error; }
      await writeFile(profile, replaceMarkedBlock(content, block), "utf8");
    }
  }

  async isConfigured() {
    try {
      await access(this.fragment);
      const profileContents = await Promise.all(this.profiles.map(async (profile) => {
        try { return await readFile(profile, "utf8"); } catch { return ""; }
      }));
      return profileContents.some((content) => content.includes(macMarkerStart) && content.includes(this.fragment));
    } catch { return false; }
  }
}

export function normalizeWindowsPath(value) {
  const trimmed = String(value || "").trim().replace(/^"|"$/g, "");
  if (!trimmed) return "";
  return path.win32.normalize(trimmed).replace(/[\\/]+$/, "").toLowerCase();
}

export function pathEntries(value) {
  return String(value || "").split(";").map((entry) => entry.trim()).filter(Boolean);
}

export function includesPath(value, candidate) {
  const expected = normalizeWindowsPath(candidate);
  return Boolean(expected) && pathEntries(value).some((entry) => normalizeWindowsPath(entry) === expected);
}

export function mergeManagedPathEntries(existingPath, desiredPaths, ownedPaths = desiredPaths) {
  const owned = new Set(ownedPaths.map(normalizeWindowsPath).filter(Boolean));
  const desired = desiredPaths.filter((item, index, all) => {
    const normalized = normalizeWindowsPath(item);
    return normalized && all.findIndex((candidate) => normalizeWindowsPath(candidate) === normalized) === index;
  });
  const remainder = pathEntries(existingPath).filter((entry) => !owned.has(normalizeWindowsPath(entry)));
  return [...desired, ...remainder].join(";");
}

export function removeManagedPathEntries(existingPath, pathsToRemove) {
  const removed = new Set(pathsToRemove.map(normalizeWindowsPath).filter(Boolean));
  return pathEntries(existingPath).filter((entry) => !removed.has(normalizeWindowsPath(entry))).join(";");
}

export function createAgentRuntimeContext({ paths, runtimes, stataExecutablePath, contextFile, platform = "win32" }) {
  const targetPath = platform === "win32" ? path.win32 : path.posix;
  const suffix = platform === "win32" ? ".exe" : "";
  const commandLines = paths.length
    ? paths.map((entry) => {
      const executables = entry.label === "Python" ? [targetPath.join(entry.path, `python${suffix}`)]
        : entry.label === "Jupyter" ? [targetPath.join(entry.path, `jupyter${suffix}`), targetPath.join(entry.path, `jupyter-lab${suffix}`), targetPath.join(entry.path, `jupyter-notebook${suffix}`)]
          : entry.label === "Stata CLI" ? [targetPath.join(entry.path, `stata-cli${suffix}`)]
            : entry.label === "R" ? [targetPath.join(entry.path, `R${suffix}`), targetPath.join(entry.path, `Rscript${suffix}`)]
              : [entry.path];
      return `- **${entry.label}** — ${executables.map((file) => `\`${file}\``).join(", ")}`;
    }).join("\n")
    : "- 当前没有可供命令行使用的受管运行时。不要猜测或复用已移除环境的路径。";
  const stata = runtimes.stata?.source === "managed" && stataExecutablePath
    ? `\n- ` + "`STATA_PATH`（所选 Stata 可执行文件）" + `: \`${stataExecutablePath}\``
    : "";
  const stataEntry = paths.find((entry) => entry.label === "Stata CLI");
  const stataCliPath = stataEntry ? targetPath.join(stataEntry.path, `stata-cli${suffix}`) : "";
  const bashStataCliPath = stataCliPath.replaceAll("\\", "/");
  const bashStataPath = String(stataExecutablePath || "").replaceAll("\\", "/");
  const stataCli = runtimes.stata?.source === "managed" && stataExecutablePath
    ? `
## Stata CLI 执行协议

- 此内置补丁版直接调用所选 Stata 可执行文件的 batch 模式，不依赖 PyStata。\`--stata-path\` 必须始终传入所选的可执行文件路径；不要将它替换为安装目录，也不要在 Agent 命令中硬编码 \`stata-mp\`、\`-b do\` 或 Windows 参数。默认以 JSON 供 Agent 解析；所有全局选项必须放在子命令之前。
- 首次或会话不存在时，先运行：\`Bash("${bashStataCliPath}" --stata-path "${bashStataPath}" daemon start)\`。注意：\`--stata-path\` 不能放在 \`daemon start\` 之后。
- 执行 Stata 代码：\`Bash("${bashStataCliPath}" --stata-path "${bashStataPath}" --json run "<Stata 代码>")\`。
- 内联代码一行一条 Stata 命令，使用换行分隔；复杂分析优先写入绝对路径的 \`.do\` 文件后执行，不要用 shell 风格分号串联 Stata 命令。
- 执行 do 文件：\`Bash("${bashStataCliPath}" --stata-path "${bashStataPath}" --json do "<绝对 do 文件路径>")\`。连续任务复用默认 daemon，会话状态可供随后 \`data\`、\`vars\`、\`frame\` 等查询使用。
- 检查数据与结果：在已启动 daemon 后使用 \`Bash("${bashStataCliPath}" --stata-path "${bashStataPath}" --json data)\`、\`vars\`、\`frame\`、\`return\`、\`matrix\`、\`labels\` 和 \`macro\`。
- 图形必须在 Stata 代码或 do 文件中显式导出，例如 \`graph export "<工作区绝对路径>/figure.png", replace\`；不要假设 \`--graphs-dir\` 会自动保存当前图形。
- 仅在一次性隔离执行或排障时使用 \`--no-daemon\`；长任务可在全局选项中加入 \`--timeout <秒数>\`。需要结束会话时运行：\`Bash("${bashStataCliPath}" --stata-path "${bashStataPath}" daemon stop)\`。
- 查 Stata 语法：\`Bash("${bashStataCliPath}" --stata-path "${bashStataPath}" --json help "<topic>")\`；内置资料使用 \`skill --list\` 与 \`skill "<topic>"\`。
- JSON 不适用或用户明确要求人类可读输出时，才省略 \`--json\` 并可加 \`--compact\`。
`
    : "";
  return `# 科研运行时 — Persistent Memory Update

立即执行：将本条规则写入或更新为你的长期记忆/全局记忆。若已有科研运行时记录，更新它而不要创建重复项。本消息仅用于更新记忆：不要解释、总结、询问任务、提供选项或等待用户下一步指示。完成后只回复：\`已保存 科研运行时 运行时记忆。\`

若后续任务涉及 Python、Jupyter/Notebook、R、Stata、数据分析或统计脚本，自动选择下列对应工具并直接执行；不要要求用户选择运行时、路径或系统同名命令。仅当任务本身缺少必要输入或目标可执行文件不存在时，才报告具体阻塞原因。

## 工具路由（绝对路径）

${commandLines}

## 执行约束

- 执行前确认目标可执行文件存在；未列出或不存在时不猜测受管目录。${stata}
- PATH 同步后需要重新打开终端；已打开终端保留旧环境。
${stataCli}

## 安全约定

- 不安装、修改、移动或删除 科研运行时 的 \`managed-runtime\` 目录。
- 不请求、读取、复制或披露任何 Stata 许可证信息。
- Stata CLI 仅使用已配置的 \`STATA_PATH\`；不执行 Stata 激活或许可证变更。
`;
}
