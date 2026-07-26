import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

const root = path.resolve(import.meta.dirname, "..");
const patch = path.join(root, "patches", "stata-cli-batch.patch");

test("patched stata-cli batch engine excludes PyStata extension imports", async () => {
  const content = await readFile(patch, "utf8");
  const enginePatch = content.slice(content.indexOf("diff --git a/src/stata_cli/engine.py"));
  assert.match(enginePatch, /^\+.*batch-mode execution.*transactional disk-backed state\./mi);
  assert.doesNotMatch(enginePatch, /^\+.*\b(?:pystata|sfi|stata_plugin)\b/m);
});

test("patched stata-cli uses native macOS batch invocation", async () => {
  const content = await readFile(patch, "utf8");
  assert.match(content, /\[self\.executable, "-b", "do", do_file\]/);
  assert.match(content, /f"Stata\{suffix\}\.app\/Contents\/MacOS\/stata-\{item\}"/);
  assert.match(content, /cwd=directory/);
  assert.match(content, /root\.suffix\.lower\(\) == "\.app"/);
});

test("patched stata-cli resolves versioned Windows Stata executables", async () => {
  const content = await readFile(patch, "utf8");
  assert.match(content, /root\.glob\("Stata\*\.exe"\)/);
});

test("patched stata-cli commits batch session state transactionally", async () => {
  const content = await readFile(patch, "utf8");
  assert.match(content, /version = "0\.5\.2\.post6"/);
  assert.match(content, /class StataEngine/);
  assert.match(content, /def _session_lock/);
  assert.match(content, /self\.estimate_file/);
  assert.match(content, /def _commit_state/);
  assert.match(content, /os\.replace\(estimate_stage, self\.estimate_file\)/);
  assert.match(content, /return self\._execute\(join_line_continuations\(code\), timeout, commit=True\)/);
});

test("patched stata-cli exposes only durable batch queries and fixes Windows daemon liveness", async () => {
  const content = await readFile(patch, "utf8");
  assert.match(content, /def get_matrix\(self, name: str, timeout: float = 600\.0\)/);
  assert.match(content, /_ESTIMATE_MATRIX/);
  assert.match(content, /def get_labels/);
  assert.match(content, /def _process_is_running/);
  assert.match(content, /GetExitCodeProcess/);
  assert.match(content, /sock\.bind\(\("127\.0\.0\.1", 0\)\)/);
  assert.match(content, /def _print_response\(response: dict\)/);
  assert.doesNotMatch(content, /requires an active batch daemon session/);
});
