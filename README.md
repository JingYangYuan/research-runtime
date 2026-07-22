# 科研运行时 / Research Runtime

面向 Windows 的本地科研运行时安装与管理工具。/ A Windows desktop installer and manager for local research runtimes.

## 中文

### 功能

- 安装并管理受管 Python 3.12、JupyterLab/Notebook、R 和 `stata-cli`。
- Python、Jupyter、R 可独立安装、修复和移除；不会删除已有的本机或系统运行时。
- Stata CLI 使用用户在应用中选择的已授权 Stata 17+ 安装目录；不附带、不读取、不修改许可证。
- 可将已安装的受管命令写入**当前用户** `PATH`，并设置 `STATA_PATH`。重新打开终端后生效。
- 自动生成 AI Agent 记忆导入提示词，用户可自行复制到任意 Agent；应用不会写入 Agent 的配置或记忆目录。

### 安装与使用

从 [Releases](https://github.com/JingYangYuan/research-runtime/releases) 下载 Windows x64 安装包并运行。当前发行包未签名，Windows 出现安全提示时请核实发布页中的 SHA-256。

打开应用后，选择“内置稳定版”即可离线安装受管运行时。安装 Stata CLI 前，请在界面中选择自己的 Stata 安装目录。需要命令行或 AI Agent 使用这些工具时，在“命令行与 AI Agent”中同步当前用户 PATH 或复制提示词。

受管文件默认位于：`%APPDATA%\runtime-provisioner\managed-runtime`。

### 从源码构建

需要 Node.js 22+ 和 pnpm 10+。二进制离线载荷不纳入 Git 仓库；首次打包前准备对应平台的载荷。

```bash
pnpm install --frozen-lockfile
pnpm test
pnpm prepare:payload
pnpm verify:payload
pnpm package:win       # Windows x64 NSIS installer
```

macOS 仅构建未签名 DMG，并应分别在 Intel 和 Apple Silicon 机器上执行：

```bash
pnpm prepare:payload
pnpm package:mac:x64
pnpm package:mac:arm64
```

## English

### Features

- Installs and manages Python 3.12, JupyterLab/Notebook, R, and `stata-cli`.
- Python, Jupyter, and R can be installed, repaired, and removed independently; existing local or system runtimes are never removed.
- Stata CLI uses the user-selected, licensed Stata 17+ installation. The application never ships, reads, or changes a Stata license.
- Adds installed managed commands to the **current user's** `PATH` and sets `STATA_PATH`; open a new terminal for changes to take effect.
- Generates an AI Agent memory-import prompt that the user can copy into any agent. The application never writes to an agent's configuration or memory directory.

### Install and use

Download and run the Windows x64 installer from [Releases](https://github.com/JingYangYuan/research-runtime/releases). Releases are unsigned; verify the SHA-256 shown on the release page if Windows displays a security warning.

Use the in-app **Bundled stable** channel for offline installation. Before installing Stata CLI, select your own Stata installation directory in the app. Use the **Command line & AI Agent** panel to synchronize the user PATH or copy the agent prompt.

Managed files are stored by default in `%APPDATA%\runtime-provisioner\managed-runtime`.

### Build from source

Node.js 22+ and pnpm 10+ are required. Large offline payloads are not tracked in Git; prepare the payload for the target platform before packaging.

```bash
pnpm install --frozen-lockfile
pnpm test
pnpm prepare:payload
pnpm verify:payload
pnpm package:win       # Windows x64 NSIS installer
```

macOS produces unsigned DMG files only. Build separately on Intel and Apple Silicon Macs:

```bash
pnpm prepare:payload
pnpm package:mac:x64
pnpm package:mac:arm64
```
