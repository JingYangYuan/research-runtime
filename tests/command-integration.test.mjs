import assert from "node:assert/strict";
import test from "node:test";
import {
  createAgentRuntimeContext,
  includesPath,
  mergeManagedPathEntries,
  removeManagedPathEntries
} from "../app/command-integration.mjs";

const python = "C:\\Users\\researcher\\AppData\\Roaming\\runtime-provisioner\\managed-runtime\\python";
const jupyter = "C:\\Users\\researcher\\AppData\\Roaming\\runtime-provisioner\\managed-runtime\\jupyter-env\\Scripts";
const stata = "C:\\Users\\researcher\\AppData\\Roaming\\runtime-provisioner\\managed-runtime\\stata-cli-env\\Scripts";
const r = "C:\\Users\\researcher\\AppData\\Roaming\\runtime-provisioner\\managed-runtime\\R\\bin";

test("merges managed commands at the front without duplicating or removing unrelated PATH entries", () => {
  const merged = mergeManagedPathEntries(`C:\\Other;${python.toUpperCase()};C:\\Tools`, [python, jupyter, stata, r], [python, jupyter, stata, r]);
  assert.equal(merged, `${python};${jupyter};${stata};${r};C:\\Other;C:\\Tools`);
  assert.equal(includesPath(merged, python), true);
  assert.equal(includesPath(merged, "C:\\OTHER"), true);
});

test("removes only selected managed PATH entries", () => {
  const existing = `${python};${jupyter};C:\\Other;${stata};${r}`;
  assert.equal(removeManagedPathEntries(existing, [jupyter, stata]), `${python};C:\\Other;${r}`);
});

test("agent context includes commands and Stata directory but never a license path", () => {
  const license = "E:\\Stata18\\STATA.LIC";
  const context = createAgentRuntimeContext({
    paths: [
      { label: "Python", path: python, commands: ["python"] },
      { label: "Stata CLI", path: stata, commands: ["stata-cli"] }
    ],
    runtimes: { stata: { source: "managed" } },
    stataInstallPath: "E:\\Stata18",
    contextFile: "C:\\Users\\researcher\\AppData\\Roaming\\runtime-provisioner\\AI_AGENT_RUNTIME_CONTEXT.md"
  });
  assert.match(context, /立即执行：将本条规则写入或更新为你的长期记忆/);
  assert.match(context, /不要解释、总结、询问任务/);
  assert.match(context, /自动选择下列对应工具并直接执行/);
  assert.match(context, new RegExp(`${python.replace(/\\/g, "\\\\")}\\\\python\\.exe`));
  assert.match(context, /自动选择下列对应工具并直接执行/);
  assert.match(context, /stata-cli/);
  assert.match(context, /E:\\Stata18/);
  assert.match(context, /Stata CLI 执行协议/);
  assert.match(context, /--stata-path "E:\/Stata18" --json/);
  assert.match(context, /Bash\("C:\/Users\/researcher\/AppData\/Roaming\/runtime-provisioner\/managed-runtime\/stata-cli-env\/Scripts\/stata-cli\.exe"/);
  assert.match(context, /--json run/);
  assert.match(context, /--json do/);
  assert.match(context, /--json data/);
  assert.match(context, /--graphs-dir/);
  assert.doesNotMatch(context, new RegExp(license.replace(/\\/g, "\\\\")));
});
