import { existsSync, mkdirSync, readFileSync, copyFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const CACHE_DIR = join(ROOT, ".build-cache");
const WEB_DIST = join(ROOT, "web-dist");
const WASM_VENDOR = join(ROOT, "vendor", "stockfish-wasm");

mkdirSync(CACHE_DIR, { recursive: true });
mkdirSync(WEB_DIST, { recursive: true });

function minifyCss(css: string): string {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\s+/g, " ")
    .replace(/\s*([{}:;,>~+])\s*/g, "$1")
    .replace(/;}/g, "}")
    .trim();
}

async function ensureStockfishWasmLite(): Promise<boolean> {
  const jsPath = join(WASM_VENDOR, "stockfish-19-lite-single.js");
  const wasmPath = join(WASM_VENDOR, "stockfish-19-lite-single.wasm");
  if (existsSync(jsPath) && existsSync(wasmPath)) {
    return true;
  }

  mkdirSync(WASM_VENDOR, { recursive: true });
  const base = "https://unpkg.com/stockfish@19.0.1/bin";
  try {
    console.log("Fetching Stockfish 19 Lite WASM (~1.7 MB) for optional PWA web-dist...");
    const [jsRes, wasmRes] = await Promise.all([
      fetch(`${base}/stockfish-19-lite-single.js`),
      fetch(`${base}/stockfish-19-lite-single.wasm`),
    ]);
    if (!jsRes.ok || !wasmRes.ok) {
      console.warn(
        `Warning: Could not fetch Stockfish 19 Lite WASM (HTTP ${jsRes.status}/${wasmRes.status}). Desktop .exe is unaffected.`
      );
      return false;
    }
    await Promise.all([
      Bun.write(jsPath, await jsRes.arrayBuffer()),
      Bun.write(wasmPath, await wasmRes.arrayBuffer()),
    ]);
    console.log("Cached Stockfish 19 Lite WASM for PWA build.");
    return true;
  } catch (err) {
    console.warn(`Warning: Skipped optional WASM fetch (${(err as Error).message}).`);
    return false;
  }
}

export async function buildUi(): Promise<{ embeddedHtmlPath: string; bundleBytes: number }> {
  // 1. Bundle TypeScript frontend via Bun
  const buildResult = await Bun.build({
    entrypoints: [join(ROOT, "src", "ui", "main.ts")],
    minify: true,
    target: "browser",
    format: "iife",
  });

  if (!buildResult.success) {
    for (const log of buildResult.logs) console.error(log);
    throw new Error("Frontend Bun.build failed.");
  }

  const jsCode = await buildResult.outputs[0].text();

  // 2. Concatenate & minify CSS (Chessground base + Cburnett inline SVGs + dark app styles)
  const cgBase = readFileSync(
    join(ROOT, "node_modules", "chessground", "assets", "chessground.base.css"),
    "utf8"
  );
  const cgPieces = readFileSync(
    join(ROOT, "node_modules", "chessground", "assets", "chessground.cburnett.css"),
    "utf8"
  );
  const appCss = readFileSync(join(ROOT, "src", "ui", "styles.css"), "utf8");
  const combinedCss = minifyCss(`${cgBase}\n${cgPieces}\n${appCss}`);

  // 3. Build single-file embedded HTML for native Chesso.exe
  // IMPORTANT: use replacer functions `() => ...` so `$&`/`$$`/`$'` in minified JS/CSS are never expanded!
  const template = readFileSync(join(ROOT, "src", "ui", "index.html"), "utf8");
  const safeJs = jsCode.replace(/<\/script>/gi, "<\\/script>");

  // Sanity-check bundled JS parses cleanly before embedding
  new Function(safeJs);

  const desktopHtml = template
    .replace("<!--PWA_HEAD-->", () => "")
    .replace("<!--INLINED_CSS-->", () => `<style>${combinedCss}</style>`)
    .replace("<!--INLINED_JS-->", () => `<script>${safeJs}</script>`);

  if (desktopHtml.includes("<!--INLINED_JS-->") || desktopHtml.includes("<!--INLINED_CSS-->")) {
    throw new Error("Template placeholder remained unreplaced in desktopHtml.");
  }

  const embeddedHtmlPath = join(CACHE_DIR, "app.html");
  await Bun.write(embeddedHtmlPath, desktopHtml);

  const gzipped = Bun.gzipSync(Buffer.from(desktopHtml, "utf8"));
  console.log(
    `Built embedded UI: ${(desktopHtml.length / 1024).toFixed(1)} KB raw (${(gzipped.byteLength / 1024).toFixed(1)} KB gzipped)`
  );

  // 4. Build offline-capable static PWA in web-dist/ (deployable to GitHub Pages!)
  const iconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#10b981"/>
      <stop offset="100%" stop-color="#047857"/>
    </linearGradient>
  </defs>
  <rect width="64" height="64" rx="14" fill="url(#g)"/>
  <path fill="#ffffff" d="M23 48h20v4H23zm2-5h16l-1.5-4h-13zm12-6c2.5-6.5 2-15.5-5.5-19.5-1.4-.8-3.2-1.2-5-1.2l-2-3.3-2.5 3.6c-4 1.2-7.5 5.4-8.5 9.2l4.4 2.4 2.5-1.8c1.5-.9 3.6-.8 4.4-.5-2.2 2.4-4.6 4.8-5.4 11.1h17.6z"/>
</svg>`;

  const pwaHead = `<meta name="apple-mobile-web-app-capable" content="yes" />
    <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
    <meta name="apple-mobile-web-app-title" content="Chesso" />
    <link rel="manifest" href="./manifest.json" />
    <link rel="icon" type="image/svg+xml" href="./icon.svg" />
    <link rel="apple-touch-icon" href="./icon.svg" />`;

  const webHtml = template
    .replace("<!--PWA_HEAD-->", () => pwaHead)
    .replace("<!--INLINED_CSS-->", () => `<style>${combinedCss}</style>`)
    .replace("<!--INLINED_JS-->", () => `<script>${safeJs}</script>`);

  const manifest = {
    name: "Chesso — Stockfish 19",
    short_name: "Chesso",
    description: "Ultra-lightweight chess app with custom board setup and Stockfish 19 Lite",
    start_url: "./index.html",
    display: "standalone",
    background_color: "#0d1016",
    theme_color: "#0d1016",
    icons: [
      {
        src: "./icon.svg",
        sizes: "any",
        type: "image/svg+xml",
        purpose: "any maskable",
      },
    ],
  };

  const hasWasm = await ensureStockfishWasmLite();
  if (!hasWasm && process.env.REQUIRE_WASM === "1") {
    throw new Error("Stockfish 19 Lite WASM is required for GitHub Pages build (REQUIRE_WASM=1).");
  }
  const precacheFiles = ["./", "./index.html", "./manifest.json", "./icon.svg"];
  if (hasWasm) {
    const engineOut = join(WEB_DIST, "engine");
    mkdirSync(engineOut, { recursive: true });
    copyFileSync(
      join(WASM_VENDOR, "stockfish-19-lite-single.js"),
      join(engineOut, "stockfish-19-lite-single.js")
    );
    copyFileSync(
      join(WASM_VENDOR, "stockfish-19-lite-single.wasm"),
      join(engineOut, "stockfish-19-lite-single.wasm")
    );
    precacheFiles.push(
      "./engine/stockfish-19-lite-single.js",
      "./engine/stockfish-19-lite-single.wasm"
    );
  }

  const swCode = `const CACHE_NAME = "chesso-pwa-v2";
const ASSETS = ${JSON.stringify(precacheFiles)};

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const req = event.request;
  const isHtml = req.mode === "navigate" || (req.headers.get("accept") || "").includes("text/html");
  if (isHtml) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
          return res;
        })
        .catch(() => caches.match(req).then((c) => c || caches.match("./index.html")))
    );
    return;
  }
  event.respondWith(
    caches.match(req).then((cached) => cached || fetch(req))
  );
});
`;

  await Promise.all([
    Bun.write(join(WEB_DIST, "index.html"), webHtml),
    Bun.write(join(WEB_DIST, "icon.svg"), iconSvg),
    Bun.write(join(WEB_DIST, "manifest.json"), JSON.stringify(manifest, null, 2)),
    Bun.write(join(WEB_DIST, "sw.js"), swCode),
    Bun.write(join(WEB_DIST, ".nojekyll"), ""),
  ]);

  const webFiles = [
    "index.html",
    "manifest.json",
    "sw.js",
    "icon.svg",
    ".nojekyll",
    ...(hasWasm ? ["engine/stockfish-19-lite-single.js", "engine/stockfish-19-lite-single.wasm"] : []),
  ];
  const totalBytes = webFiles.reduce((sum, rel) => sum + statSync(join(WEB_DIST, rel)).size, 0);
  console.log(
    `Built GitHub Pages PWA in ${WEB_DIST} (${webFiles.length} files, ${(totalBytes / 1024 / 1024).toFixed(2)} MB total)`
  );

  return { embeddedHtmlPath, bundleBytes: desktopHtml.length };
}

if (import.meta.main) {
  await buildUi();
}
