import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const WEB_DIST = join(ROOT, "web-dist");
const WASM_JS = join(WEB_DIST, "engine", "stockfish-19-lite-single.js");

async function runWasmUci(
  commands: string[],
  waitUntil: (line: string) => boolean
): Promise<string[]> {
  const proc = Bun.spawn(["bun", WASM_JS], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });

  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const send = (line: string) => {
    proc.stdin.write(enc.encode(`${line}\n`));
    proc.stdin.flush();
  };

  for (const cmd of commands) {
    send(cmd);
  }

  const lines: string[] = [];
  const reader = proc.stdout.getReader();
  let buf = "";

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const parts = buf.split(/\r?\n/);
      buf = parts.pop() ?? "";
      for (const raw of parts) {
        const line = raw.trim();
        if (!line) continue;
        lines.push(line);
        if (waitUntil(line)) {
          send("quit");
          proc.stdin.end();
          await proc.exited;
          return lines;
        }
      }
    }
  } finally {
    reader.releaseLock();
  }

  await proc.exited;
  return lines;
}

describe("GitHub Pages Web App & Stockfish 19 Lite WASM", () => {
  test("web-dist contains all required GitHub Pages & PWA assets", () => {
    const required = [
      "index.html",
      "manifest.json",
      "sw.js",
      "icon.svg",
      ".nojekyll",
      join("engine", "stockfish-19-lite-single.js"),
      join("engine", "stockfish-19-lite-single.wasm"),
    ];
    for (const rel of required) {
      expect(existsSync(join(WEB_DIST, rel))).toBe(true);
    }
  });

  test("web-dist/index.html has valid JS, zero-scroll mobile layout, and relative GitHub Pages URLs", () => {
    const html = readFileSync(join(WEB_DIST, "index.html"), "utf8");
    expect(html).toContain("viewport-fit=cover");
    expect(html).toContain("100dvh");
    expect(html).toContain("mobile-play-dock");
    expect(html).toContain("mobile-editor-dock");
    expect(html).toContain("engine-loader");
    expect(html).toContain("engine-loader-fill");
    expect(html).toContain("m-elo-slider");
    expect(html).toContain("m-play-side-group");
    expect(html).toContain("m-castle-K");
    expect(html).toContain(":not(.hidden)");
    expect(html).toContain("btn-natural");
    expect(html).toContain("m-btn-natural");
    expect(html).toContain("data-ai-tone");
    expect(html).toContain("ai-tone-pill");
    expect(html).toContain('href="./manifest.json"');
    expect(html).toContain('href="./icon.svg"');
    expect(html).not.toContain('href="/manifest.json"');
    expect(html).not.toContain("<!--INLINED_JS-->");

    const scriptMatch = html.match(/<script>([\s\S]*)<\/script>/);
    expect(scriptMatch).not.toBeNull();
    expect(() => new Function(scriptMatch![1])).not.toThrow();
  });

  test("Stockfish 19 Lite WASM completes UCI handshake", async () => {
    const lines = await runWasmUci(["uci", "isready"], (l) => l === "readyok");
    expect(lines.some((l) => l.includes("id name Stockfish 19 Lite WASM"))).toBe(true);
    expect(lines).toContain("uciok");
    expect(lines).toContain("readyok");
  });

  test("Stockfish 19 Lite WASM solves custom FEN mate-in-1", async () => {
    const mateFen = "6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1";
    const lines = await runWasmUci(
      [
        "uci",
        "setoption name Hash value 32",
        "setoption name UCI_LimitStrength value false",
        "setoption name Skill Level value 20",
        "isready",
        `position fen ${mateFen}`,
        "go movetime 300",
      ],
      (l) => l.startsWith("bestmove ")
    );

    const bestLine = lines.find((l) => l.startsWith("bestmove "));
    expect(bestLine).toBeDefined();
    expect(bestLine?.split(/\s+/)[1]).toBe("d1d8");
  });

  test("Stockfish 19 Lite WASM supports adjustable UCI_Elo on custom Black-to-move position", async () => {
    const blackCustomFen = "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 2 3";
    const lines = await runWasmUci(
      [
        "uci",
        "setoption name Hash value 32",
        "setoption name UCI_LimitStrength value true",
        "setoption name UCI_Elo value 1600",
        "isready",
        `position fen ${blackCustomFen}`,
        "go movetime 250",
      ],
      (l) => l.startsWith("bestmove ")
    );

    const bestLine = lines.find((l) => l.startsWith("bestmove "));
    expect(bestLine).toBeDefined();
    const move = bestLine?.split(/\s+/)[1] ?? "";
    expect(move).toMatch(/^[a-h][1-8][a-h][1-8][qrbn]?$/);
  });

  test("Stockfish 19 Lite WASM emits MultiPV candidate lines for Natural Mode", async () => {
    const lines = await runWasmUci(
      [
        "uci",
        "setoption name Hash value 32",
        "setoption name MultiPV value 4",
        "isready",
        "position startpos",
        "go movetime 350",
      ],
      (l) => l.startsWith("bestmove ")
    );

    expect(lines.some((l) => l.includes(" multipv 1 ") && l.includes(" pv "))).toBe(true);
    expect(lines.some((l) => l.includes(" multipv 2 ") && l.includes(" pv "))).toBe(true);
  });
});
