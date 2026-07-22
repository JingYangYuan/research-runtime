import { app, BrowserWindow, clipboard, dialog, ipcMain, shell } from "electron";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { InstallerService } from "./installer-service.mjs";

const appDir = path.dirname(fileURLToPath(import.meta.url));
let windowRef;
let installer;

function broadcastLog(message) {
  windowRef?.webContents.send("installer:log", message);
}

function broadcastProgress(update) {
  windowRef?.webContents.send("installer:progress", update);
}

function createWindow() {
  windowRef = new BrowserWindow({
    width: 980,
    height: 760,
    minWidth: 780,
    minHeight: 620,
    webPreferences: {
      // Sandboxed preload scripts must use CommonJS. ESM imports prevent the
      // bridge from loading and leave the renderer without any click handlers.
      preload: path.join(appDir, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  windowRef.loadFile(path.join(appDir, "renderer", "index.html"));
}

app.whenReady().then(() => {
  installer = new InstallerService({
    appData: app.getPath("userData"),
    resourcesPath: app.isPackaged ? process.resourcesPath : null,
    platform: process.platform,
    arch: process.arch,
    emitLog: broadcastLog,
    emitProgress: broadcastProgress
  });
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

ipcMain.handle("runtime:status", () => installer.status());
ipcMain.handle("runtime:install-python", (_event, options) => installer.installPython(options));
ipcMain.handle("runtime:install-jupyter", (_event, options) => installer.installJupyter(options));
ipcMain.handle("runtime:install-r", (_event, options) => installer.installR(options));
ipcMain.handle("runtime:install-stata-cli", () => installer.installStataCli());
ipcMain.handle("runtime:check-latest", (_event, options) => installer.checkLatest(options?.runtime));
ipcMain.handle("runtime:validate-stata", () => installer.validateStata());
ipcMain.handle("runtime:remove-managed", (_event, options) => installer.removeManagedRuntimes(options));
ipcMain.handle("runtime:migrate-legacy", () => installer.migrateLegacyEnvironment());
ipcMain.handle("runtime:open-folder", () => installer.openManagedFolder(shell));
ipcMain.handle("runtime:sync-command-paths", () => installer.syncCommandPaths());
ipcMain.handle("runtime:copy-agent-prompt", async () => {
  const prompt = await installer.agentPrompt();
  clipboard.writeText(prompt.text);
  return { file: prompt.file };
});
ipcMain.handle("runtime:open-agent-prompt", () => installer.openAgentContext(shell));
ipcMain.handle("runtime:pick-stata-install", async (event) => {
  const parent = BrowserWindow.fromWebContents(event.sender) || windowRef;
  const result = await dialog.showOpenDialog(parent, { properties: ["openDirectory"] });
  return result.canceled ? "" : result.filePaths[0];
});
ipcMain.handle("runtime:pick-stata-license", async (event) => {
  const parent = BrowserWindow.fromWebContents(event.sender) || windowRef;
  const result = await dialog.showOpenDialog(parent, {
    properties: ["openFile"],
    filters: [{ name: "Stata license files", extensions: ["lic", "txt"] }, { name: "All files", extensions: ["*"] }]
  });
  return result.canceled ? "" : result.filePaths[0];
});
ipcMain.handle("runtime:set-stata-paths", (_event, paths) => installer.setStataPaths(paths));

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
