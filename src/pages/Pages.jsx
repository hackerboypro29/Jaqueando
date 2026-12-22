import { useEffect, useMemo, useState } from 'react';
import { Chess } from 'chess.js';
import Board from '../components/Board.jsx';
import { Avatar, Replay } from '../components/Shared.jsx';
import { supabase, supabaseConfigured } from '../lib/supabase.js';
import { LESSONS, dailyPuzzle } from '../lib/data.js';
import { loadJSON, resultText } from '../lib/util.js';
import { t } from '../lib/i18n.js';

// A lively demo position for the hero (Italian Game middlegame).
const HERO_FEN = 'r1bq1rk1/ppp2ppp/2np1n2/2b1p3/2B1P3/2NP1N2/PPP2PPP/R1BQ1RK1 w - - 0 8';

export function HomePage({ lang, settings, navigate, user }) {
  const [top, setTop] = useState([]);
  const daily = dailyPuzzle();

  useEffect(() => {
    if (!supabaseConfigured) return;
    supabase.from('jaq_profiles').select('username, elo_overall, avatar_color, country')
      .order('elo_overall', { ascending: false }).limit(5)
      .then(({ data }) => setTop(data || []));
  }, []);

  const features = [
    ['🤖', t(lang, 'playComputer'), lang === 'en' ? '6 levels from beginner to master, with hints and evaluation.' : '6 niveles, de principiante a maestro, con pistas y evaluación.', 'play'],
    ['🌐', t(lang, 'playOnline'), lang === 'en' ? 'Real players, Elo, chat, private codes and rematches.' : 'Jugadores reales, Elo, chat, códigos privados y revanchas.', 'online'],
    ['🧩', t(lang, 'puzzles'), lang === 'en' ? 'Tactics, mates and a daily puzzle to sharpen your eye.' : 'Tácticas, mates y un puzzle diario para afinar el ojo.', 'puzzles'],
    ['🏆', t(lang, 'leaderboard'), lang === 'en' ? 'Bullet, blitz, rapid and puzzle rankings.' : 'Clasificaciones de bala, relámpago, rápida y puzzles.', 'leaderboard'],
    ['📚', t(lang, 'learn'), lang === 'en' ? 'Pieces, mates, openings, tactics and endgames.' : 'Piezas, mates, aperturas, tácticas y finales.', 'learn'],
    ['👥', t(lang, 'players'), lang === 'en' ? 'Profiles, followers and game history.' : 'Perfiles, seguidores e historial de partidas.', 'players'],
  ];

  return (
    <div className="home">
      <section className="hero">
        <div className="hero-text">
          <p className="hero-kicker">♞ JAQUEANDO</p>
          <h1>{t(lang, 'heroTitle')}</h1>
          <p className="hero-sub">{t(lang, 'heroSub')}</p>
          <div className="btn-row">
            <button type="button" className="btn btn-primary btn-big" onClick={() => navigate('play')}>
              ♞ {t(lang, 'playNow')}
            </button>
            <button type="button" className="btn btn-gold btn-big" onClick={() => navigate('online')}>
              🌐 {t(lang, 'playOnline')}
            </button>
          </div>
          {!user && <p className="muted">{t(lang, 'guestMode')}</p>}
          {!supabaseConfigured && <p className="setup-banner">🛠️ {t(lang, 'setupNotice')}</p>}
        </div>
        <div className="hero-board">
          <Board fen={HERO_FEN} orientation="w" interactive={false} lang={lang}
            boardTheme={settings.boardTheme} showCoordinates={settings.coordinates} />
        </div>
      </section>

      <section>
        <h2>{t(lang, 'features')}</h2>
        <div className="feature-grid">
          {features.map(([icon, title, sub, route]) => (
            <button key={route} type="button" className="feature-card" onClick={() => navigate(route)}>
              <span className="feature-icon">{icon}</span>
              <strong>{title}</strong>
              <span className="muted">{sub}</span>
            </button>
          ))}
        </div>
      </section>

      <section className="home-columns">
        <div className="card">
          <h2>🧩 {t(lang, 'puzzleOfDay')}</h2>
          <p><strong>{daily.theme[lang]}</strong> · {daily.rating} Elo</p>
          <p className="muted">{t(lang, 'dailyPuzzleSub')}</p>
          <button type="button" className="btn btn-primary" onClick={() => navigate('daily')}>
            {t(lang, 'solvePuzzle')}
          </button>
        </div>
        <div className="card">
          <h2>🏆 {t(lang, 'topPlayers')}</h2>
          {top.length === 0 && <p className="muted">{t(lang, 'noPlayersYet')}</p>}
          <ol className="top-list">
            {top.map((p, i) => (
              <li key={p.username}>
                <span className="medal">{['🥇', '🥈', '🥉'][i] || `${i + 1}.`}</span>
                <Avatar name={p.username} color={p.avatar_color} size={28} />
                <strong>{p.username}</strong> {p.country || ''}
                <span className="top-elo">{p.elo_overall}</span>
              </li>
            ))}
          </ol>
          <button type="button" className="btn btn-ghost" onClick={() => navigate('leaderboard')}>
            {t(lang, 'viewLeaderboard')}
          </button>
        </div>
      </section>
    </div>
  );
}

const LB_TABS = [
  ['overall', 'elo_overall'], ['bullet', 'elo_bullet'], ['blitz', 'elo_blitz'],
  ['rapid', 'elo_rapid'], ['puzzleRating', 'elo_puzzle'],
];

export function LeaderboardPage({ lang, user, profile, navigate }) {
  const [tab, setTab] = useState('overall');
  const [rows, setRows] = useState([]);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const column = LB_TABS.find(([k]) => k === tab)[1];

  useEffect(() => {
    if (!supabaseConfigured) return;
    setLoading(true);
    supabase.from('jaq_profiles').select('*').order(column, { ascending: false }).limit(100)
      .then(({ data }) => { setRows(data || []); setLoading(false); });
  }, [column]);

  const filtered = useMemo(
    () => rows.filter((p) => p.username.toLowerCase().includes(query.trim().toLowerCase())),
    [rows, query],
  );

  if (!supabaseConfigured) {
    return <div className="card narrow"><h2>🏆 {t(lang, 'leaderboard')}</h2><p>{t(lang, 'setupNotice')}</p></div>;
  }

  return (
    <div className="card">
      <h2>🏆 {t(lang, 'leaderboard')}</h2>
      <div className="tabs" role="tablist">
        {LB_TABS.map(([key]) => (
          <button key={key} type="button" role="tab" aria-selected={tab === key}
            className={`tab ${tab === key ? 'active' : ''}`} onClick={() => setTab(key)}>
            {t(lang, key)}
          </button>
        ))}
      </div>
      <input className="search-input" value={query} onChange={(e) => setQuery(e.target.value)}
        placeholder={t(lang, 'searchPlayers')} aria-label={t(lang, 'searchPlayers')} />
      {loading && <p className="muted">{t(lang, 'loading')}</p>}
      {!loading && filtered.length === 0 && <p className="muted">{t(lang, 'noPlayersYet')}</p>}
      <div className="table-wrap">
        <table className="lb-table">
          <thead>
            <tr>
              <th>{t(lang, 'rank')}</th><th>{t(lang, 'player')}</th><th>{t(lang, 'elo')}</th>
              <th>{t(lang, 'wins')}/{t(lang, 'losses')}/{t(lang, 'draws')}</th><th>{t(lang, 'games')}</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((p) => {
              const rank = rows.indexOf(p) + 1;
              const isMe = profile && p.id === profile.id;
              return (
                <tr key={p.id} className={isMe ? 'lb-me' : ''}>
                  <td>{['🥇', '🥈', '🥉'][rank - 1] || rank}</td>
                  <td>
                    <button type="button" className="link-btn lb-player" onClick={() => navigate(`player/${p.username}`)}>
                      <Avatar name={p.username} color={p.avatar_color} size={28} /> {p.username} {p.country || ''}
                    </button>
                  </td>
                  <td><strong>{p[column]}</strong></td>
                  <td>{p.wins || 0}/{p.losses || 0}/{p.draws || 0}</td>
                  <td>{p.games_played || 0}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {user && profile && <p className="muted">@{profile.username} · {profile[column]} {t(lang, 'elo')}</p>}
    </div>
  );
}

export function LearnPage({ lang, navigate }) {
  const [openId, setOpenId] = useState(LESSONS[0].id);
  const daily = dailyPuzzle();
  return (
    <div className="card">
      <h2>📚 {t(lang, 'learn')}</h2>
      <div className="daily-banner">
        <span>🧩 <strong>{t(lang, 'puzzleOfDay')}:</strong> {daily.theme[lang]} · {daily.rating} Elo</span>
        <button type="button" className="btn btn-primary btn-small" onClick={() => navigate('daily')}>
          {t(lang, 'solvePuzzle')}
        </button>
      </div>
      <div className="lessons">
        {LESSONS.map((lesson) => (
          <div className="lesson" key={lesson.id}>
            <button type="button" className="lesson-head" onClick={() => setOpenId(openId === lesson.id ? null : lesson.id)}>
              <span>{lesson.icon} {lesson.title[lang]}</span>
              <span>{openId === lesson.id ? '−' : '+'}</span>
            </button>
            {openId === lesson.id && (
              <div className="lesson-body">
                {lesson.body[lang].map((line, i) => <p key={i}>{line}</p>)}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

export function HistoryPage({ lang, settings, user }) {
  const [localGames] = useState(() => loadJSON('jaq_history', []));
  const [onlineGames, setOnlineGames] = useState([]);
  const [replay, setReplay] = useState(null);

  useEffect(() => {
    if (!supabaseConfigured || !user) return;
    supabase.from('jaq_games').select('*')
      .or(`white_id.eq.${user.id},black_id.eq.${user.id}`)
      .eq('status', 'finished').order('updated_at', { ascending: false }).limit(50)
      .then(({ data }) => setOnlineGames(data || []));
  }, [user]);

  const all = [
    ...onlineGames.map((g) => ({
      id: g.id, kind: 'online', pgn: g.pgn, result: g.result, reason: g.end_reason,
      opponent: g.white_id === user?.id ? t(lang, 'black') : t(lang, 'white'),
      timeControl: g.time_control, date: g.updated_at,
    })),
    ...localGames,
  ].sort((a, b) => new Date(b.date) - new Date(a.date));

  return (
    <div className="card">
      <h2>🕘 {t(lang, 'myGames')}</h2>
      {all.length === 0 && <p className="muted">{t(lang, 'noGames')}</p>}
      <div className="game-history-list">
        {all.map((g) => (
          <div className="history-row" key={g.id}>
            <span>
              {g.kind === 'online' ? '🌐' : '🤖'} {g.kind === 'online' ? t(lang, 'vsOnline') : t(lang, 'vsComputer')}
              {' '}· {g.opponent} · {g.timeControl || ''} · <strong>{g.result}</strong> {resultText(g.result, lang)}
            </span>
            <span className="muted">{g.date ? new Date(g.date).toLocaleDateString() : ''}</span>
            <button type="button" className="btn btn-ghost btn-small"
              onClick={() => setReplay(replay === g.id ? null : g.id)}>
              {t(lang, 'replay')}
            </button>
            {replay === g.id && (
              <div className="history-replay">
                <Replay pgn={g.pgn} lang={lang} boardTheme={settings.boardTheme} showCoordinates={settings.coordinates} />
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

export function SettingsPage({ lang, settings, updateSettings }) {
  const boardThemes = [
    ['emerald', lang === 'en' ? 'Emerald' : 'Esmeralda'],
    ['walnut', lang === 'en' ? 'Walnut wood' : 'Madera nogal'],
    ['slate', lang === 'en' ? 'Slate blue' : 'Azul pizarra'],
    ['gold', lang === 'en' ? 'Gold & ivory' : 'Oro y marfil'],
  ];
  const previewFen = useMemo(() => new Chess().fen(), []);
  return (
    <div className="card narrow">
      <h2>⚙️ {t(lang, 'settings')}</h2>
      <label className="field">
        <span>{t(lang, 'language')}</span>
        <select value={settings.lang} onChange={(e) => updateSettings({ lang: e.target.value })}>
          <option value="es">🇪🇸 Español</option>
          <option value="en">🇺🇸 English</option>
        </select>
      </label>
      <label className="field">
        <span>{t(lang, 'theme')}</span>
        <select value={settings.theme} onChange={(e) => updateSettings({ theme: e.target.value })}>
          <option value="dark">🌙 {t(lang, 'dark')}</option>
          <option value="light">☀️ {t(lang, 'light')}</option>
        </select>
      </label>
      <div className="field">
        <span>{t(lang, 'boardTheme')}</span>
        <div className="board-theme-grid">
          {boardThemes.map(([id, label]) => (
            <button key={id} type="button"
              className={`board-theme-choice ${settings.boardTheme === id ? 'active' : ''}`}
              onClick={() => updateSettings({ boardTheme: id })}>
              <span className={`mini-board board-${id}`} aria-hidden="true">
                <i className="light" /><i className="dark" /><i className="dark" /><i className="light" />
              </span>
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="settings-preview">
        <Board fen={previewFen} orientation="w" interactive={false} lang={lang}
          boardTheme={settings.boardTheme} showCoordinates={settings.coordinates} />
      </div>
      <label className="check-field">
        <input type="checkbox" checked={settings.sound}
          onChange={(e) => updateSettings({ sound: e.target.checked })} />
        🔊 {t(lang, 'sound')}
      </label>
      <label className="check-field">
        <input type="checkbox" checked={settings.coordinates}
          onChange={(e) => updateSettings({ coordinates: e.target.checked })} />
        🔤 {t(lang, 'coordinates')}
      </label>
      <label className="check-field">
        <input type="checkbox" checked={settings.autoQueen}
          onChange={(e) => updateSettings({ autoQueen: e.target.checked })} />
        ♕ {t(lang, 'autoQueen')}
      </label>
    </div>
  );
}
