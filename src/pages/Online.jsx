import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import Board from '../components/Board.jsx';
import { PlayerBar, MoveList, Avatar } from '../components/Shared.jsx';
import { supabase, supabaseConfigured } from '../lib/supabase.js';
import { TIME_CONTROLS, openingName } from '../lib/data.js';
import { playSound } from '../lib/util.js';
import { t } from '../lib/i18n.js';
import { relayTurn, teamColorOf, teamScore } from '../lib/team.js';

function normalizeRow(data) {
  if (!data) return null;
  return Array.isArray(data) ? data[0] || null : data;
}

export default function Online({ lang, settings, user, profile, navigate }) {
  const [tcId, setTcId] = useState('5+0');
  const [phase, setPhase] = useState('lobby'); // lobby | searching | game
  const [game, setGame] = useState(null);
  const [profiles, setProfiles] = useState({});
  const [chat, setChat] = useState([]);
  const [chatText, setChatText] = useState('');
  const [joinCode, setJoinCode] = useState('');
  const [error, setError] = useState('');
  const [now, setNow] = useState(Date.now());
  const [opponentOnline, setOpponentOnline] = useState(false);
  const [resumeGame, setResumeGame] = useState(null);
  const [teamMode, setTeamMode] = useState('relay');
  const [teamSize, setTeamSize] = useState(2);
  const [teamMatch, setTeamMatch] = useState(null);
  const [teamPlayers, setTeamPlayers] = useState([]);
  const [teamGames, setTeamGames] = useState([]);
  const [teamJoinCode, setTeamJoinCode] = useState('');
  const [queueCount, setQueueCount] = useState(null);
  const [resumeTeam, setResumeTeam] = useState(null);
  const [orientationOverride, setOrientationOverride] = useState(null);
  const gameRef = useRef(null);
  gameRef.current = game;

  const myColor = game && user ? teamColorOf(game, user.id) : null;
  const isRelay = game?.mode === 'relay';
  const isTeamGame = game?.mode === 'relay' || game?.mode === 'points';
  const relay = isRelay ? relayTurn(game) : null;
  const myRelayTurn = Boolean(relay && user && relay.playerId === user.id);
  const orientation = orientationOverride || myColor || 'w';
  const chess = useMemo(() => {
    try { return new Chess(game?.fen); } catch { return new Chess(); }
  }, [game?.fen]);
  const sans = useMemo(() => {
    if (!game?.pgn) return [];
    try { const c = new Chess(); c.loadPgn(game.pgn); return c.history(); } catch { return []; }
  }, [game?.pgn]);
  const lastMove = useMemo(() => {
    const moves = Array.isArray(game?.moves) ? game.moves : [];
    const last = moves[moves.length - 1];
    return last ? { from: last.from, to: last.to } : null;
  }, [game?.moves]);

  const loadProfiles = useCallback(async (g) => {
    if (!g) return;
    const ids = [...new Set([g.white_id, g.black_id,
      ...(g.white_team || []), ...(g.black_team || [])].filter(Boolean))];
    const { data } = await supabase.from('jaq_profiles').select('*').in('id', ids);
    if (data) {
      const map = {};
      for (const p of data) map[p.id] = p;
      setProfiles((prev) => ({ ...prev, ...map }));
    }
  }, []);

  const openGame = useCallback(async (g) => {
    setGame(g);
    setPhase('game');
    setOrientationOverride(null);
    loadProfiles(g);
    if (g.team_match_id) {
      supabase.from('jaq_team_matches').select('*').eq('id', g.team_match_id).single()
        .then(({ data: match }) => { if (match) setTeamMatch(match); });
    }
    const { data } = await supabase.from('jaq_chat_messages')
      .select('*').eq('game_id', g.id).order('created_at', { ascending: true }).limit(100);
    setChat(data || []);
    playSound('start', settings.sound);
  }, [loadProfiles, settings.sound]);

  // Offer to resume an active game.
  useEffect(() => {
    if (!supabaseConfigured || !user) return;
    supabase.from('jaq_games').select('*')
      .or(`white_id.eq.${user.id},black_id.eq.${user.id}`)
      .in('status', ['active', 'waiting'])
      .order('created_at', { ascending: false }).limit(1)
      .then(({ data }) => { if (data && data[0]) setResumeGame(data[0]); });
    supabase.from('jaq_team_players').select('match_id, jaq_team_matches(*)')
      .eq('user_id', user.id).order('joined_at', { ascending: false }).limit(5)
      .then(({ data }) => {
        const row = (data || []).find((r) => r.jaq_team_matches
          && ['waiting', 'active'].includes(r.jaq_team_matches.status));
        if (row) setResumeTeam(row.jaq_team_matches);
      });
  }, [user]);

  // Realtime: game row + chat + presence.
  useEffect(() => {
    if (!game?.id || !user) return;
    const channel = supabase.channel(`jaq-game-${game.id}`, { config: { presence: { key: user.id } } });
    channel
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'jaq_games', filter: `id=eq.${game.id}` },
        (payload) => {
          setGame(payload.new);
          loadProfiles(payload.new);
          if (payload.new.status === 'finished') playSound('end', settings.sound);
        })
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'jaq_chat_messages', filter: `game_id=eq.${game.id}` },
        (payload) => setChat((prev) => prev.some((m) => m.id === payload.new.id) ? prev : [...prev, payload.new]))
      .on('presence', { event: 'sync' }, () => {
        const state = channel.presenceState();
        const g = gameRef.current;
        const oppId = g ? (g.white_id === user.id ? g.black_id : g.white_id) : null;
        setOpponentOnline(Boolean(oppId && state[oppId]));
      })
      .subscribe(async (status) => {
        if (status === 'SUBSCRIBED') await channel.track({ online_at: new Date().toISOString() });
      });
    return () => { supabase.removeChannel(channel); };
  }, [game?.id, user, loadProfiles, settings.sound]);

  // Clock ticking + timeout claims.
  useEffect(() => {
    if (!game || game.status !== 'active') return;
    const iv = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(iv);
  }, [game?.id, game?.status]);

  const tc = TIME_CONTROLS.find((x) => x.id === (game?.time_control || tcId)) || TIME_CONTROLS[3];
  const liveClocks = useMemo(() => {
    if (!game) return { w: null, b: null };
    if (!tc.baseMs) return { w: null, b: null };
    let { white_ms: w, black_ms: b } = game;
    if (game.status === 'active' && game.last_move_at && sans.length > 0) {
      const elapsed = Math.max(0, now - new Date(game.last_move_at).getTime());
      if (chess.turn() === 'w') w -= elapsed; else b -= elapsed;
    }
    return { w: Math.max(0, w ?? tc.baseMs), b: Math.max(0, b ?? tc.baseMs) };
  }, [game, tc, now, chess, sans.length]);

  const finishGame = useCallback(async (result, reason) => {
    const g = gameRef.current;
    if (!g || g.status === 'finished') return;
    const { data, error: err } = await supabase.rpc('jaq_finish_game', {
      p_game_id: g.id, p_result: result, p_reason: reason,
    });
    if (err) { setError(err.message); return; }
    const row = normalizeRow(data);
    if (row) setGame(row);
  }, []);

  useEffect(() => {
    if (!game || game.status !== 'active' || !tc.baseMs || sans.length === 0) return;
    if (liveClocks.w <= 0) finishGame('0-1', 'timeout');
    else if (liveClocks.b <= 0) finishGame('1-0', 'timeout');
  }, [liveClocks, game, tc, sans.length, finishGame]);

  async function findMatch() {
    setError('');
    setPhase('searching');
    const attempt = async () => {
      const { data, error: err } = await supabase.rpc('jaq_find_match', { p_time_control: tcId });
      if (err) { setError(err.message); setPhase('lobby'); return true; }
      const row = normalizeRow(data);
      if (row && row.id) { openGame(row); return true; }
      return false;
    };
    if (await attempt()) return;
    const iv = setInterval(async () => {
      if (await attempt()) clearInterval(iv);
    }, 3000);
    searchRef.current = iv;
  }
  const searchRef = useRef(null);

  async function cancelSearch() {
    if (searchRef.current) clearInterval(searchRef.current);
    await supabase.from('jaq_queue').delete().eq('user_id', user.id);
    setPhase('lobby');
  }
  useEffect(() => () => { if (searchRef.current) clearInterval(searchRef.current); }, []);

  async function createPrivate() {
    setError('');
    const { data, error: err } = await supabase.rpc('jaq_create_private_game', { p_time_control: tcId });
    if (err) { setError(err.message); return; }
    const row = normalizeRow(data);
    if (row) openGame(row);
  }

  async function joinPrivate() {
    setError('');
    const code = joinCode.trim().toUpperCase();
    if (!code) return;
    const { data, error: err } = await supabase.rpc('jaq_join_private_game', { p_room_code: code });
    if (err) { setError(err.message); return; }
    const row = normalizeRow(data);
    if (row) openGame(row);
  }

  async function makeMove(move) {
    const g = gameRef.current;
    if (!g || g.status !== 'active' || !myColor || chess.turn() !== myColor) return false;
    if (g.mode === 'relay' && relayTurn(g)?.playerId !== user.id) return false;
    const c = new Chess(g.fen);
    let result;
    try { result = c.move(move); } catch { return false; }
    if (!result) return false;
    const moves = [...(Array.isArray(g.moves) ? g.moves : []),
      { from: result.from, to: result.to, promotion: result.promotion || null, san: result.san }];
    let whiteMs = g.white_ms;
    let blackMs = g.black_ms;
    if (tc.baseMs && g.last_move_at && sans.length > 0) {
      const elapsed = Math.max(0, Date.now() - new Date(g.last_move_at).getTime());
      if (myColor === 'w') whiteMs = Math.max(0, whiteMs - elapsed) + tc.incMs;
      else blackMs = Math.max(0, blackMs - elapsed) + tc.incMs;
    } else if (tc.baseMs) {
      if (myColor === 'w') whiteMs += tc.incMs; else blackMs += tc.incMs;
    }
    const optimistic = {
      ...g, fen: c.fen(), pgn: c.pgn(), moves,
      white_ms: whiteMs, black_ms: blackMs, last_move_at: new Date().toISOString(),
      draw_offer_by: null,
    };
    setGame(optimistic);
    playSound(result.captured ? 'capture' : c.inCheck() ? 'check' : 'move', settings.sound);
    const { data, error: err } = await supabase.from('jaq_games')
      .update({
        fen: optimistic.fen, pgn: optimistic.pgn, moves,
        white_ms: whiteMs, black_ms: blackMs,
        last_move_at: optimistic.last_move_at, draw_offer_by: null,
      })
      .eq('id', g.id).eq('fen', g.fen).select().single();
    if (err) {
      setError(err.message);
      const { data: fresh } = await supabase.from('jaq_games').select('*').eq('id', g.id).single();
      if (fresh) setGame(fresh);
      return false;
    }
    if (data) setGame(data);
    if (c.isCheckmate()) finishGame(myColor === 'w' ? '1-0' : '0-1', 'checkmate');
    else if (c.isStalemate()) finishGame('1/2-1/2', 'stalemate');
    else if (c.isDraw() || c.isThreefoldRepetition() || c.isInsufficientMaterial()) finishGame('1/2-1/2', 'draw');
    return true;
  }

  async function sendChat(e) {
    e.preventDefault();
    const body = chatText.trim().slice(0, 300);
    if (!body || !game) return;
    setChatText('');
    const { data, error: err } = await supabase.from('jaq_chat_messages')
      .insert({ game_id: game.id, user_id: user.id, body }).select().single();
    if (err) setError(err.message);
    else if (data) setChat((prev) => prev.some((m) => m.id === data.id) ? prev : [...prev, data]);
  }

  async function updateGame(fields) {
    const { data, error: err } = await supabase.from('jaq_games')
      .update(fields).eq('id', game.id).select().single();
    if (err) setError(err.message);
    else if (data) setGame(data);
  }

  async function acceptRematch() {
    const { data, error: err } = await supabase.rpc('jaq_create_rematch', { p_game_id: game.id });
    if (err) { setError(err.message); return; }
    const row = normalizeRow(data);
    if (row) openGame(row);
  }

  // ---------- Team chess (2v2 / 4v4, relay + points) ----------
  const loadTeamProfiles = useCallback(async (ids) => {
    const clean = [...new Set((ids || []).filter(Boolean))];
    if (!clean.length) return;
    const { data } = await supabase.from('jaq_profiles').select('*').in('id', clean);
    if (data) {
      const map = {};
      for (const pr of data) map[pr.id] = pr;
      setProfiles((prev) => ({ ...prev, ...map }));
    }
  }, []);

  const refreshTeam = useCallback(async (matchId) => {
    const [{ data: match }, { data: players }, { data: games }] = await Promise.all([
      supabase.from('jaq_team_matches').select('*').eq('id', matchId).single(),
      supabase.from('jaq_team_players').select('*').eq('match_id', matchId)
        .order('joined_at', { ascending: true }),
      supabase.from('jaq_games').select('*').eq('team_match_id', matchId)
        .order('board_index', { ascending: true }),
    ]);
    if (match) setTeamMatch(match);
    setTeamPlayers(players || []);
    setTeamGames(games || []);
    loadTeamProfiles([
      ...(players || []).map((x) => x.user_id),
      ...(match?.white_team || []), ...(match?.black_team || []),
    ]);
    return { match, players: players || [], games: games || [] };
  }, [loadTeamProfiles]);

  const openTeamMatch = useCallback(async (match) => {
    setError('');
    const { games } = await refreshTeam(match.id);
    if (match.status === 'active' && match.mode === 'relay' && games[0]) {
      openGame(games[0]);
    } else {
      setPhase('team');
    }
  }, [refreshTeam, openGame]);

  // Poll the team lobby / scoreboard while in team phase.
  useEffect(() => {
    if (phase !== 'team' || !teamMatch?.id) return undefined;
    const iv = setInterval(() => refreshTeam(teamMatch.id), 3000);
    const channel = supabase.channel(`jaq-team-${teamMatch.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'jaq_team_matches', filter: `id=eq.${teamMatch.id}` },
        () => refreshTeam(teamMatch.id))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'jaq_team_players', filter: `match_id=eq.${teamMatch.id}` },
        () => refreshTeam(teamMatch.id))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'jaq_games', filter: `team_match_id=eq.${teamMatch.id}` },
        () => refreshTeam(teamMatch.id))
      .subscribe();
    return () => { clearInterval(iv); supabase.removeChannel(channel); };
  }, [phase, teamMatch?.id, refreshTeam]);

  // Relay match just started while waiting in the lobby: open the board.
  useEffect(() => {
    if (phase === 'team' && teamMatch?.status === 'active'
        && teamMatch.mode === 'relay' && teamGames[0]) {
      openGame(teamGames[0]);
    }
  }, [phase, teamMatch?.status, teamMatch?.mode, teamGames, openGame]);

  async function findTeamMatch() {
    setError('');
    setPhase('team-searching');
    const attempt = async () => {
      const { data, error: err } = await supabase.rpc('jaq_find_team_match', {
        p_mode: teamMode, p_team_size: teamSize, p_time_control: tcId,
      });
      if (err) { setError(err.message); setPhase('lobby'); return true; }
      const row = normalizeRow(data);
      if (row && row.id) { openTeamMatch(row); return true; }
      const { data: count } = await supabase.rpc('jaq_team_queue_count', {
        p_mode: teamMode, p_team_size: teamSize, p_time_control: tcId,
      });
      setQueueCount(typeof count === 'number' ? count : null);
      return false;
    };
    if (await attempt()) return;
    const iv = setInterval(async () => {
      if (await attempt()) clearInterval(iv);
    }, 3000);
    searchRef.current = iv;
  }

  async function cancelTeamSearch() {
    if (searchRef.current) clearInterval(searchRef.current);
    await supabase.rpc('jaq_cancel_team_queue');
    setQueueCount(null);
    setPhase('lobby');
  }

  async function createTeamRoom() {
    setError('');
    const { data, error: err } = await supabase.rpc('jaq_create_team_match', {
      p_mode: teamMode, p_team_size: teamSize, p_time_control: tcId,
    });
    if (err) { setError(err.message); return; }
    const row = normalizeRow(data);
    if (row) openTeamMatch(row);
  }

  async function joinTeamRoom() {
    setError('');
    const code = teamJoinCode.trim().toUpperCase();
    if (!code) return;
    const { data, error: err } = await supabase.rpc('jaq_join_team_match', { p_room_code: code });
    if (err) { setError(err.message); return; }
    const row = normalizeRow(data);
    if (row) openTeamMatch(row);
  }

  async function leaveTeamRoom() {
    if (teamMatch?.status === 'waiting') {
      const { error: err } = await supabase.rpc('jaq_cancel_team_match', { p_match_id: teamMatch.id });
      if (err) { setError(err.message); return; }
    }
    setTeamMatch(null); setTeamPlayers([]); setTeamGames([]);
    setPhase('lobby');
  }

  if (!supabaseConfigured) {
    return (
      <div className="card narrow">
        <h2>🌐 {t(lang, 'playOnline')}</h2>
        <p>{t(lang, 'setupNotice')}</p>
        <button type="button" className="btn btn-primary" onClick={() => navigate('play')}>{t(lang, 'playComputer')}</button>
      </div>
    );
  }
  if (!user) {
    return (
      <div className="card narrow">
        <h2>🌐 {t(lang, 'playOnline')}</h2>
        <p>{t(lang, 'needAccount')}</p>
        <div className="btn-row">
          <button type="button" className="btn btn-primary" onClick={() => navigate('signup')}>{t(lang, 'signup')}</button>
          <button type="button" className="btn btn-ghost" onClick={() => navigate('login')}>{t(lang, 'login')}</button>
        </div>
      </div>
    );
  }

  if (phase === 'team' && teamMatch) {
    const needed = teamMatch.team_size * 2;
    const score = teamScore(teamGames, teamMatch.white_team, teamMatch.black_team);
    const myTeam = (teamMatch.white_team || []).includes(user.id) ? 'white'
      : (teamMatch.black_team || []).includes(user.id) ? 'black' : null;
    const roster = (ids, label) => (
      <div className="team-roster">
        <h3>{label}</h3>
        {(ids || []).map((id) => (
          <p key={id} className={id === user.id ? 'team-me' : ''}>
            <Avatar name={profiles[id]?.username} color={profiles[id]?.avatar_color} size={24} />{' '}
            {profiles[id]?.username || '♞'}{id === user.id ? ` (${t(lang, 'yourTeam')})` : ''}
          </p>
        ))}
        {(!ids || ids.length === 0) && <p className="muted">—</p>}
      </div>
    );
    return (
      <div className="card narrow team-lobby">
        <h2>⚔️ {t(lang, 'teamChess')} {teamMatch.team_size}v{teamMatch.team_size}</h2>
        <p className="muted">{t(lang, teamMatch.mode)} · {teamMatch.time_control}</p>
        {error && <p className="form-error">{error}</p>}
        {teamMatch.status === 'waiting' && (
          <>
            <p className="searching-pulse">
              {t(lang, 'waitingPlayers')} {teamPlayers.length}/{needed} {t(lang, 'playersWaiting')}
            </p>
            {teamMatch.room_code && (
              <button type="button" className="btn btn-gold btn-block"
                onClick={() => navigator.clipboard && navigator.clipboard.writeText(teamMatch.room_code)}>
                {t(lang, 'copyCode')}: {teamMatch.room_code}
              </button>
            )}
            <div className="team-players">
              {teamPlayers.map((pl) => (
                <p key={pl.user_id}>
                  <Avatar name={profiles[pl.user_id]?.username} color={profiles[pl.user_id]?.avatar_color} size={24} />{' '}
                  {profiles[pl.user_id]?.username || '♞'}
                </p>
              ))}
            </div>
            <button type="button" className="btn btn-ghost btn-block" onClick={leaveTeamRoom}>
              {t(lang, 'leaveRoom')}
            </button>
          </>
        )}
        {teamMatch.status !== 'waiting' && (
          <>
            <div className="team-rosters">
              {roster(teamMatch.white_team, `♔ ${t(lang, 'whiteTeam')}`)}
              {roster(teamMatch.black_team, `♚ ${t(lang, 'blackTeam')}`)}
            </div>
            {teamMatch.mode === 'points' && (
              <>
                <h3>🏆 {t(lang, 'teamScore')}: {score.white} — {score.black}
                  <span className="muted"> ({score.finished}/{score.total})</span></h3>
                <div className="team-boards">
                  {teamGames.map((g) => {
                    const mine = g.white_id === user.id || g.black_id === user.id;
                    return (
                      <div key={g.id} className={`team-board-row ${mine ? 'team-me' : ''}`}>
                        <span>{t(lang, 'board')} {(g.board_index ?? 0) + 1}:{' '}
                          {profiles[g.white_id]?.username || t(lang, 'white')} vs{' '}
                          {profiles[g.black_id]?.username || t(lang, 'black')}
                          {g.status === 'finished' ? ` · ${g.result}` : ''}</span>
                        {mine && (
                          <button type="button" className="btn btn-primary btn-small"
                            onClick={() => openGame(g)}>{t(lang, 'openBoard')}</button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </>
            )}
            {teamMatch.mode === 'relay' && teamGames[0] && (
              <button type="button" className="btn btn-primary btn-block"
                onClick={() => openGame(teamGames[0])}>{t(lang, 'openBoard')}</button>
            )}
            <button type="button" className="btn btn-ghost btn-block"
              onClick={() => { setTeamMatch(null); setPhase('lobby'); }}>
              {t(lang, 'newGame')}
            </button>
          </>
        )}
      </div>
    );
  }

  if (phase !== 'game' || !game) {
    return (
      <div className="card narrow">
        <h2>🌐 {t(lang, 'playOnline')}</h2>
        <p className="muted">{t(lang, 'friendlyNote')}</p>
        {error && <p className="form-error">{error}</p>}
        {resumeTeam && phase === 'lobby' && (
          <button type="button" className="btn btn-gold btn-block" onClick={() => openTeamMatch(resumeTeam)}>
            ▶ {t(lang, 'resumeTeam')} ({resumeTeam.team_size}v{resumeTeam.team_size} · {t(lang, resumeTeam.mode)})
          </button>
        )}
        {resumeGame && phase === 'lobby' && !resumeGame.team_match_id && (
          <button type="button" className="btn btn-gold btn-block" onClick={() => openGame(resumeGame)}>
            ▶ {lang === 'en' ? 'Resume your active game' : 'Continuar tu partida activa'}
          </button>
        )}
        <label className="field">
          <span>{t(lang, 'timeControl')}</span>
          <select value={tcId} onChange={(e) => setTcId(e.target.value)} disabled={phase === 'searching'}>
            {TIME_CONTROLS.filter((x) => x.id !== 'none').map((x) => (
              <option key={x.id} value={x.id}>{x[lang]}</option>
            ))}
          </select>
        </label>
        {phase === 'searching' || phase === 'team-searching' ? (
          <>
            <p className="searching-pulse">♞ {phase === 'team-searching'
              ? `${t(lang, 'teamSearching')}${queueCount != null ? ` (${queueCount}/${teamSize * 2})` : ''}`
              : t(lang, 'searching')}</p>
            <button type="button" className="btn btn-ghost btn-block"
              onClick={phase === 'team-searching' ? cancelTeamSearch : cancelSearch}>
              {t(lang, 'cancelSearch')}
            </button>
          </>
        ) : (
          <>
            <button type="button" className="btn btn-primary btn-block" onClick={findMatch}>⚔️ {t(lang, 'findMatch')}</button>
            <div className="divider"><span>{lang === 'en' ? 'or play a friend' : 'o juega con un amigo'}</span></div>
            <button type="button" className="btn btn-ghost btn-block" onClick={createPrivate}>🔑 {t(lang, 'createPrivate')}</button>
            <form className="inline-form" onSubmit={(e) => { e.preventDefault(); joinPrivate(); }}>
              <input value={joinCode} onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                placeholder={t(lang, 'roomCode')} maxLength={8} aria-label={t(lang, 'roomCode')} />
              <button type="submit" className="btn btn-ghost">{t(lang, 'joinPrivate')}</button>
            </form>
            <div className="divider"><span>⚔️ {t(lang, 'teamChess')}</span></div>
            <div className="team-selectors">
              <label className="field">
                <span>{t(lang, 'teamMode')}</span>
                <select value={teamMode} onChange={(e) => setTeamMode(e.target.value)}>
                  <option value="relay">{t(lang, 'relay')}</option>
                  <option value="points">{t(lang, 'points')}</option>
                </select>
              </label>
              <label className="field">
                <span>{t(lang, 'teamSize')}</span>
                <select value={teamSize} onChange={(e) => setTeamSize(Number(e.target.value))}>
                  <option value={2}>2 vs 2</option>
                  <option value={4}>4 vs 4</option>
                </select>
              </label>
            </div>
            <p className="muted">{t(lang, teamMode === 'relay' ? 'relayNote' : 'pointsNote')}</p>
            <button type="button" className="btn btn-primary btn-block" onClick={findTeamMatch}>
              ⚔️ {t(lang, 'findTeam')} ({teamSize}v{teamSize})
            </button>
            <button type="button" className="btn btn-ghost btn-block" onClick={createTeamRoom}>
              🔑 {t(lang, 'createTeamRoom')}
            </button>
            <form className="inline-form" onSubmit={(e) => { e.preventDefault(); joinTeamRoom(); }}>
              <input value={teamJoinCode} onChange={(e) => setTeamJoinCode(e.target.value.toUpperCase())}
                placeholder={t(lang, 'roomCode')} maxLength={8} aria-label={t(lang, 'roomCode')} />
              <button type="submit" className="btn btn-ghost">{t(lang, 'joinTeamRoom')}</button>
            </form>
          </>
        )}
      </div>
    );
  }

  const whiteProfile = profiles[game.white_id];
  const blackProfile = profiles[game.black_id];
  const eloFor = (p) => {
    if (!p) return '';
    const cat = tc.category;
    return ` · ${p[`elo_${cat}`] ?? p.elo_overall}`;
  };
  const nameFor = (color) => {
    if (isRelay) {
      const ids = color === 'w' ? (game.white_team || []) : (game.black_team || []);
      const names = ids.map((id) => profiles[id]?.username).filter(Boolean);
      return names.length ? names.join(' + ') : (color === 'w' ? t(lang, 'whiteTeam') : t(lang, 'blackTeam'));
    }
    const p = color === 'w' ? whiteProfile : blackProfile;
    if (!p) return color === 'w' ? t(lang, 'white') : t(lang, 'black');
    return `${p.username}${eloFor(p)}`;
  };
  const drawOfferMine = game.draw_offer_by
    && teamColorOf(game, game.draw_offer_by) === myColor;
  const topColor = orientation === 'w' ? 'b' : 'w';
  const finished = game.status === 'finished';
  const iWon = finished && ((game.result === '1-0' && myColor === 'w') || (game.result === '0-1' && myColor === 'b'));
  const opening = openingName(sans, lang);

  return (
    <div className={`game-layout ${isTeamGame ? 'team-game-layout' : ''}`}>
      <div className="game-main">
        <PlayerBar name={nameFor(topColor)}
          sub={topColor !== myColor ? (opponentOnline ? `🟢 ${t(lang, 'opponentOnline')}` : `⚪ ${t(lang, 'opponentOffline')}`) : ''}
          color={topColor} fen={game.fen} clockMs={liveClocks[topColor]}
          active={game.status === 'active' && chess.turn() === topColor} lang={lang} />
        <div className="board-with-eval">
          <Board fen={game.fen} orientation={orientation} lang={lang}
            interactive={game.status === 'active' && chess.turn() === myColor
              && (!isRelay || myRelayTurn)}
            movableColor={myColor} onMove={makeMove} lastMove={lastMove}
            boardTheme={settings.boardTheme} showCoordinates={settings.coordinates}
            autoQueen={settings.autoQueen} />
        </div>
        <PlayerBar name={nameFor(orientation)} sub={profile ? `@${profile.username}` : ''}
          color={orientation} fen={game.fen} clockMs={liveClocks[orientation]}
          active={game.status === 'active' && chess.turn() === orientation} lang={lang} />
        <p className="game-status" aria-live="polite">
          {game.status === 'waiting'
            ? `${t(lang, 'waitingOpponent')} ${game.room_code || ''}`
            : finished
              ? `${game.result === '1/2-1/2' ? t(lang, 'draw') : iWon ? t(lang, 'youWin') : t(lang, 'youLose')} · ${game.result} · ${game.end_reason || ''}`
              : chess.inCheck() ? t(lang, 'check')
              : isRelay
                ? (myRelayTurn ? t(lang, 'yourTurn')
                   : `${t(lang, 'turnOf')} ${profiles[relay?.playerId]?.username || '♞'}`)
              : chess.turn() === myColor ? t(lang, 'yourTurn') : '…'}
          {opening && <span className="opening-name"> · {opening}</span>}
        </p>
        {error && <p className="form-error">{error}</p>}
        {game.status === 'waiting' && game.room_code && (
          <button type="button" className="btn btn-gold"
            onClick={() => navigator.clipboard && navigator.clipboard.writeText(game.room_code)}>
            {t(lang, 'copyCode')}: {game.room_code}
          </button>
        )}
      </div>

      <aside className="game-side card">
        <div className="versus">
          <span><Avatar name={whiteProfile?.username} color={whiteProfile?.avatar_color} size={28} /> {nameFor('w')}</span>
          <strong>vs</strong>
          <span><Avatar name={blackProfile?.username} color={blackProfile?.avatar_color} size={28} /> {nameFor('b')}</span>
        </div>
        <p className="muted">{tc[lang]} · {t(lang, tc.category)}</p>

        {game.draw_offer_by && !drawOfferMine && !finished && (
          <div className="offer-box">
            <p>🤝 {t(lang, 'drawOffered')}</p>
            <div className="btn-row">
              <button type="button" className="btn btn-primary" onClick={() => finishGame('1/2-1/2', 'drawAgreed')}>{t(lang, 'accept')}</button>
              <button type="button" className="btn btn-ghost" onClick={() => updateGame({ draw_offer_by: null })}>{t(lang, 'decline')}</button>
            </div>
          </div>
        )}
        {!isTeamGame && game.rematch_offer_by && game.rematch_offer_by !== user.id && finished && !game.rematch_game_id && (
          <div className="offer-box">
            <p>🔁 {t(lang, 'rematchOffered')}</p>
            <button type="button" className="btn btn-primary" onClick={acceptRematch}>{t(lang, 'accept')}</button>
          </div>
        )}
        {!isTeamGame && game.rematch_game_id && (
          <button type="button" className="btn btn-gold btn-block" onClick={async () => {
            const { data } = await supabase.from('jaq_games').select('*').eq('id', game.rematch_game_id).single();
            if (data) openGame(data);
          }}>🔁 {t(lang, 'rematch')}</button>
        )}

        <div className="btn-row">
          <button type="button" className="btn btn-ghost" onClick={() => setOrientationOverride(orientation === 'w' ? 'b' : 'w')}>{t(lang, 'flip')}</button>
          {!finished && game.status === 'active' && (
            <>
              <button type="button" className="btn btn-ghost" disabled={Boolean(drawOfferMine)}
                onClick={() => updateGame({ draw_offer_by: user.id })}>{t(lang, 'offerDraw')}</button>
              <button type="button" className="btn btn-danger-ghost"
                onClick={() => finishGame(myColor === 'w' ? '0-1' : '1-0', 'resigned')}>{t(lang, 'resign')}</button>
            </>
          )}
          {finished && !isTeamGame && (
            <button type="button" className="btn btn-primary" disabled={game.rematch_offer_by === user.id}
              onClick={() => updateGame({ rematch_offer_by: user.id })}>{t(lang, 'rematch')}</button>
          )}
        </div>
        {isTeamGame && teamMatch && (
          <button type="button" className="btn btn-gold btn-block"
            onClick={async () => { await refreshTeam(teamMatch.id); setPhase('team'); }}>
            ⚔️ {t(lang, 'backToTeam')}
          </button>
        )}
        {finished && (
          <button type="button" className="btn btn-ghost btn-block" onClick={() => { setGame(null); setPhase('lobby'); }}>
            {t(lang, 'newGame')}
          </button>
        )}

        <h3>{t(lang, 'moves')}</h3>
        <MoveList sans={sans} lang={lang} />

        <h3>{isRelay ? `💬 ${t(lang, 'teamChat')}`
          : game.mode === 'points' ? `💬 ${t(lang, 'boardChat')}` : t(lang, 'chat')}</h3>
        <div className="chat-box">
          {chat.map((m) => (
            <p key={m.id} className={m.user_id === user.id ? 'chat-mine' : 'chat-theirs'}>
              <strong>{profiles[m.user_id]?.username || '♞'}:</strong> {m.body}
            </p>
          ))}
          {chat.length === 0 && <p className="muted">—</p>}
        </div>
        <form className="inline-form" onSubmit={sendChat}>
          <input value={chatText} onChange={(e) => setChatText(e.target.value)}
            placeholder={t(lang, 'typeMessage')} maxLength={300} aria-label={t(lang, 'chat')} />
          <button type="submit" className="btn btn-primary">{t(lang, 'send')}</button>
        </form>
      </aside>
    </div>
  );
}
