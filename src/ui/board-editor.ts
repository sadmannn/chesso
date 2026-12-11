import { Chess } from "chess.js";
import type { Api as CgApi } from "chessground/api";
import type * as cg from "chessground/types";
import {
  type BoardMap,
  type CastlingRights,
  type CgColor,
  type CgRole,
  type Color,
  type EditorPiece,
  type ValidationResult,
  STANDARD_START_FEN,
} from "../types";
import {
  buildFen,
  getAvailableCastling,
  getValidEnPassantSquares,
  parseFenToBoardState,
  sanitizeCastling,
  validatePosition,
} from "../validator";

export type EditorTool =
  | { kind: "move" }
  | { kind: "erase" }
  | { kind: "piece"; color: CgColor; role: CgRole };

export interface EditorStateSnapshot {
  fen: string;
  turn: Color;
  castling: CastlingRights;
  availableCastling: CastlingRights;
  enPassant: string;
  validEnPassantSquares: string[];
  validation: ValidationResult;
  alreadyEndedNote: string | null;
}

export class BoardEditorController {
  private cg: CgApi;
  private boardEl: HTMLElement;
  private active = false;
  private tool: EditorTool = { kind: "move" };
  private turn: Color = "w";
  private castling: CastlingRights = { K: true, Q: true, k: true, q: true };
  private prevAvailableCastling: CastlingRights = { K: true, Q: true, k: true, q: true };
  private enPassant = "-";
  private isPainting = false;
  private lastPaintedSq: string | null = null;
  private onChange: (snapshot: EditorStateSnapshot) => void;

  constructor(
    cgApi: CgApi,
    boardEl: HTMLElement,
    onChange: (snapshot: EditorStateSnapshot) => void
  ) {
    this.cg = cgApi;
    this.boardEl = boardEl;
    this.onChange = onChange;

    this.bindBoardPointers();
  }

  public isActive(): boolean {
    return this.active;
  }

  public getTool(): EditorTool {
    return this.tool;
  }

  public setTool(tool: EditorTool): void {
    this.tool = tool;
    if (this.active) {
      this.applyChessgroundEditorConfig();
    }
  }

  public enter(fromFen: string): EditorStateSnapshot {
    this.active = true;
    const parsed = parseFenToBoardState(fromFen) ?? parseFenToBoardState(STANDARD_START_FEN)!;
    this.turn = parsed.turn;
    this.prevAvailableCastling = getAvailableCastling(parsed.pieces);
    this.castling = sanitizeCastling(parsed.pieces, parsed.castling);
    this.enPassant = parsed.enPassant;

    this.cg.set({
      fen: buildFen(parsed.pieces, this.turn, this.castling, this.enPassant),
      lastMove: undefined,
      check: false,
      selected: undefined,
      autoCastle: false,
      drawable: { enabled: false, visible: false },
      animation: { enabled: false },
      premovable: { enabled: false },
      highlight: { lastMove: false, check: false },
      events: {
        change: () => {
          if (this.active) this.handlePiecesMutated();
        },
      },
    });
    this.applyChessgroundEditorConfig();
    return this.emitSnapshot();
  }

  public exit(): void {
    this.active = false;
    this.isPainting = false;
    this.lastPaintedSq = null;
  }

  public setTurn(turn: Color): void {
    this.turn = turn;
    this.enPassant = "-";
    this.emitSnapshot();
  }

  public setCastlingFlag(flag: keyof CastlingRights, enabled: boolean): void {
    this.castling = { ...this.castling, [flag]: enabled };
    this.emitSnapshot();
  }

  public setEnPassant(sq: string): void {
    this.enPassant = sq || "-";
    this.emitSnapshot();
  }

  public loadStandardPosition(): void {
    this.loadFenIntoEditor(STANDARD_START_FEN);
  }

  public loadKingsOnly(): void {
    this.loadFenIntoEditor("4k3/8/8/8/8/8/8/4K3 w - - 0 1");
  }

  public clearBoard(): void {
    this.turn = "w";
    this.prevAvailableCastling = { K: false, Q: false, k: false, q: false };
    this.castling = { K: false, Q: false, k: false, q: false };
    this.enPassant = "-";
    this.cg.set({ fen: "8/8/8/8/8/8/8/8" });
    this.emitSnapshot();
  }

  public loadFenIntoEditor(fen: string): boolean {
    const parsed = parseFenToBoardState(fen);
    if (!parsed) return false;
    this.turn = parsed.turn;
    this.prevAvailableCastling = getAvailableCastling(parsed.pieces);
    this.castling = sanitizeCastling(parsed.pieces, parsed.castling);
    this.enPassant = parsed.enPassant;
    this.cg.set({
      fen: buildFen(parsed.pieces, this.turn, this.castling, this.enPassant),
    });
    this.emitSnapshot();
    return true;
  }

  public startPaletteDrag(piece: EditorPiece, event: MouseEvent | TouchEvent): void {
    if (!this.active) return;
    this.cg.dragNewPiece(piece as cg.Piece, event as cg.MouchEvent, true);
  }

  public getSnapshot(): EditorStateSnapshot {
    const pieces = this.readBoardMap();
    const availableCastling = getAvailableCastling(pieces);
    this.castling = sanitizeCastling(pieces, this.castling);
    const validEp = getValidEnPassantSquares(pieces, this.turn);
    if (this.enPassant !== "-" && !validEp.includes(this.enPassant)) {
      this.enPassant = "-";
    }

    const validation = validatePosition(pieces, this.turn, this.castling, this.enPassant);
    let alreadyEndedNote: string | null = null;

    if (validation.valid) {
      try {
        const testGame = new Chess(validation.fen);
        if (testGame.isCheckmate()) {
          alreadyEndedNote = "This position is already checkmate.";
        } else if (testGame.isStalemate()) {
          alreadyEndedNote = "This position is already stalemate (no legal moves).";
        } else if (testGame.isInsufficientMaterial()) {
          validation.warnings.push("Insufficient mating material (draw).");
        }
      } catch {
        validation.valid = false;
        validation.errors.push("Position could not be parsed as a legal chess FEN.");
      }
    }

    return {
      fen: validation.fen,
      turn: this.turn,
      castling: { ...this.castling },
      availableCastling,
      enPassant: this.enPassant,
      validEnPassantSquares: validEp,
      validation,
      alreadyEndedNote,
    };
  }

  private emitSnapshot(): EditorStateSnapshot {
    const snap = this.getSnapshot();
    this.onChange(snap);
    return snap;
  }

  private readBoardMap(): BoardMap {
    const map: BoardMap = new Map();
    for (const [sq, p] of this.cg.state.pieces.entries()) {
      map.set(sq, { color: p.color as CgColor, role: p.role as CgRole });
    }
    return map;
  }

  private handlePiecesMutated(): void {
    const pieces = this.readBoardMap();
    const avail = getAvailableCastling(pieces);
    const next: CastlingRights = {
      K: avail.K ? (this.prevAvailableCastling.K ? this.castling.K : true) : false,
      Q: avail.Q ? (this.prevAvailableCastling.Q ? this.castling.Q : true) : false,
      k: avail.k ? (this.prevAvailableCastling.k ? this.castling.k : true) : false,
      q: avail.q ? (this.prevAvailableCastling.q ? this.castling.q : true) : false,
    };
    this.castling = next;
    this.prevAvailableCastling = avail;
    this.emitSnapshot();
  }

  private applyChessgroundEditorConfig(): void {
    const isMove = this.tool.kind === "move";
    this.cg.set({
      movable: {
        free: isMove,
        color: isMove ? "both" : undefined,
        dests: undefined,
        showDests: false,
        events: {
          after: undefined,
          afterNewPiece: undefined,
        },
      },
      selectable: {
        enabled: isMove,
      },
      draggable: {
        enabled: isMove,
        deleteOnDropOff: true,
        showGhost: true,
      },
    });
    this.boardEl.dataset.editorTool = this.tool.kind;
  }

  private applyToolAtPoint(clientX: number, clientY: number, isInitialClick: boolean): void {
    const key = this.cg.getKeyAtDomPos([clientX, clientY]);
    if (!key) return;
    if (!isInitialClick && key === this.lastPaintedSq) return;
    this.lastPaintedSq = key;

    const current = this.cg.state.pieces.get(key);

    if (this.tool.kind === "erase") {
      if (current) {
        this.cg.setPieces(new Map([[key, undefined]]));
        this.handlePiecesMutated();
      }
      return;
    }

    if (this.tool.kind === "piece") {
      // Clicking an identical piece toggles/removes it on initial click
      if (
        isInitialClick &&
        current &&
        current.color === this.tool.color &&
        current.role === this.tool.role
      ) {
        this.cg.setPieces(new Map([[key, undefined]]));
      } else {
        // When placing a King, keep UX clean by allowing replacement (validator flags duplicates too)
        this.cg.setPieces(
          new Map([[key, { color: this.tool.color, role: this.tool.role }]])
        );
      }
      this.handlePiecesMutated();
    }
  }

  private bindBoardPointers(): void {
    this.boardEl.addEventListener(
      "pointerdown",
      (e: PointerEvent) => {
        if (!this.active) return;

        // Right-click always erases square cleanly in editor mode
        if (e.button === 2) {
          e.preventDefault();
          e.stopPropagation();
          const key = this.cg.getKeyAtDomPos([e.clientX, e.clientY]);
          if (key && this.cg.state.pieces.has(key)) {
            this.cg.setPieces(new Map([[key, undefined]]));
            this.handlePiecesMutated();
          }
          return;
        }

        if (e.button !== 0 || this.tool.kind === "move") return;
        e.preventDefault();
        e.stopPropagation();
        this.isPainting = true;
        this.lastPaintedSq = null;
        this.applyToolAtPoint(e.clientX, e.clientY, true);
      },
      true
    );

    window.addEventListener("pointermove", (e: PointerEvent) => {
      if (!this.active || !this.isPainting) return;
      this.applyToolAtPoint(e.clientX, e.clientY, false);
    });

    const stopPainting = () => {
      this.isPainting = false;
      this.lastPaintedSq = null;
    };
    window.addEventListener("pointerup", stopPainting);
    window.addEventListener("pointercancel", stopPainting);

    this.boardEl.addEventListener("contextmenu", (e) => {
      if (this.active) e.preventDefault();
    });
  }
}
