const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("runtimeProvisioner", {
  status: () => ipcRenderer.invoke("runtime:status"),
  installPython: (options) => ipcRenderer.invoke("runtime:install-python", options),
  installJupyter: (options) => ipcRenderer.invoke("runtime:install-jupyter", options),
  installR: (options) => ipcRenderer.invoke("runtime:install-r", options),
  installStataCli: () => ipcRenderer.invoke("runtime:install-stata-cli"),
  checkLatest: (options) => ipcRenderer.invoke("runtime:check-latest", options),
  validateStata: () => ipcRenderer.invoke("runtime:validate-stata"),
  removeManaged: (options) => ipcRenderer.invoke("runtime:remove-managed", options),
  migrateLegacy: () => ipcRenderer.invoke("runtime:migrate-legacy"),
  pickStataExecutable: () => ipcRenderer.invoke("runtime:pick-stata-executable"),
  setStataExecutable: (executablePath) => ipcRenderer.invoke("runtime:set-stata-executable", executablePath),
  openFolder: () => ipcRenderer.invoke("runtime:open-folder"),
  syncCommandPaths: () => ipcRenderer.invoke("runtime:sync-command-paths"),
  copyAgentPrompt: () => ipcRenderer.invoke("runtime:copy-agent-prompt"),
  openAgentPrompt: () => ipcRenderer.invoke("runtime:open-agent-prompt"),
  onLog: (listener) => {
    const handler = (_event, line) => listener(line);
    ipcRenderer.on("installer:log", handler);
    return () => ipcRenderer.removeListener("installer:log", handler);
  },
  onProgress: (listener) => {
    const handler = (_event, update) => listener(update);
    ipcRenderer.on("installer:progress", handler);
    return () => ipcRenderer.removeListener("installer:progress", handler);
  }
});
