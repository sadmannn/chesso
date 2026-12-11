# Chesso — Lightweight Chess App powered by Stockfish 19

A minimal, dark-themed Windows desktop chess app (`.exe`) with a custom 8×8 board editor, side picker, and **native full-speed Stockfish 19** (`~3700+ Elo` at Max, or adjustable down to `1320 Elo`), plus an optional offline PWA build (`web-dist/`) for static web hosting like GitHub Pages.

## Hosting on GitHub Pages (Web App — Stockfish 19 Lite WASM)

The `web-dist/` folder is a complete, static, offline-capable PWA (~1.95 MB total including Stockfish 19 Lite WASM) using relative paths (`./`) so it works on both `https://<username>.github.io/` and `https://<username>.github.io/<repo>/`:

- **Option A — Automatic GitHub Actions:** Push this repo to GitHub on `main`, then go to **Settings → Pages → Source: GitHub Actions**. The included `.github/workflows/deploy-pages.yml` builds and publishes `web-dist/` automatically.
- **Option B — Direct Static Upload:** Run `bun run build:web`, then upload/commit the contents of `web-dist/` directly to your `<username>.github.io` repository or `gh-pages` branch.

## Running on Windows (Desktop `.exe`)

1. Open `dist/Chesso.exe` (keep the 3 WebView2 DLLs and `stockfish.exe` in the same folder — the entire folder is portable and works 100% offline).
2. Requires Windows 10/11 with Microsoft Edge WebView2 Runtime (preinstalled on Windows 10/11).

## Features

- **Native Stockfish 19 Universal Engine:** Multi-threaded CPU search, full SFNNv16 NNUE, zero browser overhead.
- **Adjustable Strength:** Smooth slider (`1320`–`3190 Elo`) + **MAX (Full Stockfish 19)** mode, quick Elo presets, configurable think time, and CPU thread selector.
- **Custom 8×8 Board Editor ("Custom Setup"):**
  - Click-to-paint, drag-from-palette, free drag-and-drop repositioning, drag-off-board delete, and right-click erase.
  - Presets (`Standard`, `Kings Only`, `Clear`), side-to-move toggle, your side selector (`White`, `Random`, `Black`), smart castling right toggles, en passant detection, and live two-way FEN sync.
  - Real-time legality validation (exactly one king per side, no rank 1/8 pawns, adjacent kings check, and opponent-already-in-check guard) so Stockfish always receives valid positions.
- **Core Gameplay Essentials:** Legal move indicators, pawn promotion picker, smart Undo/Redo (`Ctrl+Z` / `Ctrl+Y`), Flip Board (`F`), Restart to setup position, Copy/Paste FEN, Copy PGN (preserving `[SetUp "1"]` / `[FEN "..."]` headers), 3 board themes (`Slate`, `Walnut`, `Emerald`), and subtle synthesized sound effects.

## Development & Building (with Bun)

```bash
# Install dependencies
bun install

# Download native Stockfish 19 + WebView2 DLLs into vendor/
bun run fetch-deps

# Build both embedded desktop UI, offline PWA (web-dist/), and dist/Chesso.exe
bun run build

# Run automated unit + Stockfish 19 UCI integration tests
bun test

# Optional: run local web dev server at http://localhost:3000
bun run dev
```

## Footprint

- `Chesso.exe` (native host + embedded Chessground UI + vector pieces): **~166 KB**
- WebView2 thin host shims (3 DLLs): **~915 KB**
- `stockfish.exe` (official Stockfish 19 universal binary with full NNUE): **~98.3 MB**
- Optional `web-dist/` PWA build (for GitHub Pages): **~1.9 MB** total (including Stockfish 19 Lite WASM)
