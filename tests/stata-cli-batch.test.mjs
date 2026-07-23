import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

const root = path.resolve(import.meta.dirname, "..");
const patch = path.join(root, "patches", "stata-cli-batch.patch");

test("patched stata-cli batch engine excludes PyStata extension imports", async () => {
  const content = await readFile(patch, "utf8");
  const enginePatch = content.slice(content.indexOf("diff --git a/src/stata_cli/engine.py"));
  assert.match(enginePatch, /^\+.*Batch-mode Stata engine\./m);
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
