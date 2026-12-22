// Jaqueando's own chess engine: negamax + alpha-beta pruning,
// piece-square tables, capture quiescence and move ordering.
// Scores are centipawns from White's perspective in evaluate().
import { Chess } from 'chess.js';

const VALUES = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 20000 };

// Piece-square tables (from White's perspective, a8 first).
const PST = {
  p: [0,0,0,0,0,0,0,0, 50,50,50,50,50,50,50,50, 10,10,20,30,30,20,10,10, 5,5,10,25,25,10,5,5, 0,0,0,20,20,0,0,0, 5,-5,-10,0,0,-10,-5,5, 5,10,10,-20,-20,10,10,5, 0,0,0,0,0,0,0,0],
  n: [-50,-40,-30,-30,-30,-30,-40,-50, -40,-20,0,0,0,0,-20,-40, -30,0,10,15,15,10,0,-30, -30,5,15,20,20,15,5,-30, -30,0,15,20,20,15,0,-30, -30,5,10,15,15,10,5,-30, -40,-20,0,5,5,0,-20,-40, -50,-40,-30,-30,-30,-30,-40,-50],
  b: [-20,-10,-10,-10,-10,-10,-10,-20, -10,0,0,0,0,0,0,-10, -10,0,5,10,10,5,0,-10, -10,5,5,10,10,5,5,-10, -10,0,10,10,10,10,0,-10, -10,10,10,10,10,10,10,-10, -10,5,0,0,0,0,5,-10, -20,-10,-10,-10,-10,-10,-10,-20],
  r: [0,0,0,0,0,0,0,0, 5,10,10,10,10,10,10,5, -5,0,0,0,0,0,0,-5, -5,0,0,0,0,0,0,-5, -5,0,0,0,0,0,0,-5, -5,0,0,0,0,0,0,-5, -5,0,0,0,0,0,0,-5, 0,0,0,5,5,0,0,0],
  q: [-20,-10,-10,-5,-5,-10,-10,-20, -10,0,0,0,0,0,0,-10, -10,0,5,5,5,5,0,-10, -5,0,5,5,5,5,0,-5, 0,0,5,5,5,5,0,-5, -10,5,5,5,5,5,0,-10, -10,0,5,0,0,0,0,-10, -20,-10,-10,-5,-5,-10,-10,-20],
  k: [-30,-40,-40,-50,-50,-40,-40,-30, -30,-40,-40,-50,-50,-40,-40,-30, -30,-40,-40,-50,-50,-40,-40,-30, -30,-40,-40,-50,-50,-40,-40,-30, -20,-30,-30,-40,-40,-30,-30,-20, -10,-20,-20,-20,-20,-20,-20,-10, 20,20,0,0,0,0,20,20, 20,30,10,0,0,10,30,20],
};
const KING_END = [-50,-40,-30,-20,-20,-30,-40,-50, -30,-20,-10,0,0,-10,-20,-30, -30,-10,20,30,30,20,-10,-30, -30,-10,30,40,40,30,-10,-30, -30,-10,30,40,40,30,-10,-30, -30,-10,20,30,30,20,-10,-30, -30,-30,0,0,0,0,-30,-30, -50,-30,-30,-30,-30,-30,-30,-50];

// Fast paths use chess.js internal move generation when available
// (public moves() builds SAN strings for every node, which is far too
// slow for search). Falls back to the public API if internals change.
function hasInternals(chess) {
  return typeof chess._moves === 'function'
    && typeof chess._makeMove === 'function'
    && typeof chess._undoMove === 'function';
}
function genMoves(chess) {
  return hasInternals(chess) ? chess._moves() : chess.moves({ verbose: true });
}
function makeMove(chess, move) {
  if (hasInternals(chess)) chess._makeMove(move);
  else chess.move(move);
}
function unmakeMove(chess) {
  if (hasInternals(chess)) chess._undoMove();
  else chess.undo();
}
function squareName(sq) {
  if (typeof sq === 'string') return sq;
  return 'abcdefgh'[sq & 7] + String(8 - (sq >> 4));
}

// Material + piece-square score, centipawns from White's perspective.
// No terminal detection here (search handles mate/stalemate).
function evaluateFast(chess) {
  let score = 0;
  let queens = 0;
  let minorsMajors = 0;
  const pieces = [];
  if (Array.isArray(chess._board)) {
    for (let sq = 0; sq < 128; sq++) {
      if (sq & 0x88) continue;
      const piece = chess._board[sq];
      if (!piece) continue;
      const row = sq >> 4;
      const file = sq & 7;
      pieces.push({ type: piece.type, color: piece.color, row, file });
      if (piece.type === 'q') queens++;
      else if (piece.type !== 'p' && piece.type !== 'k') minorsMajors++;
    }
  } else {
    for (const rowArr of chess.board()) for (const sq of rowArr) {
      if (!sq) continue;
      const file = sq.square.charCodeAt(0) - 97;
      const row = 8 - (sq.square.charCodeAt(1) - 48);
      pieces.push({ type: sq.type, color: sq.color, row, file });
      if (sq.type === 'q') queens++;
      else if (sq.type !== 'p' && sq.type !== 'k') minorsMajors++;
    }
  }
  const endgame = queens === 0 || minorsMajors <= 2;
  for (const piece of pieces) {
    const table = piece.type === 'k' && endgame ? KING_END : PST[piece.type];
    const idx = piece.color === 'w'
      ? piece.row * 8 + piece.file
      : (7 - piece.row) * 8 + piece.file;
    const v = VALUES[piece.type] + table[idx];
    score += piece.color === 'w' ? v : -v;
  }
  return score;
}

export function evaluate(chess) {
  if (chess.isCheckmate()) return chess.turn() === 'w' ? -100000 : 100000;
  if (chess.isStalemate() || chess.isDraw()) return 0;
  return evaluateFast(chess);
}

function orderMoves(moves) {
  for (const m of moves) {
    let s = 0;
    if (m.captured) s += 10 * VALUES[m.captured] - VALUES[m.piece] / 10;
    if (m.promotion) s += VALUES[m.promotion];
    m._order = s;
  }
  moves.sort((a, b) => b._order - a._order);
  return moves;
}

function quiescence(chess, alpha, beta, ply) {
  const inCheck = chess.inCheck();
  if (!inCheck) {
    const standPat = (chess.turn() === 'w' ? 1 : -1) * evaluateFast(chess);
    if (ply >= 8) return standPat;
    if (standPat >= beta) return beta;
    if (standPat > alpha) alpha = standPat;
    if (standPat + 975 < alpha) return alpha; // delta pruning
  } else if (ply >= 10) {
    return (chess.turn() === 'w' ? 1 : -1) * evaluateFast(chess);
  }
  const moves = orderMoves(genMoves(chess).filter((m) => inCheck || m.captured || m.promotion));
  if (inCheck && moves.length === 0) return -100000 + ply;
  for (const move of moves) {
    makeMove(chess, move);
    const score = -quiescence(chess, -beta, -alpha, ply + 1);
    unmakeMove(chess);
    if (score >= beta) return beta;
    if (score > alpha) alpha = score;
  }
  return alpha;
}

let searchDeadline = Infinity;
let nodeCount = 0;
class SearchTimeout extends Error {}

function search(chess, depth, alpha, beta, ply) {
  if ((++nodeCount & 2047) === 0 && Date.now() > searchDeadline) throw new SearchTimeout();
  if (chess._halfMoves >= 100) return 0;
  const moves = orderMoves(genMoves(chess));
  if (moves.length === 0) return chess.inCheck() ? -100000 + ply : 0;
  if (depth === 0) return quiescence(chess, alpha, beta, 0);
  let best = -Infinity;
  for (const move of moves) {
    makeMove(chess, move);
    const score = -search(chess, depth - 1, -beta, -alpha, ply + 1);
    unmakeMove(chess);
    if (score > best) best = score;
    if (best > alpha) alpha = best;
    if (alpha >= beta) break;
  }
  return best;
}

/**
 * Find the best move for the side to move.
 * options: { depth, randomness (centipawn noise), blunderChance 0..1 }
 * Returns { from, to, promotion, san, score } or null if no moves.
 */
export function findBestMove(fen, options = {}) {
  const { depth = 3, randomness = 0, blunderChance = 0, maxMs = 4000 } = options;
  const chess = new Chess(fen);
  const moves = orderMoves(genMoves(chess));
  if (!moves.length) return null;

  const toResult = (move, score) => {
    const from = squareName(move.from);
    const to = squareName(move.to);
    const promotion = move.promotion || undefined;
    let san = from + to;
    try {
      const played = new Chess(fen).move({ from, to, promotion });
      if (played) san = played.san;
    } catch { /* keep coordinate notation */ }
    return { from, to, promotion, san, score };
  };

  if (blunderChance > 0 && Math.random() < blunderChance) {
    return toResult(moves[Math.floor(Math.random() * moves.length)], null);
  }

  const scored = [];
  let alpha = -Infinity;
  searchDeadline = Date.now() + maxMs;
  nodeCount = 0;
  try {
    for (const move of moves) {
      makeMove(chess, move);
      let score = -search(chess, depth - 1, -Infinity, -alpha, 1);
      unmakeMove(chess);
      if (randomness) score += (Math.random() * 2 - 1) * randomness;
      scored.push({ move, score });
      if (score > alpha) alpha = score;
    }
  } catch (err) {
    if (!(err instanceof SearchTimeout)) throw err;
    if (!scored.length) scored.push({ move: moves[0], score: 0 });
  } finally {
    searchDeadline = Infinity;
  }
  scored.sort((a, b) => b.score - a.score);
  const sign = fen.split(' ')[1] === 'w' ? 1 : -1;
  return toResult(scored[0].move, Math.round(scored[0].score * sign));
}

export const LEVELS = [
  { id: 'principiante', elo: 400, depth: 1, randomness: 220, blunderChance: 0.35, es: 'Principiante', en: 'Beginner', name: 'Peón Curioso' },
  { id: 'facil', elo: 800, depth: 1, randomness: 90, blunderChance: 0.15, es: 'Fácil', en: 'Easy', name: 'Caballo Alegre' },
  { id: 'medio', elo: 1200, depth: 2, randomness: 35, blunderChance: 0.04, es: 'Medio', en: 'Medium', name: 'Alfil Serio' },
  { id: 'dificil', elo: 1600, depth: 3, randomness: 12, blunderChance: 0, es: 'Difícil', en: 'Hard', name: 'Torre Firme' },
  { id: 'experto', elo: 2000, depth: 3, randomness: 0, blunderChance: 0, es: 'Experto', en: 'Expert', name: 'Dama Negra' },
  { id: 'maestro', elo: 2300, depth: 4, randomness: 0, blunderChance: 0, es: 'Maestro', en: 'Master', name: 'Rey Sin Corona' },
];
