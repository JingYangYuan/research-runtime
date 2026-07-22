# 科研运行时（Runtime Provisioner）

Native desktop installer and manager for four local research runtimes:

- CPython 3.12;
- JupyterLab, Notebook and IPykernel in its own managed virtual environment;
- R 4.5.3; and
- [`stata-cli` 0.5.2](https://github.com/ashuiGordon/stata-cli) in a separate managed virtual environment.

There is deliberately no OpenCode, model provider, agent, skill, telemetry, or cloud account layer in this app.

## End-user contract

Release installers contain the pinned Python and R installers plus a locked Python wheelhouse. The default **内置稳定版** channel works offline: an end user does not install Python, pip, Jupyter, R, Node, Rust, or `stata-cli` manually.

Python, Jupyter and R can instead use **在线最新版**. This explicitly downloads the current stable release from Python.org or CRAN (and Jupyter from PyPI), stores it in the managed download cache, verifies the platform installer signature, and records its SHA-256. A failed online download never silently switches versions: the user can retry or choose the offline stable channel.

At launch, the app also probes `PATH` for an existing Python, Jupyter, and R. Detected local runtimes are kept unchanged. On Windows, the app can still install its bundled Python or R into a separate managed directory beside a detected local installation. Jupyter and `stata-cli` each create their own isolated environment from either the app-managed Python or a detected local Python, so they can be installed, updated and removed independently.

Stata is the one legal exception: `stata-cli` is open source, but it needs the proprietary Stata 17+ installation that provides PyStata. This application never ships, copies, activates, or modifies Stata or a license. The user selects their already licensed Stata installation directory and the location of its activation/license file; the app stores only the two paths and configures `stata-cli` with the installation directory.

Note on the license file: `stata-cli` does not accept a license-path argument. PyStata reads the activation (`stata.lic`) from inside the Stata installation directory, so the license file you pick must belong to the selected installation — the app only verifies that the file exists as proof of an activated Stata.

On macOS, the official CPython and R `.pkg` installers may request an administrator password because their vendors install system frameworks. That is an OS privilege prompt, not an additional prerequisite.

## Managing and removing environments

The interface labels every detected runtime as **受管**, **本机** or **系统级**. Only files inside the app-managed runtime directory are removable. Removing managed Python confirms and removes managed Jupyter and `stata-cli` environments that depend on it; removing Jupyter, R, or `stata-cli` alone leaves the other managed environments intact.

Download caches, installer logs, and saved Stata installation/license paths are retained after removal. The app never removes a `PATH`-detected Python/R installation, a Stata installation or license file, or the system-wide CPython/R frameworks installed by macOS `.pkg` files.

Earlier releases stored Jupyter and `stata-cli` together in `managed-runtime/python-env`. The app detects this legacy shared environment and offers a confirmation-led migration: it removes only that old environment and then lets the user install the two runtimes independently.

## Windows command-line integration

On Windows, the **命令行与 AI Agent** panel can add installed application-managed command directories to the current user's `PATH`: Python, Jupyter, `stata-cli`, and R are ordered so `python` resolves to the managed base interpreter. The app never changes the system-wide `PATH`, and a newly opened terminal is required before the change takes effect.

When Stata CLI is installed and a Stata directory is configured, the same action sets the current-user `STATA_PATH`. It never exports the Stata license-file path. Removing a managed runtime automatically removes only the PATH entries previously written by the app.

The app maintains `%APPDATA%\\runtime-provisioner\\AI_AGENT_RUNTIME_CONTEXT.md`, a generic **AI Agent persistent-memory update prompt**. Pasting it into an agent instructs the agent to save/update the routing rules immediately, without asking follow-up questions, and to automatically use the current absolute executable paths for related tasks. It includes the configured Stata installation directory only when Stata CLI is installed and never writes into any agent's own configuration directory.

## Build a self-contained release

The binary payload is intentionally untracked because it is large. Build on the target operating system:

```bash
pnpm install
pnpm test
pnpm prepare:payload
pnpm package:win    # Windows x64 -> release/*.exe
pnpm package:mac:x64   # Intel macOS -> release/*.dmg
pnpm package:mac:arm64 # Apple Silicon macOS -> release/*.dmg
```

`prepare:payload` downloads fixed upstream installers and a platform-specific wheelhouse on the build machine. `verify:payload`, which runs before packaging, rejects a release if a required offline payload, SHA-256 lock entry, or pinned Jupyter requirement is missing. This prevents accidentally shipping a network bootstrapper while calling it self-contained.

For macOS builds, run the build separately on Intel and Apple Silicon, or use the included GitHub Actions matrix (push a `v*` tag; artifacts appear under Actions). The release is unsigned unless a signing identity is supplied by the release operator.

### Build on a local Mac

On each target Mac (Intel for x64, Apple Silicon for arm64), with Node 22+, pnpm 10 and Python 3.12 installed:

```bash
git clone <this-repo> && cd fishes-runtime-installer
pnpm install
pnpm prepare:payload      # downloads macOS .pkg installers + the darwin wheelhouse
pnpm package:mac:x64      # Intel Mac  -> release/*.dmg
pnpm package:mac:arm64    # Apple Silicon -> release/*.dmg
```

### Network mirrors (build machine only)

`prepare:payload` honors these environment variables when official endpoints are unreachable:

- `PIP_INDEX_URL` — e.g. `https://mirrors.aliyun.com/pypi/simple/` for the wheelhouse download
- `PYTHON_WIN_URL` / `PYTHON_MAC_URL` / `R_WIN_URL` / `R_MAC_URL` — override installer URLs
- `ELECTRON_BUILDER_BINARIES_MIRROR` — e.g. `https://npmmirror.com/mirrors/electron-builder-binaries/` if packaging cannot download NSIS

Mirrors only affect payload preparation on the build machine. The installed application's online channel always uses the official Python.org, CRAN, and PyPI endpoints over HTTPS.

### macOS Gatekeeper (end users)

The app is unsigned, so macOS may warn "cannot verify the developer" on first launch. Either right-click the app and choose **Open**, or run:

```bash
xattr -cr "/Applications/Runtime Provisioner.app"
```

### Troubleshooting installs

The bundled Python and R installers write their own logs into the managed runtime folder (open it with the in-app "打开受管运行时目录" button):

- `managed-runtime/python-install.log`
- `managed-runtime/r-install.log`

The installer exposes an inline error and expands the log automatically. If an install still fails, check these files first. The Stata directory and license buttons use the native operating-system file picker; cancelling a picker leaves the saved path unchanged.

## Payload versions

- Python 3.12.10
- R 4.5.3
- JupyterLab 4.6.2, Notebook 7.6.0, IPykernel 7.3.0 from the generated offline wheelhouse
- stata-cli 0.5.2

The fetch script uses official Python and CRAN endpoints. Set `PYTHON_WIN_URL`, `PYTHON_MAC_URL`, `R_WIN_URL`, or `R_MAC_URL` to an approved mirror before running it if a corporate/offline mirror is required.
