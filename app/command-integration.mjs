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
  const shellInvocation = platform === "win32"
    ? `& "${stataCliPath}" --stata-path "${stataExecutablePath}"`
    : `"${stataCliPath}" --stata-path "${stataExecutablePath}"`;
  const stataCli = runtimes.stata?.source === "managed" && stataExecutablePath
    ? `
## Stata CLI 可靠执行协议

- 此内置补丁版直接调用所选 Stata 可执行文件的 batch 模式，不依赖 PyStata。\`--stata-path\` 必须始终传入所选的可执行文件路径；不要将它替换为安装目录，也不要手写 \`stata-mp\`、\`-b do\` 或 Windows 专用参数。
- 以下为当前平台的原生命令行调用；Windows 使用 PowerShell 的 \`&\` 调用运算符，macOS 可直接运行。若工具提供结构化 argv 接口，传入同一可执行文件与参数，不要套用工具专属的命令包装语法。所有全局选项必须位于子命令之前。
- 每个独立分析使用同一个仅含字母、数字、点、下划线或连字符的 \`--session <任务标识>\`；不要并发使用同一 session。默认直接加入 \`--no-daemon\`，无需也不应先启动 daemon。
- 执行 Stata 代码：\`${shellInvocation} --no-daemon --json --session <任务标识> run "<Stata 代码>"\`。
- 复杂分析先写入绝对路径的 \`.do\` 文件，再执行：\`${shellInvocation} --no-daemon --json --session <任务标识> do "<绝对 do 文件路径>"\`。内联代码一行一条 Stata 命令，使用换行分隔，不用 shell 风格分号串联。
- 成功的 \`run\`/\`do\` 会持久化数据集、变量元数据、值标签和最近一次 e-class 估计；任一 Stata 错误都会回滚本次改动。可随后使用 \`data\`、\`vars\`、\`labels\`、\`return e\`、\`matrix e(b)\` 或 \`matrix e(V)\`，均须携带相同的全局选项与 session。
- \`return r/s\`、宏、额外 frame、任意临时矩阵及 \`matrix r(...)\` 不跨 batch 调用保存。需要它们时在同一 \`.do\` 文件中输出或导出所需结果，不要在后续调用中猜测它们仍存在。
- 每次解析 JSON 时检查 \`success: false\` 或查询的 \`status: "error"\`，并同时检查非零退出码；出现任一失败即停止并根据输出中的 \`r(...)\` 修正代码，不要把部分输出当作成功分析。
- 图形必须在 Stata 代码或 do 文件中显式导出，例如 \`graph export "<工作区绝对路径>/figure.png", replace\`；不要假设 \`--graphs-dir\` 会自动保存当前图形。长任务可在全局选项中加入 \`--timeout <秒数>\`。
- 查 Stata 语法：\`${shellInvocation} --no-daemon --json --session <任务标识> help "<topic>"\`；内置资料使用 \`skill --list\` 与 \`skill "<topic>"\`。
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
`;
}
