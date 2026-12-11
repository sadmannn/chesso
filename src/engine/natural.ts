import type { CandidateMove, NaturalMoveDecision, SearchResult } from "../types";

export interface NaturalContext {
  plyCount: number;
  consecutiveCasual: number;
  rng?: () => number;
}

export function candidateToCp(c: CandidateMove): number {
  if (c.scoreMate !== undefined) {
    return c.scoreMate > 0 ? 10000 - c.scoreMate * 50 : -10000 - c.scoreMate * 50;
  }
  return c.scoreCp ?? 0;
}

function pickRandom<T>(items: T[], rng: () => number): T {
  const idx = Math.min(items.length - 1, Math.floor(rng() * items.length));
  return items[idx];
}

function isAccidentalDraw(c: CandidateMove, bestEval: number): boolean {
  // Stockfish evaluates forced stalemate/repetition/perpetual as exact 0 cp
  return bestEval >= 100 && c.scoreMate === undefined && (c.scoreCp ?? 0) === 0;
}

export function selectNaturalMove(
  result: SearchResult,
  ctx: NaturalContext
): NaturalMoveDecision | null {
  const rng = ctx.rng ?? Math.random;

  // Deduplicate candidates preserving PV order
  const seen = new Set<string>();
  const candidates: CandidateMove[] = [];
  for (const c of result.candidates) {
    if (!c.move || seen.has(c.move)) continue;
    seen.add(c.move);
    candidates.push(c);
  }

  if (candidates.length === 0) {
    if (!result.bestMove) return null;
    return {
      move: result.bestMove,
      tone: "accurate",
      tag: "Accurate",
      cpLoss: 0,
      evalCp: 0,
    };
  }

  const top = candidates[0];
  const bestEval = candidateToCp(top);
  const rest = candidates.slice(1);

  const makeAccurate = (c: CandidateMove, tag = "Accurate"): NaturalMoveDecision => {
    const ev = candidateToCp(c);
    return {
      move: c.move,
      tone: "accurate",
      tag,
      cpLoss: Math.max(0, bestEval - ev),
      evalCp: ev,
    };
  };

  const makeCasual = (c: CandidateMove, tag: string): NaturalMoveDecision => {
    const ev = candidateToCp(c);
    return {
      move: c.move,
      tone: "casual",
      tag,
      cpLoss: Math.max(0, bestEval - ev),
      evalCp: ev,
    };
  };

  // Regime 1: Forced Checkmate Finish (mate in 1..4) — always finish cleanly
  if (top.scoreMate !== undefined && top.scoreMate > 0 && top.scoreMate <= 4) {
    return makeAccurate(top, "Checkmate");
  }

  // Regime 2: Opening Variety (first 8 plies when near equal)
  if (ctx.plyCount < 8 && bestEval >= -25 && bestEval <= 65) {
    const openingPool = rest.filter((c) => {
      if (c.scoreMate !== undefined) return false;
      const ev = candidateToCp(c);
      const loss = bestEval - ev;
      return loss <= 45 && ev >= -25;
    });
    const varietyChance = ctx.consecutiveCasual >= 2 ? 0.2 : 0.55;
    if (openingPool.length > 0 && rng() < varietyChance) {
      const pick = pickRandom(openingPool, rng);
      const loss = bestEval - candidateToCp(pick);
      return loss <= 18 ? makeAccurate(pick, "Natural") : makeCasual(pick, "Fast");
    }
    return makeAccurate(top, "Accurate");
  }

  // Regime 3: Danger / Behind / Equal — Lock In at full Stockfish 19 strength!
  if (bestEval < 20) {
    return makeAccurate(top, "Accurate");
  }

  // Regime 4: Slight Edge (+20 .. +179 cp)
  if (bestEval < 180) {
    const safePool = rest.filter((c) => {
      if (c.scoreMate !== undefined && c.scoreMate < 0) return false;
      if (isAccidentalDraw(c, bestEval)) return false;
      const ev = candidateToCp(c);
      const loss = bestEval - ev;
      return loss > 18 && loss <= 75 && ev >= 12;
    });
    const casualChance = ctx.consecutiveCasual >= 2 ? 0.15 : 0.55;
    if (safePool.length > 0 && rng() < casualChance) {
      const pick = pickRandom(safePool, rng);
      const loss = bestEval - candidateToCp(pick);
      return makeCasual(pick, loss <= 55 ? "Fast" : "Inaccuracy");
    }
    return makeAccurate(top, "Accurate");
  }

  // Regime 5: Solid Advantage (+180 .. +499 cp) — human mix + occasional Low-IQ mini-blunder,
  // strictly floored at >= +110 cp so the AI never throws away the win!
  if (bestEval < 500) {
    const casualPool = rest.filter((c) => {
      if (c.scoreMate !== undefined && c.scoreMate < 0) return false;
      if (isAccidentalDraw(c, bestEval)) return false;
      const ev = candidateToCp(c);
      const loss = bestEval - ev;
      return loss >= 22 && loss <= 110 && ev >= 130;
    });

    const spicyPool = rest.filter((c) => {
      if (c.scoreMate !== undefined && c.scoreMate < 0) return false;
      if (isAccidentalDraw(c, bestEval)) return false;
      const ev = candidateToCp(c);
      const loss = bestEval - ev;
      return loss > 110 && loss <= 240 && ev >= 110;
    });

    const roll = rng();
    if (ctx.consecutiveCasual >= 2) {
      // Rubber-band back toward killer accuracy after consecutive casual moves
      if (roll < 0.75) return makeAccurate(top, "Accurate");
      if (casualPool.length > 0) {
        const pick = pickRandom(casualPool, rng);
        const loss = bestEval - candidateToCp(pick);
        return makeCasual(pick, loss <= 60 ? "Fast" : "Inaccuracy");
      }
      return makeAccurate(top, "Accurate");
    }

    if (roll < 0.35) {
      return makeAccurate(top, "Accurate");
    }
    if (roll < 0.75) {
      if (casualPool.length > 0) {
        const pick = pickRandom(casualPool, rng);
        const loss = bestEval - candidateToCp(pick);
        return makeCasual(pick, loss <= 60 ? "Fast" : "Inaccuracy");
      }
      if (spicyPool.length > 0) {
        return makeCasual(pickRandom(spicyPool, rng), "Low-IQ");
      }
      return makeAccurate(top, "Accurate");
    }
    if (spicyPool.length > 0) {
      return makeCasual(pickRandom(spicyPool, rng), "Low-IQ");
    }
    if (casualPool.length > 0) {
      const pick = pickRandom(casualPool, rng);
      const loss = bestEval - candidateToCp(pick);
      return makeCasual(pick, loss <= 60 ? "Fast" : "Inaccuracy");
    }
    return makeAccurate(top, "Accurate");
  }

  // Regime 6: Crushing Advantage (>= +500 cp) — strictly floored at >= +280 cp,
  // shifting to 75% accurate in late endgames (ply >= 70) to convert cleanly.
  const greenChance = ctx.plyCount >= 70 ? 0.75 : ctx.consecutiveCasual >= 2 ? 0.7 : 0.45;
  if (rng() < greenChance) {
    return makeAccurate(top, "Accurate");
  }

  const crushingCasualPool = rest.filter((c) => {
    if (c.scoreMate !== undefined && c.scoreMate < 0) return false;
    if (isAccidentalDraw(c, bestEval)) return false;
    const ev = candidateToCp(c);
    const loss = bestEval - ev;
    return loss >= 30 && loss <= 320 && ev >= 280;
  });

  if (crushingCasualPool.length > 0) {
    const pick = pickRandom(crushingCasualPool, rng);
    const loss = bestEval - candidateToCp(pick);
    const tag = loss > 125 ? "Low-IQ" : loss > 65 ? "Inaccuracy" : "Natural";
    return makeCasual(pick, tag);
  }

  return makeAccurate(top, "Accurate");
}
