# 科研运行时 / Research Runtime

面向 Windows x64 与 macOS Apple Silicon 的本地科研运行时安装和管理工具。

A local runtime installer and manager for Windows x64 and macOS Apple Silicon.

## 中文

### 发布版本

| 平台 | 安装包 | 内置 Python |
| --- | --- | --- |
| Windows x64 | `research-runtime-1.0.1-windows-x64-setup.exe` | CPython 3.12.10 |
| macOS Apple Silicon | `research-runtime-1.0.1-macos-arm64.dmg` | CPython 3.11.9 |

两个平台的 Python 版本不同；请下载与系统匹配的安装包。

### 功能

- 管理 Python、JupyterLab/Notebook、R 和 `stata-cli`。
- 不修改或删除已有的本机/系统运行时。
- Stata CLI 使用内置适配版 `stata-cli` 和用户在应用中选择的 Stata 17+ 可执行文件（例如 `Stata18.exe`）；命令通过 Stata batch mode 执行，不依赖外部 Python 加载 PyStata；不附带、读取或修改许可证。
- 命令行集成仅作用于当前用户：Windows 写入用户 `PATH`，macOS 更新 zsh/bash 启动文件。
- 生成可复制的 AI Agent 记忆提示词；不写入 Agent 配置或记忆目录。

### 安装与构建

从 [Releases](https://github.com/JingYangYuan/research-runtime/releases) 下载。安装包未签名，请核对发布页 SHA-256。

```bash
pnpm install --frozen-lockfile
pnpm test
pnpm prepare:payload
pnpm package:win        # Windows x64
pnpm package:mac:arm64  # macOS Apple Silicon
```

## English

### Releases

| Platform | Installer | Bundled Python |
| --- | --- | --- |
| Windows x64 | `research-runtime-1.0.1-windows-x64-setup.exe` | CPython 3.12.10 |
| macOS Apple Silicon | `research-runtime-1.0.1-macos-arm64.dmg` | CPython 3.11.9 |

The bundled Python version differs by platform. Download the installer that matches your system.

### Features

- Manages Python, JupyterLab/Notebook, R, and `stata-cli`.
- Never changes or removes existing local or system runtimes.
- Stata CLI uses a bundled adapted `stata-cli` and the user-selected Stata 17+ executable (for example, `Stata18.exe`). Commands run through Stata batch mode rather than PyStata in external Python; the app never ships, reads, or changes a license.
- Command-line integration is user-scoped only: Windows updates user `PATH`, macOS updates zsh/bash startup files.
- Generates a copyable AI Agent memory prompt and never writes to agent configuration or memory directories.

### Install and build

Download from [Releases](https://github.com/JingYangYuan/research-runtime/releases). Installers are unsigned; verify the SHA-256 shown on the release page.

```bash
pnpm install --frozen-lockfile
pnpm test
pnpm prepare:payload
pnpm package:win        # Windows x64
pnpm package:mac:arm64  # macOS Apple Silicon
```
