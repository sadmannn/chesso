import { existsSync, mkdirSync, copyFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const HOST_DIR = join(ROOT, "host");
const CACHE_DIR = join(ROOT, ".build-cache");
const VENDOR = join(ROOT, "vendor");
const DIST = join(ROOT, "dist");

const CSC_PATH = "C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe";

/**
 * Generates a crisp 32x32 32-bit BGRA Windows .ico file with a dark-emerald
 * rounded tile and minimalist chess crown/board emblem (zero external tools).
 */
function generateChessoIcon(destPath: string): void {
  const w = 32;
  const h = 32;
  const pixels = new Uint8Array(w * h * 4); // BGRA bottom-up for ICO DIB

  const setPx = (x: number, y: number, r: number, g: number, b: number, a: number) => {
    if (x < 0 || x >= w || y < 0 || y >= h) return;
    const row = h - 1 - y; // bottom-up
    const idx = (row * w + x) * 4;
    pixels[idx] = b;
    pixels[idx + 1] = g;
    pixels[idx + 2] = r;
    pixels[idx + 3] = a;
  };

  // Rounded emerald-gradient badge
  const rad = 6;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = Math.max(rad - x, 0, x - (w - 1 - rad));
      const dy = Math.max(rad - y, 0, y - (h - 1 - rad));
      const dist = Math.hypot(dx, dy);
      if (dist <= rad + 0.4) {
        const t = (x + y) / (w + h);
        const r = Math.round(16 * (1 - t) + 6 * t);
        const g = Math.round(185 * (1 - t) + 120 * t);
        const b = Math.round(129 * (1 - t) + 87 * t);
        const alpha = dist > rad - 0.5 ? Math.round(255 * Math.max(0, rad + 0.4 - dist)) : 255;
        setPx(x, y, r, g, b, alpha);
      }
    }
  }

  // Crisp minimalist white Rook/Crown chess emblem inside
  const drawRect = (x0: number, y0: number, x1: number, y1: number) => {
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        setPx(x, y, 248, 250, 252, 255);
      }
    }
  };
  // Battlements (3 crenellations)
  drawRect(9, 7, 11, 11);
  drawRect(14, 7, 17, 11);
  drawRect(20, 7, 22, 11);
  // Head bar
  drawRect(9, 11, 22, 13);
  // Neck & Tower body
  drawRect(11, 14, 20, 21);
  // Base pedestal
  drawRect(9, 22, 22, 24);
  drawRect(8, 25, 23, 26);

  const andMaskSize = (w / 8) * h; // 4 bytes/row * 32 = 128 bytes
  const bmpHeaderSize = 40;
  const imageSize = bmpHeaderSize + pixels.length + andMaskSize;

  const buf = new ArrayBuffer(6 + 16 + imageSize);
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);

  // ICONDIR (6 bytes)
  view.setUint16(0, 0, true); // reserved
  view.setUint16(2, 1, true); // type = ICO
  view.setUint16(4, 1, true); // count = 1

  // ICONDIRENTRY (16 bytes)
  view.setUint8(6, w);
  view.setUint8(7, h);
  view.setUint8(8, 0);
  view.setUint8(9, 0);
  view.setUint16(10, 1, true); // planes
  view.setUint16(12, 32, true); // bpp
  view.setUint32(14, imageSize, true);
  view.setUint32(18, 22, true); // offset

  // BITMAPINFOHEADER (40 bytes)
  let off = 22;
  view.setUint32(off, 40, true);
  view.setInt32(off + 4, w, true);
  view.setInt32(off + 8, h * 2, true); // height * 2 (XOR + AND mask)
  view.setUint16(off + 12, 1, true);
  view.setUint16(off + 14, 32, true);
  view.setUint32(off + 16, 0, true); // BI_RGB
  view.setUint32(off + 20, pixels.length + andMaskSize, true);

  bytes.set(pixels, off + bmpHeaderSize);
  // AND mask stays 0 (alpha channel governs transparency)

  writeFileSync(destPath, bytes);
}

async function buildExe() {
  if (!existsSync(CSC_PATH)) {
    throw new Error(`Windows C# compiler not found at ${CSC_PATH}`);
  }

  const embeddedHtml = join(CACHE_DIR, "app.html");
  if (!existsSync(embeddedHtml)) {
    throw new Error("Run `bun run build:ui` first so .build-cache/app.html exists.");
  }

  const wvCore = join(VENDOR, "webview2", "Microsoft.Web.WebView2.Core.dll");
  const wvWinForms = join(VENDOR, "webview2", "Microsoft.Web.WebView2.WinForms.dll");
  const wvLoader = join(VENDOR, "webview2", "WebView2Loader.dll");
  const stockfishExe = join(VENDOR, "stockfish", "stockfish.exe");

  for (const f of [wvCore, wvWinForms, wvLoader, stockfishExe]) {
    if (!existsSync(f)) {
      throw new Error(`Missing vendor dependency: ${f}. Run \`bun run fetch-deps\` first.`);
    }
  }

  mkdirSync(DIST, { recursive: true });
  const iconPath = join(HOST_DIR, "Chesso.ico");
  generateChessoIcon(iconPath);

  const outExe = join(DIST, "Chesso.exe");
  const args = [
    "-nologo",
    "-codepage:65001",
    "-target:winexe",
    "-platform:x64",
    "-optimize+",
    `-out:${outExe}`,
    `-win32icon:${iconPath}`,
    `-resource:${embeddedHtml},Chesso.app.html`,
    "-reference:System.dll",
    "-reference:System.Core.dll",
    "-reference:System.Drawing.dll",
    "-reference:System.Windows.Forms.dll",
    "-reference:System.Web.Extensions.dll",
    `-reference:${wvCore}`,
    `-reference:${wvWinForms}`,
    join(HOST_DIR, "Program.cs"),
  ];

  console.log("Compiling Chesso.exe with Windows C# compiler...");
  const res = Bun.spawnSync([CSC_PATH, ...args], {
    stdout: "inherit",
    stderr: "inherit",
  });

  if (res.exitCode !== 0) {
    throw new Error(`csc.exe failed with exit code ${res.exitCode}`);
  }

  // Copy tiny WebView2 shims + native Stockfish 19 binary into portable dist/
  copyFileSync(wvCore, join(DIST, "Microsoft.Web.WebView2.Core.dll"));
  copyFileSync(wvWinForms, join(DIST, "Microsoft.Web.WebView2.WinForms.dll"));
  copyFileSync(wvLoader, join(DIST, "WebView2Loader.dll"));
  copyFileSync(stockfishExe, join(DIST, "stockfish.exe"));

  const files = [
    "Chesso.exe",
    "Microsoft.Web.WebView2.Core.dll",
    "Microsoft.Web.WebView2.WinForms.dll",
    "WebView2Loader.dll",
    "stockfish.exe",
  ];

  console.log("\nPortable Windows build ready in dist/:");
  for (const f of files) {
    const sz = statSync(join(DIST, f)).size;
    const label = sz > 1024 * 1024 ? `${(sz / 1024 / 1024).toFixed(2)} MB` : `${(sz / 1024).toFixed(1)} KB`;
    console.log(`  ${f.padEnd(36)} ${label}`);
  }
}

await buildExe();
