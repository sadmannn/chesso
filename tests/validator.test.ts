import { describe, expect, test } from "bun:test";
import { STANDARD_START_FEN } from "../src/types";
import {
  buildFen,
  getAvailableCastling,
  getValidEnPassantSquares,
  parseFenToBoardState,
  validatePosition,
} from "../src/validator";

describe("Custom Board Position Validator", () => {
  test("accepts standard starting position", () => {
    const parsed = parseFenToBoardState(STANDARD_START_FEN)!;
    expect(parsed).not.toBeNull();
    const res = validatePosition(parsed.pieces, parsed.turn, parsed.castling, parsed.enPassant);
    expect(res.valid).toBe(true);
    expect(res.errors).toHaveLength(0);
    expect(res.fen).toBe(STANDARD_START_FEN);
  });

  test("rejects missing kings and duplicate kings", () => {
    const empty = parseFenToBoardState("8/8/8/8/8/8/8/8 w - - 0 1")!;
    const resEmpty = validatePosition(empty.pieces, "w", empty.castling);
    expect(resEmpty.valid).toBe(false);
    expect(resEmpty.errors.length).toBe(2);

    const dupKing = parseFenToBoardState("4k3/8/8/8/8/8/8/3KK3 w - - 0 1")!;
    const resDup = validatePosition(dupKing.pieces, "w", dupKing.castling);
    expect(resDup.valid).toBe(false);
    expect(resDup.errors.some((e) => e.includes("White has 2 kings"))).toBe(true);
  });

  test("rejects pawns on rank 1 or rank 8", () => {
    const badPawn = parseFenToBoardState("4k2P/8/8/8/8/8/8/4K3 w - - 0 1")!;
    const res = validatePosition(badPawn.pieces, "w", badPawn.castling);
    expect(res.valid).toBe(false);
    expect(res.errors.some((e) => e.includes("rank 1 or rank 8"))).toBe(true);
  });

  test("rejects adjacent kings", () => {
    const adj = parseFenToBoardState("8/8/8/3kK3/8/8/8/8 w - - 0 1")!;
    const res = validatePosition(adj.pieces, "w", adj.castling);
    expect(res.valid).toBe(false);
    expect(res.errors.some((e) => e.includes("adjacent"))).toBe(true);
  });

  test("rejects position when side NOT to move is already in check", () => {
    // White Rook on e4 checks Black King on e8, but it's White's turn -> illegal!
    const illegal = parseFenToBoardState("4k3/8/8/8/4R3/8/8/4K3 w - - 0 1")!;
    const resW = validatePosition(illegal.pieces, "w", illegal.castling);
    expect(resW.valid).toBe(false);
    expect(resW.errors.some((e) => e.includes("Black's king is in check"))).toBe(true);

    // Same board, Black's turn -> legal! Black must respond to check.
    const resB = validatePosition(illegal.pieces, "b", illegal.castling);
    expect(resB.valid).toBe(true);
  });

  test("sanitizes impossible castling rights automatically", () => {
    // White King on e1, only h1 rook present -> only K is available
    const parsed = parseFenToBoardState("4k3/8/8/8/8/8/8/4K2R w KQkq - 0 1")!;
    const avail = getAvailableCastling(parsed.pieces);
    expect(avail).toEqual({ K: true, Q: false, k: false, q: false });
    const fen = buildFen(parsed.pieces, "w", { K: true, Q: true, k: true, q: true });
    expect(fen).toBe("4k3/8/8/8/8/8/8/4K2R w K - 0 1");
  });

  test("detects valid en passant squares accurately", () => {
    const parsed = parseFenToBoardState("4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1")!;
    expect(getValidEnPassantSquares(parsed.pieces, "w")).toEqual(["d6"]);
    expect(getValidEnPassantSquares(parsed.pieces, "b")).toEqual([]);
  });
});
