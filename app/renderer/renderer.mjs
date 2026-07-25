import { commandIntegrationCopy } from "../command-integration-copy.mjs";

const api = window.runtimeProvisioner;
const channels = { python: "bundled", jupyter: "bundled", r: "bundled" };
const runtimeNames = { python: "Python", jupyter: "Jupyter", r: "R", stata: "Stata CLI" };
const sourceNames = { managed: "受管环境", local: "本机环境", system: "系统级", legacy: "旧版环境", none: "" };
const elements = {
  inventory: document.querySelector("#inventory"),
  feedback: document.querySelector("#feedback"),
  log: document.querySelector("#log"),
  logPanel: document.querySelector("#log-panel"),
  logToggleHint: document.querySelector("#log-toggle-hint"),
  stataExecutable: document.querySelector("#stata-executable"),
  commandIntegration: document.querySelector("#command-integration"),
  commandIntegrationStatus: document.querySelector("#command-integration-status"),
  commandIntegrationPaths: document.querySelector("#command-integration-paths"),
  agentContextFile: document.querySelector("#agent-context-file"),
  syncCommandPaths: document.querySelector("#sync-command-paths"),
  pathSyncDialogTitle: document.querySelector("#path-sync-dialog-title"),
  pathSyncDialogPreserve: document.querySelector("#path-sync-dialog-preserve"),
  copyAgentPrompt: document.querySelector("#copy-agent-prompt"),
  openAgentPrompt: document.querySelector("#open-agent-prompt"),
  stataSettings: document.querySelector("#stata-settings"),
  toggleStataSettings: document.querySelector("#toggle-stata-settings"),
  legacy: document.querySelector("#legacy-notice"),
  dialog: document.querySelector("#remove-dialog"),
  dialogTitle: document.querySelector("#remove-dialog-title"),
  dialogCopy: document.querySelector("#remove-dialog-copy"),
  confirmRemove: document.querySelector("#confirm-remove"),
  onlineDialog: document.querySelector("#online-dialog"),
  onlineDialogTitle: document.querySelector("#online-dialog-title"),
  onlineDialogCopy: document.querySelector("#online-dialog-copy"),
  onlineCurrentVersion: document.querySelector("#online-current-version"),
  onlineAvailableVersion: document.querySelector("#online-available-version"),
  confirmOnline: document.querySelector("#confirm-online"),
  pathSyncDialog: document.querySelector("#path-sync-dialog"),
  confirmPathSync: document.querySelector("#confirm-path-sync")
};
let currentStatus;
let pendingRemoval = null;
let pendingOnline = null;

function log(line) {
  elements.log.textContent += line;
  elements.log.scrollTop = elements.log.scrollHeight;
}

function updateLogToggleHint() {
  elements.logToggleHint.textContent = elements.logPanel.open ? "点击关闭" : "点击展开";
}

function showError(error) {
  const message = error instanceof Error ? error.message : String(error);
  elements.feedback.textContent = `操作未完成：${message}`;
  elements.feedback.hidden = false;
  elements.logPanel.open = true;
  log(`错误：${message}\n`);
}

function clearError() {
  elements.feedback.hidden = true;
  elements.feedback.textContent = "";
}

function setProgress(runtime, message) {
  const target = document.querySelector(`#${runtime}-progress`);
  if (target) target.textContent = message;
}

function setBusy(button, busy, label) {
  if (busy) {
    button.dataset.label = button.textContent;
    button.textContent = label;
    button.disabled = true;
  } else {
    button.textContent = button.dataset.label || button.textContent;
    button.disabled = false;
  }
}

function bundledTarget(runtime) {
  if (runtime === "stata") return "适配版 stata-cli";
  const target = currentStatus?.availableVersions?.[runtime];
  if (!target) return "内置锁定版本";
  if (Array.isArray(target)) {
    const names = { jupyterlab: "JupyterLab", notebook: "Notebook", ipykernel: "IPykernel" };
    return target.map((item) => `${names[item.name] || item.name} ${item.version}`).join(" · ");
  }
  return `${target.name} ${target.version}`;
}

function installHint(id, runtime = currentStatus?.runtimes?.[id]) {
  if (id === "stata") {
    return runtime?.installed && runtime.source === "managed"
      ? "已适配 stata-cli。可重新安装以修复。"
      : `内置稳定版将安装：${bundledTarget("stata")}。`;
  }
  if (channels[id] === "latest") {
    return runtime?.installed
      ? "先检查官方当前稳定版；确认后才会安装或更新。"
      : "先检查官方当前稳定版；确认后才会安装。";
  }
  if (runtime?.installed && runtime.source === "managed") {
    return `当前为应用隔离目录中的内置稳定版 ${runtime.version}。可重新安装或移除；不会改动本机环境。`;
  }
  if (runtime?.installed && runtime.source === "local") {
    return `已检测本机版本 ${runtime.version}。内置稳定版会安装到应用隔离目录，不会替换本机环境。`;
  }
  if (runtime?.installed && runtime.source === "system") {
    return `已检测系统级版本 ${runtime.version}。内置稳定版不会替换系统框架；如需新版本，请选择在线最新版。`;
  }
  return `内置稳定版将安装：${bundledTarget(id)}。`;
}

function selectChannel(runtime, channel) {
  channels[runtime] = channel;
  document.querySelectorAll(`.channel[data-runtime="${runtime}"]`).forEach((button) => {
    const selected = button.dataset.channel === channel;
    button.classList.toggle("selected", selected);
    button.setAttribute("aria-pressed", String(selected));
  });
  if (currentStatus?.runtimes?.[runtime]) renderRuntime(runtime, currentStatus.runtimes[runtime]);
  setProgress(runtime, installHint(runtime));
}

function runtimeNote(id, runtime) {
  if (runtime.source === "managed") {
    if (id === "stata") return "当前由本应用管理。可重新安装以修复，或移除。";
    return channels[id] === "latest"
      ? "先检查官方版本，再确认是否安装或更新。"
      : "当前由本应用管理。内置版本可重新安装以修复；升级请使用在线最新版。";
  }
  if (runtime.source === "local") return "已检测到本机版本。可另装内置稳定版到应用隔离目录，本机环境保持不变。";
  if (runtime.source === "system") return "已检测到系统级版本。内置稳定版不会替换它。";
  if (runtime.source === "legacy") return "请先完成上方迁移，再分别安装和管理。";
  return id === "stata" ? "选择已安装 Stata 的可执行文件后，即可安装通过 Stata 批处理执行的独立 CLI 环境。" : "选择内置稳定版安装，或选择在线最新版安装当前稳定版本。";
}

function actionLabel(id, runtime) {
  if (id === "stata") return runtime.installed && runtime.source === "managed" ? "重新安装 / 修复" : "安装 Stata CLI";
  if (runtime.source === "local" && channels[id] === "bundled") return "安装内置稳定版";
  if (runtime.source === "system" && channels[id] === "bundled") return "已使用系统版本";
  if (channels[id] === "latest") return "检查在线版本";
  return runtime.installed && runtime.source === "managed" ? "重新安装 / 修复" : `安装 ${runtimeNames[id]}`;
}

function installOptions(id) {
  const runtime = currentStatus?.runtimes?.[id];
  return {
    channel: channels[id],
    repair: Boolean(runtime?.installed && runtime.source === "managed" && channels[id] === "bundled")
  };
}

function renderRuntime(id, runtime) {
  const row = document.querySelector(`#${id}-row`);
  const source = document.querySelector(`#${id}-source`);
  const version = document.querySelector(`#${id}-version`);
  const note = document.querySelector(`#${id}-note`);
  const install = document.querySelector(`#install-${id === "stata" ? "stata-cli" : id}`);
  const remove = document.querySelector(`#remove-${id}`);
  row.dataset.source = runtime.source;
  source.textContent = sourceNames[runtime.source] || "";
  source.hidden = runtime.source === "none";
  source.className = `status-pill ${runtime.source}`;
  version.textContent = runtime.installed
    ? id === "stata" ? "已适配 stata-cli" : `已安装 ${runtime.version}`
    : runtime.source === "legacy" ? "等待迁移" : "尚未安装";
  note.textContent = runtimeNote(id, runtime);
  if (install) {
    install.textContent = actionLabel(id, runtime);
    install.disabled = runtime.source === "legacy" || (runtime.source === "system" && channels[id] === "bundled");
  }
  if (remove) remove.hidden = !runtime.removable;
}

function renderInventory(status) {
  const runtimes = Object.values(status.runtimes);
  const managed = runtimes.filter((runtime) => runtime.source === "managed").length;
  const ready = runtimes.filter((runtime) => runtime.installed).length;
  const local = runtimes.filter((runtime) => ["local", "system"].includes(runtime.source)).length;
  elements.inventory.textContent = `已识别 ${ready} 个环境 · 受管 ${managed} · 保留 ${local}`;
}

function renderCommandIntegration(integration, platform) {
  elements.commandIntegration.hidden = !integration?.supported;
  if (!integration?.supported) return;
  const copy = commandIntegrationCopy(platform);
  elements.commandIntegrationStatus.textContent = integration.error
    ? `${copy.readError}：${integration.error}`
    : integration.isSynced
    ? copy.synced
    : integration.paths.length ? copy.needsSync : "安装受管运行时后即可同步";
  elements.commandIntegrationPaths.replaceChildren(...integration.paths.map((entry) => {
    const item = document.createElement("li");
    const label = document.createElement("strong");
    const location = document.createElement("code");
    label.textContent = entry.label;
    location.textContent = `${entry.path} · ${entry.commands.join(", ")}`;
    item.append(label, location);
    return item;
  }));
  elements.agentContextFile.textContent = integration.contextFile;
  elements.syncCommandPaths.disabled = integration.paths.length === 0;
  elements.syncCommandPaths.textContent = integration.isSynced ? copy.resync : copy.sync;
  elements.pathSyncDialogTitle.textContent = copy.dialogTitle;
  elements.confirmPathSync.textContent = copy.dialogConfirm;
  elements.pathSyncDialogPreserve.textContent = copy.dialogPreserve;
}

function offerPathSync(status) {
  const integration = status?.commandIntegration || currentStatus?.commandIntegration;
  if (integration?.supported && integration.needsSync && !elements.pathSyncDialog.open) elements.pathSyncDialog.showModal();
}

async function refresh() {
  const status = await api.status();
  currentStatus = status;
  for (const [id, runtime] of Object.entries(status.runtimes)) renderRuntime(id, runtime);
  renderInventory(status);
  elements.stataExecutable.value = status.stataExecutablePath;
  elements.legacy.hidden = !status.legacy.present;
  renderCommandIntegration(status.commandIntegration, status.platform);
  for (const runtime of ["python", "jupyter", "r", "stata"]) setProgress(runtime, installHint(runtime));
}

async function action(button, task, busyLabel, { refreshAfter = true } = {}) {
  clearError();
  setBusy(button, true, busyLabel);
  try {
    const result = await task();
    if (refreshAfter) await refresh();
    return result === undefined ? true : result;
  } catch (error) {
    showError(error);
    return false;
  } finally {
    setBusy(button, false);
  }
}

function openRemoval(target) {
  const runtime = currentStatus?.runtimes[target];
  if (!runtime) return;
  const targets = [target];
  const cascaded = target === "python" ? runtime.dependents : [];
  targets.push(...cascaded);
  const names = targets.map((id) => runtimeNames[id]).join("、");
  pendingRemoval = { targets, migration: false };
  elements.dialogTitle.textContent = `移除 ${names}`;
  elements.dialogCopy.textContent = cascaded.length
    ? `移除 Python 会同时移除依赖它的 ${cascaded.map((id) => runtimeNames[id]).join("、")}。`
    : `将移除本应用受管的 ${names} 文件。`;
  elements.confirmRemove.textContent = "确认移除";
  elements.dialog.showModal();
}

function openLegacyMigration() {
  pendingRemoval = { targets: ["legacy"], migration: true };
  elements.dialogTitle.textContent = "迁移旧版共享环境";
  elements.dialogCopy.textContent = "将移除旧版共享的 Jupyter 与 Stata CLI 环境。之后可分别重新安装它们。";
  elements.confirmRemove.textContent = "确认迁移";
  elements.dialog.showModal();
}

function onlinePackageVersion(result) {
  if (result.runtime !== "jupyter") return result.availableVersion;
  return result.packages.map((item) => `${item.name} ${item.version}`).join(" · ");
}

function onlineConfirmationLabel(result) {
  const runtime = currentStatus?.runtimes?.[result.runtime];
  if (!runtime?.installed || runtime.source === "local") return "确认安装";
  if (result.updateAvailable) return "确认更新";
  return "确认按此版本安装";
}

function openOnlineConfirmation(result) {
  const runtime = currentStatus?.runtimes?.[result.runtime];
  if (!runtime) return;
  const action = !runtime.installed || runtime.source === "local"
    ? "安装"
    : result.updateAvailable ? "更新" : "重新安装";
  pendingOnline = result;
  elements.onlineDialogTitle.textContent = `确认${action} ${runtimeNames[result.runtime]}`;
  elements.onlineCurrentVersion.textContent = result.currentVersion || "未安装";
  elements.onlineAvailableVersion.textContent = onlinePackageVersion(result);
  elements.onlineDialogCopy.textContent = result.updateAvailable
    ? `已发现官方当前稳定版本。确认后将${action}；检查本身没有修改环境。`
    : `已读取官方当前稳定版本。确认后将按此版本安装；检查本身没有修改环境。`;
  elements.confirmOnline.textContent = onlineConfirmationLabel(result);
  elements.onlineDialog.showModal();
}

function installOnline(result) {
  if (result.runtime === "python") return api.installPython({ channel: "latest", expectedVersion: result.availableVersion });
  if (result.runtime === "jupyter") return api.installJupyter({ channel: "latest", expectedPackages: result.packages });
  return api.installR({ channel: "latest", expectedVersion: result.availableVersion });
}

function startInstallation(id, button) {
  if (id === "stata" || channels[id] !== "latest") {
    const task = id === "python"
      ? () => api.installPython(installOptions(id))
      : id === "jupyter"
        ? () => api.installJupyter(installOptions(id))
        : id === "r"
          ? () => api.installR(installOptions(id))
          : () => api.installStataCli();
    return action(button, task, id === "stata" ? "正在安装…" : "正在处理…").then((result) => {
      if (result) offerPathSync(result);
      return result;
    });
  }
  return action(button, () => api.checkLatest({ runtime: id }), "正在检查…", { refreshAfter: false })
    .then((result) => {
      if (result) openOnlineConfirmation(result);
      return result;
    });
}

if (!api) {
  showError(new Error("应用桥接未加载。请关闭后重新启动此版本的安装器。"));
} else {
  document.querySelectorAll(".channel").forEach((button) => {
    button.addEventListener("click", () => selectChannel(button.dataset.runtime, button.dataset.channel));
  });
  document.querySelector("#install-python").addEventListener("click", (event) => startInstallation("python", event.currentTarget));
  document.querySelector("#install-jupyter").addEventListener("click", (event) => startInstallation("jupyter", event.currentTarget));
  document.querySelector("#install-r").addEventListener("click", (event) => startInstallation("r", event.currentTarget));
  document.querySelector("#install-stata-cli").addEventListener("click", (event) => startInstallation("stata", event.currentTarget));
  document.querySelector("#remove-python").addEventListener("click", () => openRemoval("python"));
  document.querySelector("#remove-jupyter").addEventListener("click", () => openRemoval("jupyter"));
  document.querySelector("#remove-r").addEventListener("click", () => openRemoval("r"));
  document.querySelector("#remove-stata").addEventListener("click", () => openRemoval("stata"));
  document.querySelector("#migrate-legacy").addEventListener("click", openLegacyMigration);
  elements.confirmRemove.addEventListener("click", async (event) => {
    event.preventDefault();
    if (!pendingRemoval) return;
    const pending = pendingRemoval;
    const succeeded = await action(event.currentTarget, () => pending.migration ? api.migrateLegacy() : api.removeManaged({ targets: pending.targets }), pending.migration ? "正在迁移…" : "正在移除…");
    if (succeeded) {
      elements.dialog.close();
      pendingRemoval = null;
    }
  });
  elements.confirmOnline.addEventListener("click", async (event) => {
    event.preventDefault();
    if (!pendingOnline) return;
    const pending = pendingOnline;
    const succeeded = await action(event.currentTarget, () => installOnline(pending), "正在安装…");
    if (succeeded) {
      elements.onlineDialog.close();
      pendingOnline = null;
      offerPathSync(succeeded);
    }
  });
  elements.confirmPathSync.addEventListener("click", async (event) => {
    event.preventDefault();
    const succeeded = await action(event.currentTarget, () => api.syncCommandPaths(), "正在同步…");
    if (succeeded) elements.pathSyncDialog.close();
  });
  elements.onlineDialog.addEventListener("close", () => { pendingOnline = null; });
  elements.toggleStataSettings.addEventListener("click", () => {
    const isHidden = elements.stataSettings.hidden;
    elements.stataSettings.hidden = !isHidden;
    elements.toggleStataSettings.setAttribute("aria-expanded", String(isHidden));
    elements.toggleStataSettings.textContent = isHidden ? "收起 Stata 设置" : "选择 Stata";
  });
  document.querySelector("#pick-stata-executable").addEventListener("click", (event) => action(event.currentTarget, async () => {
    const selected = await api.pickStataExecutable();
    if (selected) elements.stataExecutable.value = selected;
  }, "正在打开…", { refreshAfter: false }));
  document.querySelector("#save-stata-executable").addEventListener("click", (event) => action(event.currentTarget, () => api.setStataExecutable(elements.stataExecutable.value), "正在保存…"));
  document.querySelector("#open-folder").addEventListener("click", (event) => action(event.currentTarget, () => api.openFolder(), "正在打开…", { refreshAfter: false }));
  elements.syncCommandPaths.addEventListener("click", (event) => action(event.currentTarget, () => api.syncCommandPaths(), "正在同步…"));
  elements.copyAgentPrompt.addEventListener("click", async (event) => {
    const copied = await action(event.currentTarget, () => api.copyAgentPrompt(), "正在复制…", { refreshAfter: false });
    if (copied) log(`AI Agent 提示词已复制到剪贴板：${copied.file}\n`);
  });
  elements.openAgentPrompt.addEventListener("click", (event) => action(event.currentTarget, () => api.openAgentPrompt(), "正在打开…", { refreshAfter: false }));
  api.onLog(log);
  api.onProgress((update) => {
    setProgress(update.runtime, update.message);
    const row = document.querySelector(`#${update.runtime}-row`);
    row?.classList.toggle("busy", !["complete", "failed"].includes(update.phase));
  });
  elements.logPanel.addEventListener("toggle", updateLogToggleHint);
  updateLogToggleHint();
  refresh().catch(showError);
}
