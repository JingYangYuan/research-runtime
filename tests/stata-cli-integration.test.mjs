import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import test from "node:test";

const enabled = process.env.STATA_CLI_INTEGRATION === "1";
const cli = process.env.STATA_CLI_BINARY;
const stataPath = process.env.STATA_PATH;

function invoke(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(cli, args, { env, windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += String(chunk); });
    child.stderr.on("data", (chunk) => { stderr += String(chunk); });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

function json(result) {
  assert.equal(result.stderr, "", result.stderr);
  return JSON.parse(result.stdout);
}

test("patched stata-cli preserves only documented batch state", { skip: !enabled }, async () => {
  assert.ok(cli, "Set STATA_CLI_BINARY to the patched stata-cli executable.");
  assert.ok(stataPath, "Set STATA_PATH to the licensed Stata executable.");
  const home = await mkdtemp(path.join(os.tmpdir(), "stata-cli-integration-"));
  const env = { ...process.env, USERPROFILE: home, HOME: home };
  const shared = ["--stata-path", stataPath, "--no-daemon", "--json", "--session", "integration"];
  try {
    const estimated = await invoke([...shared, "run", "sysuse auto, clear\nregress price mpg"], env);
    assert.equal(estimated.code, 0, estimated.stderr);
    assert.equal(json(estimated).success, true);

    const data = json(await invoke([...shared, "data", "--rows", "2"], env));
    assert.equal(data.status, "success");
    assert.equal(data.rows, 2);
    assert.equal(data.total_rows, 74);

    const variables = json(await invoke([...shared, "vars", "foreign"], env));
    assert.equal(variables.status, "success");
    assert.deepEqual(variables.variables[0], {
      name: "foreign", type: "byte", format: "%8.0g", label: "Car origin", value_label: "origin", is_string: false
    });

    const labels = json(await invoke([...shared, "labels", "--var", "foreign"], env));
    assert.deepEqual(labels.labels, { 0: "Domestic", 1: "Foreign" });

    const returned = json(await invoke([...shared, "return", "e"], env));
    assert.equal(returned.results.cmd, "regress");
    const matrix = json(await invoke([...shared, "matrix", "e(b)"], env));
    assert.deepEqual(matrix.col_names, ["mpg", "_cons"]);

    const failed = await invoke([...shared, "run", "clear\nset obs 1\ngen should_not_commit = 1\nnot_a_stata_command"], env);
    assert.equal(failed.code, 1);
    assert.equal(json(failed).success, false);
    const rolledBack = json(await invoke([...shared, "vars", "should_not_commit", "foreign"], env));
    assert.equal(rolledBack.n_obs, 74);
    assert.deepEqual(rolledBack.variables.map((item) => item.name), ["foreign"]);

    const unsupported = await invoke([...shared, "return", "r"], env);
    assert.equal(unsupported.code, 1);
    assert.equal(json(unsupported).status, "error");

    const daemonSession = "integration-daemon";
    const started = await invoke(["--stata-path", stataPath, "--session", daemonSession, "daemon", "start", "--idle-timeout", "15"], env);
    assert.equal(started.code, 0, started.stderr);
    const status = await invoke(["--session", daemonSession, "daemon", "status"], env);
    assert.equal(status.code, 0, status.stderr);
    assert.match(status.stdout, /running/);
    const stopped = await invoke(["--session", daemonSession, "daemon", "stop"], env);
    assert.equal(stopped.code, 0, stopped.stderr);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
