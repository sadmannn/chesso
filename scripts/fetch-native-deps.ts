import { existsSync, mkdirSync, rmSync, readdirSync, copyFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const VENDOR = join(ROOT, "vendor");
const SF_DIR = join(VENDOR, "stockfish");
const WV_DIR = join(VENDOR, "webview2");

const SF_URL =
  "https://github.com/official-stockfish/Stockfish/releases/download/sf_19/stockfish-windows-x86-64-universal.zip";

function ensureDir(dir: string) {
  mkdirSync(dir, { recursive: true });
}

async function downloadFile(url: string, dest: string, label: string) {
  console.log(`Downloading ${label}...`);
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok) {
    throw new Error(`Failed to download ${label}: HTTP ${res.status} ${res.statusText}`);
  }
  const buf = await res.arrayBuffer();
  await Bun.write(dest, buf);
  console.log(`Saved ${label} (${(buf.byteLength / 1024 / 1024).toFixed(2)} MB)`);
}

function unzipWithPowerShell(zipPath: string, destDir: string) {
  ensureDir(destDir);
  const proc = Bun.spawnSync(
    [
      "powershell",
      "-NoProfile",
      "-Command",
      `Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory('${zipPath.replace(/'/g, "''")}', '${destDir.replace(/'/g, "''")}')`,
    ],
    { stdout: "inherit", stderr: "inherit" }
  );
  if (proc.exitCode !== 0) {
    throw new Error(`Failed to extract ${zipPath}`);
  }
}

function findFileRecursive(dir: string, predicate: (name: string, fullPath: string) => boolean): string | null {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      const found = findFileRecursive(full, predicate);
      if (found) return found;
    } else if (predicate(entry, full)) {
      return full;
    }
  }
  return null;
}

async function fetchStockfish() {
  const targetExe = join(SF_DIR, "stockfish.exe");
  if (existsSync(targetExe)) {
    console.log(`Stockfish 19 already cached at ${targetExe}`);
    return;
  }

  ensureDir(SF_DIR);
  const zipPath = join(SF_DIR, "stockfish-19.zip");
  const extractDir = join(SF_DIR, "_extract");
  if (existsSync(extractDir)) rmSync(extractDir, { recursive: true, force: true });

  await downloadFile(SF_URL, zipPath, "Stockfish 19 Universal (Windows x64)");
  unzipWithPowerShell(zipPath, extractDir);

  const exePath = findFileRecursive(extractDir, (name) => name.toLowerCase().endsWith(".exe"));
  if (!exePath) {
    throw new Error("Could not find Stockfish .exe inside extracted archive.");
  }

  copyFileSync(exePath, targetExe);
  rmSync(zipPath, { force: true });
  rmSync(extractDir, { recursive: true, force: true });
  const sizeMB = (statSync(targetExe).size / 1024 / 1024).toFixed(2);
  console.log(`Stockfish 19 ready: ${targetExe} (${sizeMB} MB)`);
}

async function fetchWebView2() {
  const coreDll = join(WV_DIR, "Microsoft.Web.WebView2.Core.dll");
  const winFormsDll = join(WV_DIR, "Microsoft.Web.WebView2.WinForms.dll");
  const loaderDll = join(WV_DIR, "WebView2Loader.dll");

  if (existsSync(coreDll) && existsSync(winFormsDll) && existsSync(loaderDll)) {
    console.log(`WebView2 DLLs already cached at ${WV_DIR}`);
    return;
  }

  ensureDir(WV_DIR);
  const indexRes = await fetch("https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/index.json");
  if (!indexRes.ok) throw new Error(`NuGet index fetch failed: ${indexRes.status}`);
  const indexData = (await indexRes.json()) as { versions: string[] };
  const stableVersions = indexData.versions.filter((v) => !v.includes("-"));
  const version = stableVersions[stableVersions.length - 1];
  console.log(`Resolved Microsoft.Web.WebView2 v${version}`);

  const nupkgUrl = `https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/${version}/microsoft.web.webview2.${version}.nupkg`;
  const zipPath = join(WV_DIR, "webview2.zip");
  const extractDir = join(WV_DIR, "_extract");
  if (existsSync(extractDir)) rmSync(extractDir, { recursive: true, force: true });

  await downloadFile(nupkgUrl, zipPath, `Microsoft.Web.WebView2 ${version}`);
  unzipWithPowerShell(zipPath, extractDir);

  // Locate net45 or net462 managed DLLs compatible with .NET Framework 4.x csc.exe
  const managedRoot = join(extractDir, "lib");
  const tfm = existsSync(join(managedRoot, "net462"))
    ? "net462"
    : existsSync(join(managedRoot, "net45"))
      ? "net45"
      : readdirSync(managedRoot).find((d) => d.startsWith("net4"));

  if (!tfm) {
    throw new Error(`No .NET Framework lib folder found in WebView2 package: ${readdirSync(managedRoot).join(", ")}`);
  }

  copyFileSync(join(managedRoot, tfm, "Microsoft.Web.WebView2.Core.dll"), coreDll);
  copyFileSync(join(managedRoot, tfm, "Microsoft.Web.WebView2.WinForms.dll"), winFormsDll);
  copyFileSync(join(extractDir, "runtimes", "win-x64", "native", "WebView2Loader.dll"), loaderDll);

  rmSync(zipPath, { force: true });
  rmSync(extractDir, { recursive: true, force: true });
  console.log(`WebView2 DLLs ready (${tfm}, win-x64): ${WV_DIR}`);
}

await Promise.all([fetchStockfish(), fetchWebView2()]);
console.log("All native dependencies fetched successfully.");
