# 科研运行时 / Research Runtime

面向 Windows 与 macOS 的本地科研运行时安装和管理工具。/ A local runtime installer and manager for Windows and macOS.

## 中文

### 支持的平台

| 平台 | 安装包 |
| --- | --- |
| Windows x64 | NSIS `.exe` |
| macOS Intel | x64 `.dmg` |
| macOS Apple Silicon | arm64 `.dmg` |

### 功能

- 安装、修复和移除受管 Python、JupyterLab/Notebook、R 与 `stata-cli`。
- 不修改或删除已有的本机/系统运行时。
- Stata CLI 使用用户在应用中选择的已授权 Stata 17+ 安装目录；不附带、读取或修改许可证。
- 命令行集成仅作用于当前用户：Windows 写入用户 `PATH`，macOS 更新 zsh/bash 启动文件；均不修改系统 PATH。
- 生成可复制的 AI Agent 记忆提示词；应用不会写入任何 Agent 的配置或记忆目录。

### 安装

在 [Releases](https://github.com/JingYangYuan/research-runtime/releases) 下载匹配系统和芯片架构的安装包。发行包未签名；出现系统安全提示时，请核对发布页的 SHA-256。

打开应用后，选择“内置稳定版”可离线安装。需要命令行或 AI Agent 使用受管工具时，在“命令行与 AI Agent”中同步集成或复制提示词。Windows 需重新打开终端；macOS 需重新打开终端或重新加载 shell。

### 从源码构建

需要 Node.js 22+ 与 pnpm 10+。离线载荷不纳入 Git；请在目标系统上准备载荷并打包。

```bash
pnpm install --frozen-lockfile
pnpm test
pnpm prepare:payload
```

```bash
pnpm package:win       # Windows x64
pnpm package:mac       # 当前 Mac 架构
pnpm package:mac:x64   # Intel Mac
pnpm package:mac:arm64 # Apple Silicon Mac
```

## English

### Supported platforms

| Platform | Installer |
| --- | --- |
| Windows x64 | NSIS `.exe` |
| macOS Intel | x64 `.dmg` |
| macOS Apple Silicon | arm64 `.dmg` |

### Features

- Installs, repairs, and removes managed Python, JupyterLab/Notebook, R, and `stata-cli`.
- Never changes or removes existing local or system runtimes.
- Stata CLI uses the user-selected, licensed Stata 17+ installation; the app never ships, reads, or changes a license.
- Command-line integration is user-scoped only: Windows updates user `PATH`; macOS updates zsh/bash startup files. Neither changes the system PATH.
- Generates a copyable AI Agent memory prompt and never writes into an agent configuration or memory directory.

### Install

Download the installer for your operating system and CPU from [Releases](https://github.com/JingYangYuan/research-runtime/releases). Releases are unsigned; verify the SHA-256 on the release page when the operating system displays a security warning.

Use the in-app **Bundled stable** channel for offline installation. Use **Command line & AI Agent** to synchronize integration or copy the agent prompt. Open a new terminal afterwards; on macOS, reload the shell as well.

### Build from source

Node.js 22+ and pnpm 10+ are required. Offline payloads are not tracked in Git; prepare the payload on the target system first.

```bash
pnpm install --frozen-lockfile
pnpm test
pnpm prepare:payload
pnpm package:win       # Windows x64
pnpm package:mac       # Current Mac architecture
pnpm package:mac:x64   # Intel Mac
pnpm package:mac:arm64 # Apple Silicon Mac
```
