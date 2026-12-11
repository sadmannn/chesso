import { Chess, type Square } from "chess.js";
import {
  type CgColor,
  type GameStatus,
  type MoveRecord,
  type MoveTone,
  type PromotionPiece,
  STANDARD_START_FEN,
  oppositeCgColor,
  toCgColor,
} from "./types";

export class GameManager {
  private chess: Chess;
  private initialFen: string;
  private history: MoveRecord[] = [];
  private redoStack: MoveRecord[] = [];

  constructor(startFen: string = STANDARD_START_FEN) {
    this.initialFen = startFen;
    this.chess = new Chess(startFen);
  }

  public loadFen(fen: string): void {
    const next = new Chess(fen);
    this.initialFen = next.fen();
    this.chess = next;
    this.history = [];
    this.redoStack = [];
  }

  public resetToInitial(): void {
    this.chess = new Chess(this.initialFen);
    this.history = [];
    this.redoStack = [];
  }

  public getInitialFen(): string {
    return this.initialFen;
  }

  public getFen(): string {
    return this.chess.fen();
  }

  public getTurn(): CgColor {
    return toCgColor(this.chess.turn());
  }

  public getHistory(): readonly MoveRecord[] {
    return this.history;
  }

  public canUndo(): boolean {
    return this.history.length > 0;
  }

  public canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  public getLastMove(): [string, string] | undefined {
    const last = this.history[this.history.length - 1];
    return last ? [last.from, last.to] : undefined;
  }

  public getLegalDests(): Map<string, string[]> {
    const dests = new Map<string, string[]>();
    const moves = this.chess.moves({ verbose: true });
    for (const m of moves) {
      let arr = dests.get(m.from);
      if (!arr) {
        arr = [];
        dests.set(m.from, arr);
      }
      if (!arr.includes(m.to)) {
        arr.push(m.to);
      }
    }
    return dests;
  }

  public isPromotionMove(from: string, to: string): boolean {
    const moves = this.chess.moves({ square: from as Square, verbose: true });
    return moves.some((m) => m.to === to && Boolean(m.promotion));
  }

  public makeMove(from: string, to: string, promotion?: PromotionPiece): MoveRecord | null {
    try {
      const move = this.chess.move({
        from,
        to,
        promotion,
      });
      if (!move) return null;

      const record: MoveRecord = {
        uci: `${move.from}${move.to}${move.promotion ?? ""}`,
        san: move.san,
        from: move.from,
        to: move.to,
        promotion: move.promotion as PromotionPiece | undefined,
        captured: move.captured,
        fenAfter: this.chess.fen(),
        isCheck: this.chess.isCheck(),
        isCheckmate: this.chess.isCheckmate(),
        isCastle: move.flags.includes("k") || move.flags.includes("q"),
      };
      this.history.push(record);
      this.redoStack = [];
      return record;
    } catch {
      return null;
    }
  }

  public makeUciMove(
    uci: string,
    meta?: { aiTone?: MoveTone; aiTag?: string }
  ): MoveRecord | null {
    const trimmed = uci.trim();
    if (trimmed.length < 4) return null;
    const from = trimmed.slice(0, 2);
    const to = trimmed.slice(2, 4);
    const promo = trimmed.length >= 5 ? (trimmed[4].toLowerCase() as PromotionPiece) : undefined;
    const rec = this.makeMove(from, to, promo);
    if (rec && meta) {
      rec.aiTone = meta.aiTone;
      rec.aiTag = meta.aiTag;
    }
    return rec;
  }

  public undo(plies = 1): number {
    const actual = Math.min(plies, this.history.length);
    if (actual <= 0) return 0;

    for (let i = 0; i < actual; i++) {
      const popped = this.history.pop();
      if (popped) this.redoStack.push(popped);
    }

    // Reconstruct exact chess.js state from initialFen so repetition/halfmove clocks stay exact
    const rebuilt = new Chess(this.initialFen);
    for (const rec of this.history) {
      rebuilt.move({ from: rec.from, to: rec.to, promotion: rec.promotion });
    }
    this.chess = rebuilt;
    return actual;
  }

  public redo(plies = 1): number {
    const actual = Math.min(plies, this.redoStack.length);
    if (actual <= 0) return 0;

    let applied = 0;
    for (let i = 0; i < actual; i++) {
      const next = this.redoStack.pop();
      if (!next) break;
      this.chess.move({ from: next.from, to: next.to, promotion: next.promotion });
      this.history.push(next);
      applied++;
    }
    return applied;
  }

  public getStatus(): GameStatus {
    const turn = this.getTurn();
    const inCheck = this.chess.isCheck();

    if (this.chess.isCheckmate()) {
      const winner = oppositeCgColor(turn);
      return {
        kind: "checkmate",
        winner,
        inCheck: true,
        turn,
        label: `Checkmate — ${winner === "white" ? "White" : "Black"} wins`,
      };
    }
    if (this.chess.isStalemate()) {
      return {
        kind: "stalemate",
        inCheck: false,
        turn,
        label: "Draw — Stalemate",
      };
    }
    if (this.chess.isThreefoldRepetition()) {
      return {
        kind: "draw_repetition",
        inCheck,
        turn,
        label: "Draw — Threefold repetition",
      };
    }
    if (this.chess.isInsufficientMaterial()) {
      return {
        kind: "draw_insufficient",
        inCheck: false,
        turn,
        label: "Draw — Insufficient material",
      };
    }
    if (this.chess.isDraw()) {
      return {
        kind: "draw_fifty",
        inCheck,
        turn,
        label: "Draw — 50-move rule",
      };
    }

    return {
      kind: "playing",
      inCheck,
      turn,
      label: inCheck
        ? `${turn === "white" ? "White" : "Black"} to move (Check)`
        : `${turn === "white" ? "White" : "Black"} to move`,
    };
  }

  public isGameOver(): boolean {
    return this.getStatus().kind !== "playing";
  }

  /**
   * Builds a full UCI position command preserving history from initialFen
   * so Stockfish correctly tracks threefold repetition and 50-move draws.
   */
  public getUciPositionCommand(): string {
    const base =
      this.initialFen === STANDARD_START_FEN
        ? "position startpos"
        : `position fen ${this.initialFen}`;
    if (this.history.length === 0) return base;
    return `${base} moves ${this.history.map((m) => m.uci).join(" ")}`;
  }

  public exportPgn(playerColor: CgColor, engineName: string): string {
    const status = this.getStatus();
    const result =
      status.kind === "checkmate"
        ? status.winner === "white"
          ? "1-0"
          : "0-1"
        : status.kind === "playing"
          ? "*"
          : "1/2-1/2";

    const now = new Date();
    const dateStr = `${now.getFullYear()}.${String(now.getMonth() + 1).padStart(2, "0")}.${String(now.getDate()).padStart(2, "0")}`;
    const whiteName = playerColor === "white" ? "You" : engineName;
    const blackName = playerColor === "black" ? "You" : engineName;

    const headers: string[] = [
      `[Event "Chesso Match"]`,
      `[Site "Chesso Desktop"]`,
      `[Date "${dateStr}"]`,
      `[White "${whiteName}"]`,
      `[Black "${blackName}"]`,
      `[Result "${result}"]`,
    ];

    if (this.initialFen !== STANDARD_START_FEN) {
      headers.push(`[SetUp "1"]`);
      headers.push(`[FEN "${this.initialFen}"]`);
    }

    // Build move text preserving initial turn and fullmove number
    const fenParts = this.initialFen.split(/\s+/);
    let currentTurn: "w" | "b" = fenParts[1] === "b" ? "b" : "w";
    let moveNum = Math.max(1, Number.parseInt(fenParts[5] ?? "1", 10) || 1);

    const tokens: string[] = [];
    for (let i = 0; i < this.history.length; i++) {
      const m = this.history[i];
      if (currentTurn === "w") {
        tokens.push(`${moveNum}. ${m.san}`);
        currentTurn = "b";
      } else {
        if (i === 0) {
          tokens.push(`${moveNum}... ${m.san}`);
        } else {
          tokens.push(m.san);
        }
        currentTurn = "w";
        moveNum++;
      }
    }
    tokens.push(result);

    return `${headers.join("\n")}\n\n${tokens.join(" ")}`;
  }
}
