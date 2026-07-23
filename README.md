# 科研运行时 / Research Runtime

面向 macOS 的本地科研运行时安装与管理工具。/ A macOS desktop installer and manager for local research runtimes.

## 中文

### 功能

- 安装并管理 Python 3.11、JupyterLab/Notebook、R 和 `stata-cli`。
- Python、Jupyter、R 与 `stata-cli` 都安装在应用数据目录内的隔离环境。Python 与 R 的内容从 Python.org、CRAN 提供的官方 macOS 签名安装包中提取。
- 不会修改或删除已有的本机或系统运行时；应用内的所有受管运行时都可从应用内移除，无需管理员授权。
- Stata CLI 使用内置补丁版 `stata-cli` 和用户选择的已授权 Stata 安装目录。命令通过 Stata batch mode 执行，不依赖外部 Python 加载 PyStata；不附带、不读取、不修改许可证。
- 可将已安装的命令同步到**当前用户**的 zsh/bash 启动文件，并设置 `STATA_PATH`。重新打开终端后生效。
- 自动生成 AI Agent 记忆导入提示词，用户可自行复制到任意 Agent；应用不会写入 Agent 的配置或记忆目录。

### 安装与使用

从 [Releases](https://github.com/JingYangYuan/research-runtime/releases) 下载与芯片类型一致的 macOS DMG（Apple Silicon 或 Intel），打开 DMG 后将“科研运行时”拖到“应用程序”。当前发行包未签名；如 macOS 提示无法验证开发者，请在“系统设置 → 隐私与安全性”中确认打开，并核对发布页 SHA-256。

打开应用后，选择“内置稳定版”即可离线安装受管运行时。安装 Stata CLI 前，请在界面中选择自己的 Stata 安装目录。需要命令行或 AI Agent 使用这些工具时，在“命令行与 AI Agent”中同步当前用户 PATH 或复制提示词。

应用数据默认位于：`~/Library/Application Support/科研运行时/managed-runtime`。Python 与 R 的框架也保留在这个隔离目录中，安装不会要求管理员授权。

### 从源码构建

需要 Node.js 22+ 和 pnpm 10+。二进制离线载荷不纳入 Git 仓库；首次打包前准备对应平台的载荷。

```bash
pnpm install --frozen-lockfile
pnpm test
pnpm prepare:payload
pnpm verify:payload
pnpm package:mac       # 为当前 Mac 芯片生成 DMG
```

macOS 仅构建未签名 DMG。Intel 与 Apple Silicon 载荷不同，请分别在对应芯片的 Mac 上准备并构建：

```bash
pnpm prepare:payload
pnpm package:mac:x64
pnpm package:mac:arm64
```

## English

### Features

- Installs and manages Python 3.11, JupyterLab/Notebook, R, and `stata-cli`.
- Python, Jupyter, R, and `stata-cli` all live in isolated application-data directories. Python and R are extracted from the official signed macOS packages published by Python.org and CRAN.
- Existing local or system runtimes are never changed or removed. Every application-managed runtime can be removed in-app without administrator authorization.
- Stata CLI uses a bundled patched `stata-cli` and the user-selected, licensed Stata installation. Commands run through Stata batch mode rather than PyStata in external Python. The application never ships, reads, or changes a Stata license.
- Adds installed commands to the **current user's** zsh/bash startup files and sets `STATA_PATH`; open a new terminal for changes to take effect.
- Generates an AI Agent memory-import prompt that the user can copy into any agent. The application never writes to an agent's configuration or memory directory.

### Install and use

Download the matching macOS DMG (Apple Silicon or Intel) from [Releases](https://github.com/JingYangYuan/research-runtime/releases), then drag “科研运行时” to Applications. Releases are unsigned; confirm the open action in macOS Privacy & Security and verify the SHA-256 on the release page.

Use the in-app **Bundled stable** channel for offline installation. Before installing Stata CLI, select your own Stata installation directory in the app. Use the **Command line & AI Agent** panel to synchronize the user PATH or copy the agent prompt.

Application data is stored by default in `~/Library/Application Support/科研运行时/managed-runtime`, including the isolated Python and R frameworks. No administrator authorization is required.

### Build from source

Node.js 22+ and pnpm 10+ are required. Large offline payloads are not tracked in Git; prepare the payload for the target platform before packaging.

```bash
pnpm install --frozen-lockfile
pnpm test
pnpm prepare:payload
pnpm verify:payload
pnpm package:mac       # DMG for the current Mac architecture
```

macOS produces unsigned DMG files only. Prepare and build separately on Intel and Apple Silicon Macs:

```bash
pnpm prepare:payload
pnpm package:mac:x64
pnpm package:mac:arm64
```
