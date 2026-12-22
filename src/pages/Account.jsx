import { useEffect, useState } from 'react';
import { supabase, supabaseConfigured, siteUrl, clearAuthCallback } from '../lib/supabase.js';
import { Avatar, Replay } from '../components/Shared.jsx';
import { AVATAR_COLORS, resultText } from '../lib/util.js';
import { t } from '../lib/i18n.js';

export function AuthForm({ lang, mode, navigate }) {
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  if (!supabaseConfigured) {
    return (
      <div className="card narrow">
        <h2>{mode === 'signup' ? t(lang, 'signup') : t(lang, 'login')}</h2>
        <p>{t(lang, 'setupNotice')}</p>
        <button type="button" className="btn btn-primary" onClick={() => navigate('play')}>{t(lang, 'playNow')}</button>
      </div>
    );
  }

  async function submit(e) {
    e.preventDefault();
    setError(''); setNotice(''); setBusy(true);
    try {
      if (mode === 'signup') {
        if (!/^[a-zA-Z0-9_]{3,20}$/.test(username)) throw new Error(t(lang, 'usernameRules'));
        const { data: existing } = await supabase.from('jaq_profiles')
          .select('id').ilike('username', username).maybeSingle();
        if (existing) throw new Error(t(lang, 'usernameTaken'));
        const { data, error: err } = await supabase.auth.signUp({
          email, password,
          options: { data: { username }, emailRedirectTo: siteUrl() },
        });
        if (err) throw err;
        if (data.session) navigate('online');
        else setNotice(t(lang, 'checkEmail'));
      } else if (mode === 'forgot') {
        const { error: err } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: siteUrl() });
        if (err) throw err;
        setNotice(lang === 'en' ? 'Check your email for the reset link.' : 'Revisa tu correo para el enlace de restablecimiento.');
      } else {
        const { error: err } = await supabase.auth.signInWithPassword({ email, password });
        if (err) throw err;
        navigate('online');
      }
    } catch (err) {
      setError(err.message || t(lang, 'error'));
    } finally {
      setBusy(false);
    }
  }

  async function resend() {
    if (!email) { setError(lang === 'en' ? 'Write your email first.' : 'Escribe tu correo primero.'); return; }
    const { error: err } = await supabase.auth.resend({
      type: 'signup', email, options: { emailRedirectTo: siteUrl() },
    });
    if (err) setError(err.message);
    else setNotice(t(lang, 'checkEmail'));
  }

  return (
    <div className="card narrow">
      <div className="auth-knight"><img className="auth-knight-img" src={`${import.meta.env.BASE_URL}pieces/wN.svg`} alt="" /></div>
      <h2>{mode === 'signup' ? t(lang, 'signup') : mode === 'forgot' ? t(lang, 'resetPassword') : t(lang, 'login')}</h2>
      {error && <p className="form-error">{error}</p>}
      {notice && <p className="form-notice">{notice}</p>}
      <form onSubmit={submit}>
        {mode === 'signup' && (
          <label className="field">
            <span>{t(lang, 'username')}</span>
            <input value={username} onChange={(e) => setUsername(e.target.value)} required
              placeholder="peonrey29" autoComplete="username" />
            <small className="muted">{t(lang, 'usernameRules')}</small>
          </label>
        )}
        <label className="field">
          <span>{t(lang, 'email')}</span>
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
        </label>
        {mode !== 'forgot' && (
          <label className="field">
            <span>{t(lang, 'password')}</span>
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)}
              required minLength={6} autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} />
          </label>
        )}
        <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
          {busy ? t(lang, 'loading') : mode === 'signup' ? t(lang, 'signup') : mode === 'forgot' ? t(lang, 'resetPassword') : t(lang, 'login')}
        </button>
      </form>
      <div className="auth-links">
        {mode !== 'login' && <button type="button" className="link-btn" onClick={() => navigate('login')}>{t(lang, 'login')}</button>}
        {mode !== 'signup' && <button type="button" className="link-btn" onClick={() => navigate('signup')}>{t(lang, 'signup')}</button>}
        {mode === 'login' && <button type="button" className="link-btn" onClick={() => navigate('forgot')}>{t(lang, 'forgotPassword')}</button>}
        {mode !== 'forgot' && <button type="button" className="link-btn" onClick={resend}>{t(lang, 'resendVerification')}</button>}
      </div>
    </div>
  );
}

export function VerifyPage({ lang, navigate, expired = false }) {
  const [count, setCount] = useState(5);
  const [email, setEmail] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (expired) return;
    const iv = setInterval(() => setCount((c) => c - 1), 1000);
    return () => clearInterval(iv);
  }, [expired]);

  useEffect(() => {
    if (!expired && count <= 0) {
      clearAuthCallback();
      navigate('play');
    }
  }, [count, expired, navigate]);

  async function resend(e) {
    e.preventDefault();
    if (!supabaseConfigured) { setError(t(lang, 'setupNotice')); return; }
    const { error: err } = await supabase.auth.resend({
      type: 'signup', email, options: { emailRedirectTo: siteUrl() },
    });
    if (err) setError(err.message);
    else setNotice(t(lang, 'checkEmail'));
  }

  if (expired) {
    return (
      <div className="verify-page card narrow">
        <div className="verify-badge verify-badge-expired"><img className="verify-piece" src={`${import.meta.env.BASE_URL}pieces/bP.svg`} alt="" /></div>
        <h1>{t(lang, 'expiredTitle')}</h1>
        <p className="muted">{t(lang, 'expiredSub')}</p>
        {error && <p className="form-error">{error}</p>}
        {notice && <p className="form-notice">{notice}</p>}
        <form onSubmit={resend}>
          <label className="field">
            <span>{t(lang, 'email')}</span>
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
          </label>
          <button type="submit" className="btn btn-primary btn-block">{t(lang, 'resendVerification')}</button>
        </form>
        <button type="button" className="btn btn-ghost btn-block"
          onClick={() => { clearAuthCallback(); navigate('play'); }}>
          {t(lang, 'playNow')}
        </button>
      </div>
    );
  }

  return (
    <div className="verify-page card narrow">
      <div className="verify-board" aria-hidden="true">
        <span><img className="verify-piece" src={`${import.meta.env.BASE_URL}pieces/bR.svg`} alt="" /></span><span><img className="verify-piece" src={`${import.meta.env.BASE_URL}pieces/bN.svg`} alt="" /></span><span><img className="verify-piece" src={`${import.meta.env.BASE_URL}pieces/bB.svg`} alt="" /></span><span><img className="verify-piece" src={`${import.meta.env.BASE_URL}pieces/bQ.svg`} alt="" /></span><span><img className="verify-piece" src={`${import.meta.env.BASE_URL}pieces/bK.svg`} alt="" /></span><span><img className="verify-piece" src={`${import.meta.env.BASE_URL}pieces/bB.svg`} alt="" /></span><span><img className="verify-piece" src={`${import.meta.env.BASE_URL}pieces/bN.svg`} alt="" /></span><span><img className="verify-piece" src={`${import.meta.env.BASE_URL}pieces/bR.svg`} alt="" /></span>
      </div>
      <div className="verify-badge">✓</div>
      <h1>{t(lang, 'verifiedTitle')}</h1>
      <p className="muted">{t(lang, 'verifiedSub')}</p>
      <p className="verify-count">{t(lang, 'redirecting')} {Math.max(0, count)} {t(lang, 'seconds')}…</p>
      <button type="button" className="btn btn-primary btn-block btn-big"
        onClick={() => { clearAuthCallback(); navigate('play'); }}>
        {t(lang, 'playNow')}
      </button>
    </div>
  );
}

export function RecoveryPage({ lang, navigate }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setBusy(true); setError('');
    const { error: err } = await supabase.auth.updateUser({ password });
    setBusy(false);
    if (err) { setError(err.message); return; }
    clearAuthCallback();
    navigate('play');
  }

  return (
    <div className="verify-page card narrow">
      <div className="verify-badge"><img className="verify-piece" src={`${import.meta.env.BASE_URL}pieces/wK.svg`} alt="" /></div>
      <h1>{t(lang, 'resetPassword')}</h1>
      {error && <p className="form-error">{error}</p>}
      <form onSubmit={submit}>
        <label className="field">
          <span>{t(lang, 'newPassword')}</span>
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={6} />
        </label>
        <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
          {busy ? t(lang, 'loading') : t(lang, 'setPassword')}
        </button>
      </form>
    </div>
  );
}

function EloCards({ profile, lang }) {
  const cats = [
    ['overall', profile.elo_overall], ['bullet', profile.elo_bullet],
    ['blitz', profile.elo_blitz], ['rapid', profile.elo_rapid], ['puzzleRating', profile.elo_puzzle],
  ];
  return (
    <div className="elo-cards">
      {cats.map(([key, value]) => (
        <div className="elo-card" key={key}>
          <span className="elo-value">{value ?? '—'}</span>
          <span className="elo-label">{t(lang, key)}</span>
        </div>
      ))}
    </div>
  );
}

export function ProfileView({ lang, profile, isOwn, user, refreshProfile, settings }) {
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({});
  const [games, setGames] = useState([]);
  const [followers, setFollowers] = useState(0);
  const [followingCount, setFollowingCount] = useState(0);
  const [iFollow, setIFollow] = useState(false);
  const [replayPgn, setReplayPgn] = useState(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!profile || !supabaseConfigured) return;
    supabase.from('jaq_games').select('*')
      .or(`white_id.eq.${profile.id},black_id.eq.${profile.id}`)
      .eq('status', 'finished').order('updated_at', { ascending: false }).limit(10)
      .then(({ data }) => setGames(data || []));
    supabase.from('jaq_follows').select('follower_id', { count: 'exact', head: true })
      .eq('following_id', profile.id).then(({ count }) => setFollowers(count || 0));
    supabase.from('jaq_follows').select('following_id', { count: 'exact', head: true })
      .eq('follower_id', profile.id).then(({ count }) => setFollowingCount(count || 0));
    if (user && !isOwn) {
      supabase.from('jaq_follows').select('follower_id')
        .eq('follower_id', user.id).eq('following_id', profile.id).maybeSingle()
        .then(({ data }) => setIFollow(Boolean(data)));
    }
  }, [profile, user, isOwn]);

  if (!profile) return <div className="card narrow"><p>{t(lang, 'loading')}</p></div>;

  async function toggleFollow() {
    if (!user) return;
    if (iFollow) {
      await supabase.from('jaq_follows').delete()
        .eq('follower_id', user.id).eq('following_id', profile.id);
      setIFollow(false); setFollowers((f) => Math.max(0, f - 1));
    } else {
      const { error: err } = await supabase.from('jaq_follows')
        .insert({ follower_id: user.id, following_id: profile.id });
      if (!err) { setIFollow(true); setFollowers((f) => f + 1); }
    }
  }

  async function saveProfile(e) {
    e.preventDefault();
    setError(''); setNotice('');
    const updates = {
      display_name: form.display_name ?? profile.display_name,
      bio: form.bio ?? profile.bio,
      country: form.country ?? profile.country,
      avatar_color: form.avatar_color ?? profile.avatar_color,
    };
    const newUsername = (form.username ?? profile.username).trim();
    if (newUsername !== profile.username) {
      if (!/^[a-zA-Z0-9_]{3,20}$/.test(newUsername)) { setError(t(lang, 'usernameRules')); return; }
      const { data: existing } = await supabase.from('jaq_profiles')
        .select('id').ilike('username', newUsername).neq('id', profile.id).maybeSingle();
      if (existing) { setError(t(lang, 'usernameTaken')); return; }
      updates.username = newUsername;
    }
    const { error: err } = await supabase.from('jaq_profiles').update(updates).eq('id', profile.id);
    if (err) { setError(err.message); return; }
    setNotice(t(lang, 'saved'));
    setEditing(false);
    if (refreshProfile) refreshProfile();
  }

  const total = (profile.wins || 0) + (profile.losses || 0) + (profile.draws || 0);
  const winPct = total ? Math.round(((profile.wins || 0) / total) * 100) : 0;

  return (
    <div className="card">
      <div className="profile-head">
        <Avatar name={profile.username} color={profile.avatar_color} size={72} />
        <div>
          <h2>{profile.display_name || profile.username} {profile.country || ''}</h2>
          <p className="muted">@{profile.username} · {t(lang, 'memberSince')}{' '}
            {profile.created_at ? new Date(profile.created_at).toLocaleDateString(lang === 'en' ? 'en-US' : 'es') : '—'}</p>
          {profile.bio && <p>{profile.bio}</p>}
          <p className="muted">
            {followers} {t(lang, 'followers')} · {followingCount} {t(lang, 'following')}
            {' '}· {profile.wins || 0}{t(lang, 'wins')} / {profile.losses || 0}{t(lang, 'losses')} / {profile.draws || 0}{t(lang, 'draws')}
            {total > 0 && ` · ${winPct}%`}
          </p>
        </div>
        <div className="profile-actions">
          {isOwn && !editing && (
            <button type="button" className="btn btn-ghost" onClick={() => { setForm({}); setEditing(true); }}>
              {t(lang, 'editProfile')}
            </button>
          )}
          {!isOwn && user && (
            <button type="button" className={iFollow ? 'btn btn-ghost' : 'btn btn-primary'} onClick={toggleFollow}>
              {iFollow ? `✓ ${t(lang, 'following')}` : t(lang, 'follow')}
            </button>
          )}
        </div>
      </div>

      <EloCards profile={profile} lang={lang} />
      {notice && <p className="form-notice">{notice}</p>}
      {error && <p className="form-error">{error}</p>}

      {editing && (
        <form onSubmit={saveProfile} className="edit-profile">
          <label className="field"><span>{t(lang, 'username')}</span>
            <input defaultValue={profile.username} onChange={(e) => setForm({ ...form, username: e.target.value })} /></label>
          <label className="field"><span>{t(lang, 'displayName')}</span>
            <input defaultValue={profile.display_name || ''} onChange={(e) => setForm({ ...form, display_name: e.target.value })} /></label>
          <label className="field"><span>{t(lang, 'bio')}</span>
            <textarea defaultValue={profile.bio || ''} maxLength={200} rows={3}
              onChange={(e) => setForm({ ...form, bio: e.target.value })} /></label>
          <label className="field"><span>{t(lang, 'country')}</span>
            <input defaultValue={profile.country || ''} maxLength={30} placeholder="🇵🇷 Puerto Rico"
              onChange={(e) => setForm({ ...form, country: e.target.value })} /></label>
          <div className="field">
            <span>{t(lang, 'avatarColor')}</span>
            <div className="color-picker">
              {AVATAR_COLORS.map((c) => (
                <button key={c} type="button" aria-label={c}
                  className={`color-swatch ${(form.avatar_color || profile.avatar_color) === c ? 'active' : ''}`}
                  style={{ background: c }} onClick={() => setForm({ ...form, avatar_color: c })} />
              ))}
            </div>
          </div>
          <div className="btn-row">
            <button type="submit" className="btn btn-primary">{t(lang, 'save')}</button>
            <button type="button" className="btn btn-ghost" onClick={() => setEditing(false)}>
              {lang === 'en' ? 'Cancel' : 'Cancelar'}
            </button>
          </div>
        </form>
      )}

      <h3>{t(lang, 'recentGames')}</h3>
      {games.length === 0 && <p className="muted">{t(lang, 'noGames')}</p>}
      <div className="game-history-list">
        {games.map((g) => (
          <div className="history-row" key={g.id}>
            <span>{g.time_control} · {resultText(g.result, lang)} ({g.result}) · {g.end_reason || ''}</span>
            <span className="muted">{g.updated_at ? new Date(g.updated_at).toLocaleDateString() : ''}</span>
            <button type="button" className="btn btn-ghost btn-small" onClick={() => setReplayPgn(replayPgn === g.pgn ? null : g.pgn)}>
              {t(lang, 'replay')}
            </button>
          </div>
        ))}
      </div>
      {replayPgn && <Replay pgn={replayPgn} lang={lang} boardTheme={settings.boardTheme} showCoordinates={settings.coordinates} />}
    </div>
  );
}

export function PlayersPage({ lang, user, navigate }) {
  const [query, setQuery] = useState('');
  const [players, setPlayers] = useState([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!supabaseConfigured) return;
    setLoading(true);
    const timer = setTimeout(async () => {
      let req = supabase.from('jaq_profiles').select('*').order('elo_overall', { ascending: false }).limit(50);
      if (query.trim()) req = req.ilike('username', `%${query.trim()}%`);
      const { data } = await req;
      setPlayers(data || []);
      setLoading(false);
    }, 300);
    return () => clearTimeout(timer);
  }, [query]);

  if (!supabaseConfigured) {
    return <div className="card narrow"><h2>👥 {t(lang, 'players')}</h2><p>{t(lang, 'setupNotice')}</p></div>;
  }

  return (
    <div className="card">
      <h2>👥 {t(lang, 'players')}</h2>
      <input className="search-input" value={query} onChange={(e) => setQuery(e.target.value)}
        placeholder={t(lang, 'searchPlayers')} aria-label={t(lang, 'searchPlayers')} />
      {loading && <p className="muted">{t(lang, 'loading')}</p>}
      <div className="player-list">
        {players.map((p) => (
          <button key={p.id} type="button" className="player-row" onClick={() => navigate(`player/${p.username}`)}>
            <Avatar name={p.username} color={p.avatar_color} size={40} />
            <span className="player-row-main">
              <strong>{p.username}</strong> {p.country || ''}
              <small className="muted">{p.display_name || ''}</small>
            </span>
            <span className="player-row-elo">{p.elo_overall} Elo</span>
          </button>
        ))}
        {!loading && players.length === 0 && <p className="muted">{t(lang, 'noPlayersYet')}</p>}
      </div>
      {user && <p className="muted">@{user.email}</p>}
    </div>
  );
}
