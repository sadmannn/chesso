import { describe, expect, test } from "bun:test";
import { candidateToCp, selectNaturalMove } from "../src/engine/natural";
import type { CandidateMove, SearchResult } from "../src/types";

function makeResult(candidates: CandidateMove[]): SearchResult {
  return {
    bestMove: candidates[0]?.move ?? null,
    candidates,
    depth: 16,
  };
}

describe("Natural Mode Selector (Human-Like Always-Win AI)", () => {
  test("locks in on PV #1 (Green / Accurate) when behind or equal", () => {
    const res = makeResult([
      { multipv: 1, move: "e2e4", scoreCp: -120, depth: 16 },
      { multipv: 2, move: "d2d4", scoreCp: -140, depth: 16 },
      { multipv: 3, move: "g1f3", scoreCp: -210, depth: 16 },
    ]);

    for (const r of [0.05, 0.4, 0.85, 0.99]) {
      const dec = selectNaturalMove(res, { plyCount: 24, consecutiveCasual: 0, rng: () => r });
      expect(dec?.move).toBe("e2e4");
      expect(dec?.tone).toBe("accurate");
    }
  });

  test("always finishes forced mate-in-1..4 accurately (Green)", () => {
    const res = makeResult([
      { multipv: 1, move: "d1d8", scoreMate: 1, depth: 16 },
      { multipv: 2, move: "d1d7", scoreCp: 450, depth: 16 },
      { multipv: 3, move: "g1f1", scoreCp: 320, depth: 16 },
    ]);

    for (const r of [0.1, 0.5, 0.9]) {
      const dec = selectNaturalMove(res, { plyCount: 40, consecutiveCasual: 0, rng: () => r });
      expect(dec?.move).toBe("d1d8");
      expect(dec?.tone).toBe("accurate");
      expect(dec?.tag).toBe("Checkmate");
    }
  });

  test("in solid advantage (+320 cp), mixes Green (Accurate) and Blue (Fast/Low-IQ) while strictly staying >= +110 cp", () => {
    const res = makeResult([
      { multipv: 1, move: "e4e5", scoreCp: 320, depth: 16 },
      { multipv: 2, move: "c2c3", scoreCp: 265, depth: 16 }, // cpLoss 55 -> casual (Fast)
      { multipv: 3, move: "a2a3", scoreCp: 145, depth: 16 }, // cpLoss 175 -> spicy (Low-IQ, still +145!)
      { multipv: 4, move: "f1a6", scoreCp: 40, depth: 16 },  // below +110 floor -> MUST NEVER BE PICKED
      { multipv: 5, move: "d1h5", scoreCp: -180, depth: 16 }, // losing blunder -> MUST NEVER BE PICKED
    ]);

    const tones = new Set<string>();
    const tags = new Set<string>();
    for (let i = 0; i < 20; i++) {
      const roll = i / 20;
      const dec = selectNaturalMove(res, { plyCount: 28, consecutiveCasual: 0, rng: () => roll })!;
      expect(dec).not.toBeNull();
      expect(dec.evalCp).toBeGreaterThanOrEqual(110);
      expect(["f1a6", "d1h5"]).not.toContain(dec.move);
      tones.add(dec.tone);
      tags.add(dec.tag);
    }

    expect(tones.has("accurate")).toBe(true);
    expect(tones.has("casual")).toBe(true);
    expect(tags.has("Low-IQ")).toBe(true);
  });

  test("never picks an accidental 0.00 stalemate/repetition blunder when crushing (+650 cp) and stays >= +280 cp", () => {
    const res = makeResult([
      { multipv: 1, move: "d1d8", scoreCp: 650, depth: 16 },
      { multipv: 2, move: "d1c1", scoreCp: 0, depth: 16 },   // stalemate/draw trap!
      { multipv: 3, move: "h2h3", scoreCp: 410, depth: 16 }, // safe sloppy move (+410)
      { multipv: 4, move: "g1f1", scoreCp: 150, depth: 16 }, // below +280 crushing floor
    ]);

    for (let i = 0; i < 20; i++) {
      const dec = selectNaturalMove(res, { plyCount: 36, consecutiveCasual: 0, rng: () => i / 20 })!;
      expect(dec.move).not.toBe("d1c1");
      expect(dec.move).not.toBe("g1f1");
      expect(dec.evalCp).toBeGreaterThanOrEqual(280);
    }
  });

  test("rubber-bands back to Accurate (Green) after consecutive casual moves", () => {
    const res = makeResult([
      { multipv: 1, move: "e4e5", scoreCp: 320, depth: 16 },
      { multipv: 2, move: "c2c3", scoreCp: 260, depth: 16 },
      { multipv: 3, move: "a2a3", scoreCp: 150, depth: 16 },
    ]);

    let greenCount = 0;
    for (let i = 0; i < 20; i++) {
      const dec = selectNaturalMove(res, { plyCount: 30, consecutiveCasual: 2, rng: () => i / 20 })!;
      if (dec.tone === "accurate") greenCount++;
    }
    expect(greenCount).toBeGreaterThanOrEqual(14);
  });

  test("provides sound opening variety in first 8 plies without dropping below -25 cp", () => {
    const res = makeResult([
      { multipv: 1, move: "e2e4", scoreCp: 30, depth: 14 },
      { multipv: 2, move: "d2d4", scoreCp: 22, depth: 14 },
      { multipv: 3, move: "c2c4", scoreCp: 5, depth: 14 },
      { multipv: 4, move: "g2g4", scoreCp: -140, depth: 14 }, // bad opening blunder
    ]);

    const picked = new Set<string>();
    for (let i = 0; i < 20; i++) {
      const dec = selectNaturalMove(res, { plyCount: 0, consecutiveCasual: 0, rng: () => i / 20 })!;
      expect(dec.move).not.toBe("g2g4");
      expect(dec.evalCp).toBeGreaterThanOrEqual(-25);
      picked.add(dec.move);
    }
    expect(picked.size).toBeGreaterThan(1);
    expect(candidateToCp({ multipv: 1, move: "a1a2", scoreMate: 2, depth: 10 })).toBe(9900);
  });
});
