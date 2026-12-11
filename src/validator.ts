import {
  type BoardMap,
  type CastlingRights,
  type CgColor,
  type Color,
  type EditorPiece,
  type PieceLetter,
  type ValidationResult,
  FILES,
  letterToRole,
  roleToLetter,
  toCgColor,
} from "./types";

function sqToCoords(sq: string): [number, number] | null {
  if (sq.length !== 2) return null;
  const f = sq.charCodeAt(0) - 97; // 'a' -> 0
  const r = sq.charCodeAt(1) - 49; // '1' -> 0
  if (f < 0 || f > 7 || r < 0 || r > 7) return null;
  return [f, r];
}

function coordsToSq(f: number, r: number): string {
  return `${FILES[f]}${r + 1}`;
}

export function parseFenToBoardState(fen: string): {
  pieces: BoardMap;
  turn: Color;
  castling: CastlingRights;
  enPassant: string;
  halfmove: number;
  fullmove: number;
} | null {
  const trimmed = fen.trim();
  if (!trimmed) return null;
  const parts = trimmed.split(/\s+/);
  if (parts.length < 1) return null;

  const placement = parts[0];
  const ranks = placement.split("/");
  if (ranks.length !== 8) return null;

  const pieces: BoardMap = new Map();
  for (let rIdx = 0; rIdx < 8; rIdx++) {
    const rankStr = ranks[rIdx];
    const rankNum = 8 - rIdx;
    let fileIdx = 0;
    for (const ch of rankStr) {
      if (ch >= "1" && ch <= "8") {
        fileIdx += parseInt(ch, 10);
      } else {
        const lower = ch.toLowerCase() as PieceLetter;
        if (!"pnbrqk".includes(lower)) return null;
        if (fileIdx > 7) return null;
        const color: CgColor = ch === ch.toUpperCase() ? "white" : "black";
        const sq = `${FILES[fileIdx]}${rankNum}`;
        pieces.set(sq, { color, role: letterToRole(lower) });
        fileIdx++;
      }
    }
    if (fileIdx !== 8) return null;
  }

  const turnPart = parts[1] ?? "w";
  if (turnPart !== "w" && turnPart !== "b") return null;

  const castlePart = parts[2] ?? "-";
  if (castlePart !== "-" && !/^[KQkq]+$/.test(castlePart)) return null;
  const castling: CastlingRights = {
    K: castlePart.includes("K"),
    Q: castlePart.includes("Q"),
    k: castlePart.includes("k"),
    q: castlePart.includes("q"),
  };

  const epPart = parts[3] ?? "-";
  if (epPart !== "-" && !/^[a-h][36]$/.test(epPart)) return null;

  const halfmove = parts[4] ? Number.parseInt(parts[4], 10) : 0;
  const fullmove = parts[5] ? Number.parseInt(parts[5], 10) : 1;
  if (Number.isNaN(halfmove) || halfmove < 0) return null;
  if (Number.isNaN(fullmove) || fullmove < 1) return null;

  return {
    pieces,
    turn: turnPart,
    castling,
    enPassant: epPart,
    halfmove,
    fullmove,
  };
}

export function getAvailableCastling(pieces: BoardMap): CastlingRights {
  const isPiece = (sq: string, color: CgColor, role: EditorPiece["role"]) => {
    const p = pieces.get(sq);
    return p?.color === color && p?.role === role;
  };
  return {
    K: isPiece("e1", "white", "king") && isPiece("h1", "white", "rook"),
    Q: isPiece("e1", "white", "king") && isPiece("a1", "white", "rook"),
    k: isPiece("e8", "black", "king") && isPiece("h8", "black", "rook"),
    q: isPiece("e8", "black", "king") && isPiece("a8", "black", "rook"),
  };
}

export function sanitizeCastling(pieces: BoardMap, requested: CastlingRights): CastlingRights {
  const avail = getAvailableCastling(pieces);
  return {
    K: avail.K && requested.K,
    Q: avail.Q && requested.Q,
    k: avail.k && requested.k,
    q: avail.q && requested.q,
  };
}

export function getValidEnPassantSquares(pieces: BoardMap, turn: Color): string[] {
  const results: string[] = [];
  if (turn === "w") {
    // Black pawn on rank 5, empty rank 6 & rank 7, adjacent white pawn on rank 5
    for (let f = 0; f < 8; f++) {
      const pawnSq = `${FILES[f]}5`;
      const epSq = `${FILES[f]}6`;
      const originSq = `${FILES[f]}7`;
      const p = pieces.get(pawnSq);
      if (p?.color === "black" && p.role === "pawn" && !pieces.has(epSq) && !pieces.has(originSq)) {
        const left = f > 0 ? pieces.get(`${FILES[f - 1]}5`) : undefined;
        const right = f < 7 ? pieces.get(`${FILES[f + 1]}5`) : undefined;
        const hasCapturer =
          (left?.color === "white" && left.role === "pawn") ||
          (right?.color === "white" && right.role === "pawn");
        if (hasCapturer) results.push(epSq);
      }
    }
  } else {
    // White pawn on rank 4, empty rank 3 & rank 2, adjacent black pawn on rank 4
    for (let f = 0; f < 8; f++) {
      const pawnSq = `${FILES[f]}4`;
      const epSq = `${FILES[f]}3`;
      const originSq = `${FILES[f]}2`;
      const p = pieces.get(pawnSq);
      if (p?.color === "white" && p.role === "pawn" && !pieces.has(epSq) && !pieces.has(originSq)) {
        const left = f > 0 ? pieces.get(`${FILES[f - 1]}4`) : undefined;
        const right = f < 7 ? pieces.get(`${FILES[f + 1]}4`) : undefined;
        const hasCapturer =
          (left?.color === "black" && left.role === "pawn") ||
          (right?.color === "black" && right.role === "pawn");
        if (hasCapturer) results.push(epSq);
      }
    }
  }
  return results;
}

export function buildFen(
  pieces: BoardMap,
  turn: Color,
  castling: CastlingRights,
  enPassant = "-",
  halfmove = 0,
  fullmove = 1
): string {
  const rankStrings: string[] = [];
  for (let r = 8; r >= 1; r--) {
    let empty = 0;
    let row = "";
    for (let f = 0; f < 8; f++) {
      const p = pieces.get(`${FILES[f]}${r}`);
      if (!p) {
        empty++;
      } else {
        if (empty > 0) {
          row += String(empty);
          empty = 0;
        }
        const letter = roleToLetter(p.role);
        row += p.color === "white" ? letter.toUpperCase() : letter;
      }
    }
    if (empty > 0) row += String(empty);
    rankStrings.push(row);
  }

  const cleanCastling = sanitizeCastling(pieces, castling);
  let castleStr = "";
  if (cleanCastling.K) castleStr += "K";
  if (cleanCastling.Q) castleStr += "Q";
  if (cleanCastling.k) castleStr += "k";
  if (cleanCastling.q) castleStr += "q";
  if (!castleStr) castleStr = "-";

  const validEps = getValidEnPassantSquares(pieces, turn);
  const cleanEp = enPassant !== "-" && validEps.includes(enPassant) ? enPassant : "-";

  return `${rankStrings.join("/")} ${turn} ${castleStr} ${cleanEp} ${halfmove} ${fullmove}`;
}

export function isSquareAttacked(pieces: BoardMap, targetSq: string, byColor: CgColor): boolean {
  const coords = sqToCoords(targetSq);
  if (!coords) return false;
  const [tf, tr] = coords;

  // 1. Pawn attacks
  const pawnRank = byColor === "white" ? tr - 1 : tr + 1;
  if (pawnRank >= 0 && pawnRank <= 7) {
    for (const df of [-1, 1]) {
      const pf = tf + df;
      if (pf >= 0 && pf <= 7) {
        const p = pieces.get(coordsToSq(pf, pawnRank));
        if (p && p.color === byColor && p.role === "pawn") return true;
      }
    }
  }

  // 2. Knight attacks
  const knightOffsets = [
    [-2, -1], [-2, 1], [-1, -2], [-1, 2],
    [1, -2], [1, 2], [2, -1], [2, 1],
  ];
  for (const [df, dr] of knightOffsets) {
    const nf = tf + df;
    const nr = tr + dr;
    if (nf >= 0 && nf <= 7 && nr >= 0 && nr <= 7) {
      const p = pieces.get(coordsToSq(nf, nr));
      if (p && p.color === byColor && p.role === "knight") return true;
    }
  }

  // 3. King attacks
  for (let df = -1; df <= 1; df++) {
    for (let dr = -1; dr <= 1; dr++) {
      if (df === 0 && dr === 0) continue;
      const kf = tf + df;
      const kr = tr + dr;
      if (kf >= 0 && kf <= 7 && kr >= 0 && kr <= 7) {
        const p = pieces.get(coordsToSq(kf, kr));
        if (p && p.color === byColor && p.role === "king") return true;
      }
    }
  }

  // 4. Orthogonal sliding (Rook / Queen)
  const orthoDirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  for (const [df, dr] of orthoDirs) {
    let f = tf + df;
    let r = tr + dr;
    while (f >= 0 && f <= 7 && r >= 0 && r <= 7) {
      const p = pieces.get(coordsToSq(f, r));
      if (p) {
        if (p.color === byColor && (p.role === "rook" || p.role === "queen")) return true;
        break;
      }
      f += df;
      r += dr;
    }
  }

  // 5. Diagonal sliding (Bishop / Queen)
  const diagDirs = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
  for (const [df, dr] of diagDirs) {
    let f = tf + df;
    let r = tr + dr;
    while (f >= 0 && f <= 7 && r >= 0 && r <= 7) {
      const p = pieces.get(coordsToSq(f, r));
      if (p) {
        if (p.color === byColor && (p.role === "bishop" || p.role === "queen")) return true;
        break;
      }
      f += df;
      r += dr;
    }
  }

  return false;
}

export function validatePosition(
  pieces: BoardMap,
  turn: Color,
  castling: CastlingRights,
  enPassant = "-"
): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  const whiteKings: string[] = [];
  const blackKings: string[] = [];
  let whitePawns = 0;
  let blackPawns = 0;
  let badRankPawns = 0;

  for (const [sq, piece] of pieces.entries()) {
    if (piece.role === "king") {
      if (piece.color === "white") whiteKings.push(sq);
      else blackKings.push(sq);
    } else if (piece.role === "pawn") {
      if (piece.color === "white") whitePawns++;
      else blackPawns++;
      const rank = sq[1];
      if (rank === "1" || rank === "8") badRankPawns++;
    }
  }

  if (whiteKings.length !== 1) {
    errors.push(
      whiteKings.length === 0
        ? "Place exactly 1 White King on the board."
        : `White has ${whiteKings.length} kings (must be exactly 1).`
    );
  }
  if (blackKings.length !== 1) {
    errors.push(
      blackKings.length === 0
        ? "Place exactly 1 Black King on the board."
        : `Black has ${blackKings.length} kings (must be exactly 1).`
    );
  }
  if (badRankPawns > 0) {
    errors.push("Pawns cannot be placed on rank 1 or rank 8.");
  }

  if (whiteKings.length === 1 && blackKings.length === 1) {
    const wk = sqToCoords(whiteKings[0])!;
    const bk = sqToCoords(blackKings[0])!;
    if (Math.abs(wk[0] - bk[0]) <= 1 && Math.abs(wk[1] - bk[1]) <= 1) {
      errors.push("Kings cannot be placed adjacent to each other.");
    } else {
      // Side NOT to move cannot already be in check
      const moverColor = toCgColor(turn);
      const nonMoverKingSq = turn === "w" ? blackKings[0] : whiteKings[0];
      const nonMoverLabel = turn === "w" ? "Black" : "White";
      const moverLabel = turn === "w" ? "White" : "Black";
      if (isSquareAttacked(pieces, nonMoverKingSq, moverColor)) {
        errors.push(
          `${nonMoverLabel}'s king is in check while it is ${moverLabel}'s turn. Switch side to move or adjust pieces.`
        );
      }
    }
  }

  if (whitePawns > 8) warnings.push(`White has ${whitePawns} pawns (non-standard count).`);
  if (blackPawns > 8) warnings.push(`Black has ${blackPawns} pawns (non-standard count).`);

  const fen = buildFen(pieces, turn, castling, enPassant, 0, 1);

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    fen,
  };
}
