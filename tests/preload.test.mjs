import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";

test("sandbox-compatible preload exposes the runtime bridge", async () => {
  const source = await readFile(path.join(process.cwd(), "app", "preload.cjs"), "utf8");
  const invocations = [];
  const listeners = new Map();
  let bridge;
  vm.runInNewContext(source, {
    require: (name) => {
      assert.equal(name, "electron");
      return {
        contextBridge: { exposeInMainWorld: (_name, value) => { bridge = value; } },
        ipcRenderer: {
          invoke: (channel, value) => { invocations.push([channel, value]); return Promise.resolve(); },
          on: (channel, listener) => listeners.set(channel, listener),
          removeListener: (channel) => listeners.delete(channel)
        }
      };
    }
  });
  assert.equal(typeof bridge.installPython, "function");
  assert.equal(typeof bridge.installJupyter, "function");
  assert.equal(typeof bridge.removeManaged, "function");
  assert.equal(typeof bridge.migrateLegacy, "function");
  assert.equal(typeof bridge.syncCommandPaths, "function");
  assert.equal(typeof bridge.copyAgentPrompt, "function");
  await bridge.installPython({ channel: "latest" });
  await bridge.installJupyter({ channel: "bundled" });
  await bridge.checkLatest({ runtime: "r" });
  await bridge.removeManaged({ targets: ["jupyter"] });
  await bridge.pickStataExecutable();
  await bridge.setStataExecutable("C:\\Stata18\\Stata18.exe");
  await bridge.syncCommandPaths();
  await bridge.copyAgentPrompt();
  assert.deepEqual(invocations, [
    ["runtime:install-python", { channel: "latest" }],
    ["runtime:install-jupyter", { channel: "bundled" }],
    ["runtime:check-latest", { runtime: "r" }],
    ["runtime:remove-managed", { targets: ["jupyter"] }],
    ["runtime:pick-stata-executable", undefined],
    ["runtime:set-stata-executable", "C:\\Stata18\\Stata18.exe"],
    ["runtime:sync-command-paths", undefined],
    ["runtime:copy-agent-prompt", undefined]
  ]);
  const unsubscribe = bridge.onProgress(() => {});
  assert.equal(listeners.has("installer:progress"), true);
  unsubscribe();
  assert.equal(listeners.has("installer:progress"), false);
});
