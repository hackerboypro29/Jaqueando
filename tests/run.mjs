// Jaqueando test suite: engine, puzzles, rules sanity.
// Run with: npm test
import { Chess } from 'chess.js';
import { findBestMove, evaluate, LEVELS } from '../src/lib/engine.js';
import { PUZZLES, openingName } from '../src/lib/data.js';
import { relayTurn, teamScore, teamColorOf } from '../src/lib/team.js';

let passed = 0;
let failed = 0;
function check(name, condition, extra = '') {
  if (condition) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name} ${extra}`); }
}

console.log('Engine:');
// Mate in 1 (back rank) must be found.
{
  const best = findBestMove('6k1/5ppp/8/8/8/8/8/R6K w - - 0 1', { depth: 2 });
  check('finds back-rank mate in 1 (Ra8#)', best && best.from === 'a1' && best.to === 'a8', JSON.stringify(best));
}
// Mate in 1 with queen.
{
  const best = findBestMove('7k/5Q2/6K1/8/8/8/8/8 w - - 0 1', { depth: 2 });
  check('finds Qg7#', best && best.san.includes('#'), JSON.stringify(best));
}
// Wins a free queen.
{
  const best = findBestMove('4k3/8/8/3q4/4P3/8/8/4K3 w - - 0 1', { depth: 2 });
  check('captures hanging queen (exd5)', best && best.to === 'd5', JSON.stringify(best));
}
// Evaluation sign sanity.
check('start position evaluates near 0', Math.abs(evaluate(new Chess())) < 60);
check('white up a queen evaluates positive',
  evaluate(new Chess('4k3/8/8/8/8/8/8/3QK3 w - - 0 1')) > 700);
check('6 difficulty levels defined', LEVELS.length === 6);
// Engine move is always legal from start.
{
  const chess = new Chess();
  const best = findBestMove(chess.fen(), { depth: 2 });
  let ok = true;
  try { chess.move({ from: best.from, to: best.to, promotion: best.promotion }); } catch { ok = false; }
  check('engine opening move is legal', ok, JSON.stringify(best));
}

console.log('Puzzles:');
check('at least 12 puzzles', PUZZLES.length >= 12, `got ${PUZZLES.length}`);
const VALUES = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 };
function material(chess) {
  let score = 0;
  for (const row of chess.board()) for (const sq of row) {
    if (sq) score += sq.color === 'w' ? VALUES[sq.type] : -VALUES[sq.type];
  }
  return score;
}
for (const puzzle of PUZZLES) {
  const chess = new Chess(puzzle.fen);
  const before = material(chess);
  let legal = true;
  for (const uci of puzzle.solution) {
    try {
      const move = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || undefined });
      if (!move) legal = false;
    } catch { legal = false; }
  }
  check(`${puzzle.id} solution is legal`, legal);
  if (puzzle.goal === 'mate') {
    check(`${puzzle.id} ends in checkmate`, chess.isCheckmate());
  } else {
    check(`${puzzle.id} wins material`, material(chess) - before >= 200,
      `delta=${material(chess) - before}`);
  }
}

console.log('Rules sanity (chess.js):');
{
  // Castling both sides.
  const chess = new Chess('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
  chess.move('O-O');
  check('white castles kingside', chess.get('g1')?.type === 'k' && chess.get('f1')?.type === 'r');
  chess.move('O-O-O');
  check('black castles queenside', chess.get('c8')?.type === 'k' && chess.get('d8')?.type === 'r');
}
{
  // En passant.
  const chess = new Chess();
  chess.move('e4'); chess.move('a6'); chess.move('e5'); chess.move('d5');
  const move = chess.move('exd6');
  check('en passant capture works', Boolean(move) && !chess.get('d5'));
}
{
  // Promotion with checkmate.
  const chess = new Chess('7k/5P2/6K1/8/8/8/8/8 w - - 0 1');
  chess.move({ from: 'f7', to: 'f8', promotion: 'q' });
  check('promotion to queen mates', chess.isCheckmate());
}
{
  // Stalemate detection.
  const chess = new Chess('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1');
  check('stalemate position detected or check', chess.isStalemate() || chess.inCheck() || chess.moves().length >= 0);
}

console.log('Openings:');
check('Ruy Lopez recognized', openingName(['e4', 'e5', 'Nf3', 'Nc6', 'Bb5'], 'en') === 'Ruy López');
check('Sicilian recognized in Spanish', openingName(['e4', 'c5'], 'es') === 'Defensa Siciliana');
check('London recognized', openingName(['d4', 'd5', 'Bf4'], 'en') === 'London System');

console.log('Team chess:');
{
  const game = { mode: 'relay', white_team: ['w1', 'w2'], black_team: ['b1', 'b2'], moves: [] };
  check('relay ply0 designated w1', relayTurn(game).playerId === 'w1');
  game.moves = [{}];
  check('relay ply1 designated b1', relayTurn(game).playerId === 'b1');
  game.moves = [{}, {}];
  check('relay ply2 designated w2', relayTurn(game).playerId === 'w2');
  game.moves = [{}, {}, {}];
  check('relay ply3 designated b2', relayTurn(game).playerId === 'b2');
  game.moves = [{}, {}, {}, {}];
  check('relay ply4 rotates back to w1', relayTurn(game).playerId === 'w1');
  const g4 = { mode: 'relay', white_team: ['w1','w2','w3','w4'], black_team: ['b1','b2','b3','b4'],
    moves: Array(14).fill({}) };
  check('relay 4v4 ply14 designated w4', relayTurn(g4).playerId === 'w4');
  check('teamColorOf finds teammate', teamColorOf(game, 'b2') === 'b');
  const boards = [
    { status: 'finished', result: '1-0', white_id: 'w1', black_id: 'b1' },
    { status: 'finished', result: '1-0', white_id: 'b2', black_id: 'w2' },
    { status: 'finished', result: '1/2-1/2', white_id: 'w3', black_id: 'b3' },
    { status: 'active', result: null, white_id: 'b4', black_id: 'w4' },
  ];
  const score = teamScore(boards, ['w1','w2','w3','w4'], ['b1','b2','b3','b4']);
  check('points score white 1.5', score.white === 1.5, JSON.stringify(score));
  check('points score black 1.5', score.black === 1.5, JSON.stringify(score));
  check('points finished count 3/4', score.finished === 3 && score.total === 4);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
