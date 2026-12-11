import type { EngineCapabilities, EngineLoadProgress, EngineSettings, SearchInfo } from "../types";

export interface EngineCallbacks {
  onInfo?: (info: SearchInfo) => void;
  onError?: (message: string) => void;
}

export interface EngineAdapter {
  init(onProgress?: (progress: EngineLoadProgress) => void): Promise<EngineCapabilities>;
  applySettings(settings: EngineSettings): Promise<void>;
  newGame(): Promise<void>;
  search(
    positionCmd: string,
    movetimeMs: number,
    onInfo?: (info: SearchInfo) => void
  ): Promise<string | null>;
  stop(): void;
  dispose(): void;
}

export function parseUciInfoLine(line: string): SearchInfo | null {
  if (!line.startsWith("info ") || !line.includes(" depth ")) return null;
  if (line.includes(" currmove ")) return null;

  const depthMatch = /\bdepth (\d+)/.exec(line);
  if (!depthMatch) return null;

  const info: SearchInfo = {
    depth: Number.parseInt(depthMatch[1], 10),
  };

  const selMatch = /\bseldepth (\d+)/.exec(line);
  if (selMatch) info.seldepth = Number.parseInt(selMatch[1], 10);

  const cpMatch = /\bscore cp (-?\d+)/.exec(line);
  if (cpMatch) info.scoreCp = Number.parseInt(cpMatch[1], 10);

  const mateMatch = /\bscore mate (-?\d+)/.exec(line);
  if (mateMatch) info.scoreMate = Number.parseInt(mateMatch[1], 10);

  const npsMatch = /\bnps (\d+)/.exec(line);
  if (npsMatch) info.nps = Number.parseInt(npsMatch[1], 10);

  const nodesMatch = /\bnodes (\d+)/.exec(line);
  if (nodesMatch) info.nodes = Number.parseInt(nodesMatch[1], 10);

  const pvMatch = /\bpv (.+)$/.exec(line);
  if (pvMatch) info.pv = pvMatch[1].trim();

  return info;
}

export function parseUciOptionRange(
  line: string,
  optionName: string
): { min: number; max: number } | null {
  if (!line.startsWith(`option name ${optionName} `)) return null;
  const minMatch = /\bmin (\d+)/.exec(line);
  const maxMatch = /\bmax (\d+)/.exec(line);
  if (!minMatch || !maxMatch) return null;
  return {
    min: Number.parseInt(minMatch[1], 10),
    max: Number.parseInt(maxMatch[1], 10),
  };
}

export function buildOptionCommands(
  settings: EngineSettings,
  caps: EngineCapabilities
): string[] {
  const cmds: string[] = [];

  if (caps.mode === "native" && caps.maxThreads > 1) {
    const threads = Math.max(1, Math.min(caps.maxThreads, settings.threads));
    cmds.push(`setoption name Threads value ${threads}`);
  }
  const maxHash = caps.mode === "wasm" ? 32 : 512;
  cmds.push(`setoption name Hash value ${Math.max(16, Math.min(maxHash, settings.hashMb))}`);

  if (settings.elo === "max") {
    cmds.push("setoption name UCI_LimitStrength value false");
    cmds.push("setoption name Skill Level value 20");
  } else {
    const clampedElo = Math.max(caps.eloMin, Math.min(caps.eloMax, Math.round(settings.elo)));
    cmds.push("setoption name UCI_LimitStrength value true");
    cmds.push(`setoption name UCI_Elo value ${clampedElo}`);
  }

  return cmds;
}
