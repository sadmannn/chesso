import { describe, expect, test } from "bun:test";
import { GameManager } from "../src/game";

describe("GameManager", () => {
  test("tracks custom FEN setup, UCI position history, and Undo/Redo", () => {
    const customFen = "4k3/8/8/8/8/8/4P3/4K2R w K - 0 1";
    const gm = new GameManager(customFen);

    expect(gm.getTurn()).toBe("white");
    expect(gm.getUciPositionCommand()).toBe(`position fen ${customFen}`);

    const m1 = gm.makeMove("e1", "g1"); // White castles kingside
    expect(m1?.san).toBe("O-O");
    expect(m1?.isCastle).toBe(true);

    const m2 = gm.makeMove("e8", "d7");
    expect(m2?.san).toBe("Kd7");

    expect(gm.getUciPositionCommand()).toBe(`position fen ${customFen} moves e1g1 e8d7`);
    expect(gm.canUndo()).toBe(true);

    gm.undo(2);
    expect(gm.getFen()).toBe(customFen);
    expect(gm.canRedo()).toBe(true);

    gm.redo(1);
    expect(gm.getHistory().length).toBe(1);
    expect(gm.getTurn()).toBe("black");
  });

  test("detects pawn promotion moves accurately", () => {
    const promoFen = "3rk3/4P3/8/8/8/8/8/4K3 w - - 0 1";
    const gm = new GameManager(promoFen);

    expect(gm.isPromotionMove("e7", "e8")).toBe(false); // Blocked by Black King on e8
    expect(gm.isPromotionMove("e7", "d8")).toBe(true); // Captures rook on d8 with promotion

    const rec = gm.makeMove("e7", "d8", "q");
    expect(rec?.promotion).toBe("q");
    expect(rec?.san).toBe("exd8=Q+");
    expect(rec?.isCheck).toBe(true);
  });

  test("detects checkmate and stalemate", () => {
    const mateInOne = "6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1";
    const gm = new GameManager(mateInOne);
    const rec = gm.makeMove("d1", "d8");
    expect(rec?.isCheckmate).toBe(true);
    const status = gm.getStatus();
    expect(status.kind).toBe("checkmate");
    expect(status.winner).toBe("white");

    const stalemateFen = "7k/5Q2/6K1/8/8/8/8/8 b - - 0 1";
    const gmStale = new GameManager(stalemateFen);
    expect(gmStale.getStatus().kind).toBe("stalemate");
  });

  test("exports PGN with SetUp and FEN headers for custom black-to-move positions", () => {
    const blackStart = "4k3/4p3/8/8/8/8/4P3/4K3 b - - 0 1";
    const gm = new GameManager(blackStart);
    gm.makeMove("e7", "e5");
    gm.makeMove("e2", "e4");

    const pgn = gm.exportPgn("black", "Stockfish 19 (Max)");
    expect(pgn).toContain('[SetUp "1"]');
    expect(pgn).toContain(`[FEN "${blackStart}"]`);
    expect(pgn).toContain('[White "Stockfish 19 (Max)"]');
    expect(pgn).toContain('[Black "You"]');
    expect(pgn).toContain("1... e5 2. e4 *");
  });

  test("supports White-to-move custom setup when player is Black (AI makes first move) and Black-to-move setup", () => {
    // Player chooses Black on a White-to-move custom position -> White AI moves first
    const whiteToMoveCustom = "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1";
    const gmWhiteFirst = new GameManager(whiteToMoveCustom);
    expect(gmWhiteFirst.getTurn()).toBe("white");
    expect(gmWhiteFirst.getUciPositionCommand()).toBe(`position fen ${whiteToMoveCustom}`);

    const aiOpening = gmWhiteFirst.makeUciMove("e2e4");
    expect(aiOpening?.san).toBe("e4");
    expect(gmWhiteFirst.getTurn()).toBe("black");
    expect(gmWhiteFirst.getUciPositionCommand()).toBe(`position fen ${whiteToMoveCustom} moves e2e4`);

    // Player chooses Black on a Black-to-move custom position -> player moves first, then AI replies
    const blackToMoveCustom = "4k3/4p3/8/8/4P3/8/8/4K3 b - - 0 1";
    const gmBlackFirst = new GameManager(blackToMoveCustom);
    expect(gmBlackFirst.getTurn()).toBe("black");
    expect(gmBlackFirst.getUciPositionCommand()).toBe(`position fen ${blackToMoveCustom}`);
  });
});
