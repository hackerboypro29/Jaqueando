// Team chess helpers (relay rotation + points scoring).
// Relay: one board, teams share a color and teammates rotate moves.
// Ply 0,2,4... are White moves; White's move number is ply/2, so the
// designated White player is white_team[(ply/2) % team_size].
// Ply 1,3,5... are Black moves; designated Black player is
// black_team[((ply-1)/2) % team_size].

export function relayTurn(game) {
  if (!game || game.mode !== 'relay') return null;
  const moves = Array.isArray(game.moves) ? game.moves : [];
  const ply = moves.length;
  const color = ply % 2 === 0 ? 'w' : 'b';
  const team = color === 'w' ? (game.white_team || []) : (game.black_team || []);
  if (!team.length) return null;
  const index = Math.floor(ply / 2) % team.length;
  return { color, playerId: team[index], index, ply };
}

export function teamColorOf(game, userId) {
  if (!game || !userId) return null;
  if ((game.white_team || []).includes(userId)) return 'w';
  if ((game.black_team || []).includes(userId)) return 'b';
  if (game.white_id === userId) return 'w';
  if (game.black_id === userId) return 'b';
  return null;
}

// Points mode: parallel 1v1 boards. Win = 1, draw = 0.5 for each team.
// A board's white player may belong to either team (colors alternate),
// so score by checking which team the board winner belongs to.
export function teamScore(boards, whiteTeam, blackTeam) {
  let white = 0;
  let black = 0;
  let finished = 0;
  for (const board of boards || []) {
    if (board.status !== 'finished' || !board.result) continue;
    finished++;
    if (board.result === '1/2-1/2') { white += 0.5; black += 0.5; continue; }
    const winnerId = board.result === '1-0' ? board.white_id : board.black_id;
    if ((whiteTeam || []).includes(winnerId)) white += 1;
    else if ((blackTeam || []).includes(winnerId)) black += 1;
  }
  return { white, black, finished, total: (boards || []).length };
}
