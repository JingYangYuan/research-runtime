import assert from "node:assert/strict";
import test from "node:test";
import { assertOfficialHttps, parsePythonVersions, parseRVersions, resolveLatestJupyter, resolveLatestPython, resolveLatestR } from "../app/latest-release.mjs";

function response(body, url) {
  return {
    ok: true,
    text: async () => typeof body === "string" ? body : JSON.stringify(body),
    json: async () => body,
    url
  };
}

test("parses and chooses the newest stable Python release", async () => {
  const page = '<a href="3.12.10/">3.12.10</a><a href="3.13.2/">3.13.2</a><a href="3.13.0rc1/">rc</a>';
  assert.deepEqual(parsePythonVersions(page), ["3.12.10", "3.13.2"]);
  const release = await resolveLatestPython({ platform: "win32", fetchImpl: async (url) => response(page, url) });
  assert.equal(release.version, "3.13.2");
  assert.equal(release.url, "https://www.python.org/ftp/python/3.13.2/python-3.13.2-amd64.exe");
});

test("selects platform-specific current R packages", async () => {
  const windows = '<a href="R-4.5.3-win.exe">4.5.3</a><a href="R-4.6.0-win.exe">4.6.0</a>';
  const mac = '<a href="R-4.6.0-arm64.pkg">4.6.0</a><a href="R-4.5.3-arm64.pkg">4.5.3</a>';
  assert.deepEqual(parseRVersions(windows, "win32", "x64"), ["4.5.3", "4.6.0"]);
  const winRelease = await resolveLatestR({ platform: "win32", arch: "x64", fetchImpl: async (url) => response(windows, url) });
  const macRelease = await resolveLatestR({ platform: "darwin", arch: "arm64", fetchImpl: async (url) => response(mac, url) });
  assert.equal(winRelease.version, "4.6.0");
  assert.equal(macRelease.url, "https://cran.r-project.org/bin/macosx/big-sur-arm64/base/R-4.6.0-arm64.pkg");
});

test("reads the official current versions for each Jupyter package", async () => {
  const versions = { jupyterlab: "4.7.0", notebook: "7.7.0", ipykernel: "7.4.0" };
  const release = await resolveLatestJupyter({
    fetchImpl: async (url) => {
      const name = url.match(/pypi\/([^/]+)\/json$/)?.[1];
      return response({ info: { version: versions[name] } }, url);
    }
  });
  assert.deepEqual(release, {
    name: "Jupyter",
    packages: [
      { name: "jupyterlab", version: "4.7.0" },
      { name: "notebook", version: "7.7.0" },
      { name: "ipykernel", version: "7.4.0" }
    ]
  });
});

test("rejects non-official or non-HTTPS download URLs", () => {
  assert.throws(() => assertOfficialHttps("http://cran.r-project.org/R.exe"), /HTTPS/);
  assert.throws(() => assertOfficialHttps("https://example.test/R.exe"), /Python.org, CRAN, or PyPI/);
  assert.equal(assertOfficialHttps("https://www.python.org/ftp/python/3.13.2/python.exe").hostname, "www.python.org");
  assert.equal(assertOfficialHttps("https://pypi.org/pypi/jupyterlab/json").hostname, "pypi.org");
});
