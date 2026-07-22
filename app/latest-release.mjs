const PYTHON_INDEX_URL = "https://www.python.org/ftp/python/";
const CRAN_WINDOWS_URL = "https://cran.r-project.org/bin/windows/base/";
const CRAN_MAC_BASE_URL = "https://cran.r-project.org/bin/macosx";
const PYPI_JSON_URL = "https://pypi.org/pypi/";
const JUPYTER_PACKAGES = ["jupyterlab", "notebook", "ipykernel"];

function compareVersions(left, right) {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (a[index] || 0) - (b[index] || 0);
    if (difference) return difference;
  }
  return 0;
}

function newestVersion(versions, sourceName) {
  const candidates = [...new Set(versions)].filter((value) => /^\d+\.\d+\.\d+$/.test(value));
  if (!candidates.length) throw new Error(`Could not find a current stable ${sourceName} release from its official source.`);
  return candidates.sort(compareVersions).at(-1);
}

export function parsePythonVersions(page) {
  return [...String(page).matchAll(/href=["'](\d+\.\d+\.\d+)\/["']/g)].map((match) => match[1]);
}

export function parseRVersions(page, platform, arch) {
  const expression = platform === "win32"
    ? /R-(\d+\.\d+\.\d+)-win\.exe/g
    : arch === "arm64"
      ? /R-(\d+\.\d+\.\d+)-arm64\.pkg/g
      : /R-(\d+\.\d+\.\d+)-x86_64\.pkg/g;
  return [...String(page).matchAll(expression)].map((match) => match[1]);
}

async function getText(url, fetchImpl) {
  const response = await fetchImpl(url, { redirect: "follow" });
  if (!response.ok) throw new Error(`Official release lookup failed (${response.status}): ${url}`);
  return response.text();
}

async function getJson(url, fetchImpl) {
  const response = await fetchImpl(url, { redirect: "follow" });
  if (!response.ok) throw new Error(`Official release lookup failed (${response.status}): ${url}`);
  return response.json();
}

export async function resolveLatestPython({ platform, fetchImpl = globalThis.fetch }) {
  if (!fetchImpl) throw new Error("This version of the application does not provide a network client.");
  const version = newestVersion(parsePythonVersions(await getText(PYTHON_INDEX_URL, fetchImpl)), "Python");
  const filename = platform === "win32"
    ? `python-${version}-amd64.exe`
    : `python-${version}-macos11.pkg`;
  return {
    name: "Python",
    version,
    url: `${PYTHON_INDEX_URL}${version}/${filename}`,
    filename
  };
}

export async function resolveLatestR({ platform, arch, fetchImpl = globalThis.fetch }) {
  if (!fetchImpl) throw new Error("This version of the application does not provide a network client.");
  if (platform === "win32") {
    const version = newestVersion(parseRVersions(await getText(CRAN_WINDOWS_URL, fetchImpl), platform, arch), "R");
    return {
      name: "R",
      version,
      url: `${CRAN_WINDOWS_URL}R-${version}-win.exe`,
      filename: `R-${version}-win.exe`
    };
  }
  const flavor = arch === "arm64" ? "big-sur-arm64" : "big-sur-x86_64";
  const directory = `${CRAN_MAC_BASE_URL}/${flavor}/base/`;
  const version = newestVersion(parseRVersions(await getText(directory, fetchImpl), platform, arch), "R");
  const suffix = arch === "arm64" ? "arm64" : "x86_64";
  return {
    name: "R",
    version,
    url: `${directory}R-${version}-${suffix}.pkg`,
    filename: `R-${version}-${suffix}.pkg`
  };
}

export async function resolveLatestJupyter({ fetchImpl = globalThis.fetch }) {
  if (!fetchImpl) throw new Error("This version of the application does not provide a network client.");
  const packages = await Promise.all(JUPYTER_PACKAGES.map(async (name) => {
    const result = await getJson(`${PYPI_JSON_URL}${name}/json`, fetchImpl);
    const version = result?.info?.version;
    if (!/^\d+(?:\.\d+)+$/.test(version || "")) throw new Error(`Could not find a current stable ${name} release from PyPI.`);
    return { name, version };
  }));
  return { name: "Jupyter", packages };
}

export function assertOfficialHttps(url) {
  const parsed = new URL(url);
  const allowedHosts = new Set(["www.python.org", "python.org", "cran.r-project.org", "pypi.org"]);
  if (parsed.protocol !== "https:" || !allowedHosts.has(parsed.hostname)) {
    throw new Error("Latest runtime downloads must come from Python.org, CRAN, or PyPI over HTTPS.");
  }
  return parsed;
}
