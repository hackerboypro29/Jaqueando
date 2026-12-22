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
  let total = 0;
  for (const board of boards || []) {
    // A board voided by a kick scores nothing and is not counted.
    if (board.status === 'finished' && board.end_reason === 'kicked') continue;
    total++;
    if (board.status !== 'finished' || !board.result) continue;
    finished++;
    if (board.result === '1/2-1/2') { white += 0.5; black += 0.5; continue; }
    // Seat parity tells which team the board's white player is on
    // (even seat: white team, odd seat: black team), so scoring
    // still works after a player is kicked off the rosters.
    if (board.board_index != null) {
      const whitePlayerTeam = board.board_index % 2 === 0 ? 'white' : 'black';
      const winnerTeam = board.result === '1-0'
        ? whitePlayerTeam
        : (whitePlayerTeam === 'white' ? 'black' : 'white');
      if (winnerTeam === 'white') white += 1; else black += 1;
      continue;
    }
    const winnerId = board.result === '1-0' ? board.white_id : board.black_id;
    if ((whiteTeam || []).includes(winnerId)) white += 1;
    else if ((blackTeam || []).includes(winnerId)) black += 1;
  }
  return { white, black, finished, total };
}

// Party admin / late join helpers.

// Which team a late joiner goes to: the smaller team, random
// when equal, never past team_size. Returns 'white' | 'black'.
export function lateJoinTeam(whiteTeam, blackTeam, teamSize, randomValue = Math.random()) {
  const w = (whiteTeam || []).length;
  const b = (blackTeam || []).length;
  let team;
  if (w < b) team = 'white';
  else if (b < w) team = 'black';
  else team = randomValue < 0.5 ? 'white' : 'black';
  if (team === 'white' && w >= teamSize) team = 'black';
  if (team === 'black' && b >= teamSize) team = 'white';
  return team;
}

// Empty seats left in the party (limit is 2*team_size players).
export function emptySeats(playerCount, teamSize) {
  return Math.max(0, teamSize * 2 - (playerCount || 0));
}

// Points substitutes: players with no counting board yet (their
// seat pair has not formed, or their board was voided by a kick
// and the seat is waiting to be refilled).
export function waitingPlayers(players, boards) {
  const seated = new Set();
  for (const board of boards || []) {
    if (board.status === 'finished' && board.end_reason === 'kicked') continue;
    if (board.white_id) seated.add(board.white_id);
    if (board.black_id) seated.add(board.black_id);
  }
  return (players || []).filter((p) => !seated.has(p.user_id ?? p));
}

// Invite link for a party code, e.g. https://…/Jaqueando/#/online?team=ABC123
export function teamInviteLink(origin, pathname, code) {
  return `${origin}${pathname}#/online?team=${encodeURIComponent(code || '')}`;
}

// Where a relay late joiner is inserted in the team array so
// they take that team's next move (instead of waiting a full
// rotation). ply = moves already played in the game.
export function relayInsertIndex(ply, color, teamLength) {
  const movesMade = color === 'w' ? Math.ceil(ply / 2) : Math.floor(ply / 2);
  return movesMade % (teamLength + 1);
}
