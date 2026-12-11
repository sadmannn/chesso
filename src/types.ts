export type Color = "w" | "b";
export type CgColor = "white" | "black";
export type PieceLetter = "p" | "n" | "b" | "r" | "q" | "k";
export type CgRole = "pawn" | "knight" | "bishop" | "rook" | "queen" | "king";
export type PromotionPiece = "q" | "r" | "b" | "n";

export interface EditorPiece {
  color: CgColor;
  role: CgRole;
}

export type BoardMap = Map<string, EditorPiece>;

export interface CastlingRights {
  K: boolean;
  Q: boolean;
  k: boolean;
  q: boolean;
}

export type SideChoice = "white" | "black" | "random";
export type BoardTheme = "slate" | "walnut" | "emerald";
export type AppMode = "play" | "editor";

export interface EngineSettings {
  elo: number | "max";
  movetimeMs: number;
  threads: number;
  hashMb: number;
  naturalMode: boolean;
}

export interface EngineCapabilities {
  mode: "native" | "wasm";
  name: string;
  eloMin: number;
  eloMax: number;
  maxThreads: number;
  defaultThreads: number;
}

export interface EngineLoadProgress {
  phase: "downloading" | "initializing" | "ready" | "error";
  percent: number;
  loadedBytes?: number;
  totalBytes?: number;
  speedText?: string;
  label: string;
}

export interface SearchInfo {
  depth: number;
  seldepth?: number;
  multipv?: number;
  isBound?: boolean;
  scoreCp?: number;
  scoreMate?: number;
  nps?: number;
  nodes?: number;
  pv?: string;
}

export type MoveTone = "accurate" | "casual";

export interface CandidateMove {
  multipv: number;
  move: string;
  scoreCp?: number;
  scoreMate?: number;
  depth: number;
  pv?: string;
}

export interface SearchResult {
  bestMove: string | null;
  candidates: CandidateMove[];
  depth: number;
}

export interface NaturalMoveDecision {
  move: string;
  tone: MoveTone;
  tag: string;
  cpLoss: number;
  evalCp: number;
}

export interface MoveRecord {
  uci: string;
  san: string;
  from: string;
  to: string;
  promotion?: PromotionPiece;
  captured?: string;
  fenAfter: string;
  isCheck: boolean;
  isCheckmate: boolean;
  isCastle: boolean;
  aiTone?: MoveTone;
  aiTag?: string;
}

export type GameStateKind =
  | "playing"
  | "checkmate"
  | "stalemate"
  | "draw_repetition"
  | "draw_fifty"
  | "draw_insufficient"
  | "draw_other";

export interface GameStatus {
  kind: GameStateKind;
  winner?: CgColor;
  inCheck: boolean;
  turn: CgColor;
  label: string;
}

export interface ValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  fen: string;
}

export const STANDARD_START_FEN =
  "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

export const FILES = ["a", "b", "c", "d", "e", "f", "g", "h"] as const;
export const RANKS = ["1", "2", "3", "4", "5", "6", "7", "8"] as const;

export function toCgColor(c: Color): CgColor {
  return c === "w" ? "white" : "black";
}

export function toShortColor(c: CgColor): Color {
  return c === "white" ? "w" : "b";
}

export function oppositeCgColor(c: CgColor): CgColor {
  return c === "white" ? "black" : "white";
}

export function letterToRole(letter: PieceLetter): CgRole {
  switch (letter) {
    case "p": return "pawn";
    case "n": return "knight";
    case "b": return "bishop";
    case "r": return "rook";
    case "q": return "queen";
    case "k": return "king";
  }
}

export function roleToLetter(role: CgRole): PieceLetter {
  switch (role) {
    case "pawn": return "p";
    case "knight": return "n";
    case "bishop": return "b";
    case "rook": return "r";
    case "queen": return "q";
    case "king": return "k";
  }
}
