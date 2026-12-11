import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const SF_EXE = join(ROOT, "dist", "stockfish.exe");

async function runInteractiveUci(
  commands: string[],
  waitUntil: (line: string) => boolean
): Promise<string[]> {
  const proc = Bun.spawn([SF_EXE], {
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

describe("Native Stockfish 19 UCI Integration", () => {
  test("dist/stockfish.exe exists and responds to UCI handshake", async () => {
    expect(existsSync(SF_EXE)).toBe(true);
    const lines = await runInteractiveUci(["uci", "isready"], (l) => l === "readyok");
    expect(lines.some((l) => l.includes("id name Stockfish 19"))).toBe(true);
    expect(lines).toContain("uciok");
    expect(lines).toContain("readyok");
  });

  test("solves custom FEN mate-in-1 position accurately at max strength", async () => {
    const mateFen = "6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1";
    const lines = await runInteractiveUci(
      [
        "uci",
        "setoption name UCI_LimitStrength value false",
        "setoption name Skill Level value 20",
        "isready",
        `position fen ${mateFen}`,
        "go movetime 250",
      ],
      (l) => l.startsWith("bestmove ")
    );

    const bestLine = lines.find((l) => l.startsWith("bestmove "));
    expect(bestLine).toBeDefined();
    expect(bestLine?.split(/\s+/)[1]).toBe("d1d8");
    expect(lines.some((l) => l.includes("score mate 1"))).toBe(true);
  });

  test("supports adjustable UCI_Elo strength limiting on custom positions", async () => {
    const blackCustomFen = "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 2 3";
    const lines = await runInteractiveUci(
      [
        "uci",
        "setoption name UCI_LimitStrength value true",
        "setoption name UCI_Elo value 1600",
        "isready",
        `position fen ${blackCustomFen}`,
        "go movetime 200",
      ],
      (l) => l.startsWith("bestmove ")
    );

    const bestLine = lines.find((l) => l.startsWith("bestmove "));
    expect(bestLine).toBeDefined();
    const move = bestLine?.split(/\s+/)[1] ?? "";
    expect(move).toMatch(/^[a-h][1-8][a-h][1-8][qrbn]?$/);
  });
});
