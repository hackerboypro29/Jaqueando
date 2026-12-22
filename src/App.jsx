import { useCallback, useEffect, useState } from 'react';
import Computer from './pages/Computer.jsx';
import Online from './pages/Online.jsx';
import Puzzles from './pages/Puzzles.jsx';
import { HomePage, LeaderboardPage, LearnPage, HistoryPage, SettingsPage } from './pages/Pages.jsx';
import { AuthForm, VerifyPage, RecoveryPage, ProfileView, PlayersPage } from './pages/Account.jsx';
import { Avatar } from './components/Shared.jsx';
import { supabase, supabaseConfigured, authCallback } from './lib/supabase.js';
import { loadJSON, saveJSON } from './lib/util.js';
import { t } from './lib/i18n.js';

const DEFAULT_SETTINGS = {
  lang: 'es', theme: 'dark', boardTheme: 'emerald',
  sound: true, coordinates: true, autoQueen: false,
};

function routeFromHash() {
  const hash = window.location.hash;
  if (hash.startsWith('#/')) return hash.slice(2).split('?')[0] || 'home'; // invite links: #/online?team=CODE
  return 'home';
}

export default function App() {
  const [settings, setSettings] = useState(() => ({ ...DEFAULT_SETTINGS, ...loadJSON('jaq_settings', {}) }));
  const [route, setRoute] = useState(routeFromHash);
  const [user, setUser] = useState(null);
  const [profile, setProfile] = useState(null);
  const [authGate, setAuthGate] = useState(authCallback);
  const [publicProfile, setPublicProfile] = useState(null);
  const lang = settings.lang;

  const updateSettings = useCallback((patch) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      saveJSON('jaq_settings', next);
      return next;
    });
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = settings.theme;
    document.documentElement.lang = lang;
  }, [settings.theme, lang]);

  useEffect(() => {
    const onHash = () => setRoute(routeFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const navigate = useCallback((next) => {
    setAuthGate(null);
    if (routeFromHash() === next) setRoute(next);
    else window.location.hash = `#/${next}`;
    window.scrollTo({ top: 0 });
  }, []);

  const refreshProfile = useCallback(async (uid) => {
    const id = uid || user?.id;
    if (!supabaseConfigured || !id) return null;
    const { data } = await supabase.from('jaq_profiles').select('*').eq('id', id).maybeSingle();
    if (data) { setProfile(data); return data; }
    return null;
  }, [user]);

  // Auth session + profile (auto-create profile if the trigger could not).
  useEffect(() => {
    if (!supabaseConfigured) return;
    let mounted = true;
    async function handleUser(u) {
      if (!mounted) return;
      setUser(u);
      if (!u) { setProfile(null); return; }
      let p = await refreshProfile(u.id);
      if (!p && mounted) {
        const base = (u.user_metadata?.username || u.email?.split('@')[0] || 'jugador')
          .replace(/[^a-zA-Z0-9_]/g, '').slice(0, 16) || 'jugador';
        for (const candidate of [base, `${base}${Math.floor(Math.random() * 900 + 100)}`]) {
          const { data, error } = await supabase.from('jaq_profiles')
            .insert({ id: u.id, username: candidate }).select().single();
          if (!error && data) { p = data; break; }
        }
        if (p && mounted) setProfile(p);
      }
    }
    supabase.auth.getSession().then(({ data }) => handleUser(data.session?.user || null));
    const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => {
      handleUser(session?.user || null);
    });
    return () => { mounted = false; sub.subscription.unsubscribe(); };
  }, []); // eslint-disable-line

  // Public profile route: player/<username>
  useEffect(() => {
    if (!route.startsWith('player/') || !supabaseConfigured) return;
    const username = decodeURIComponent(route.slice('player/'.length));
    setPublicProfile(null);
    supabase.from('jaq_profiles').select('*').ilike('username', username).maybeSingle()
      .then(({ data }) => setPublicProfile(data || false));
  }, [route]);

  async function logout() {
    if (supabaseConfigured) await supabase.auth.signOut();
    setUser(null);
    setProfile(null);
    navigate('home');
  }

  const navItems = [
    ['home', '🏠', t(lang, 'home')],
    ['play', '🤖', t(lang, 'play')],
    ['online', '🌐', t(lang, 'online')],
    ['puzzles', '🧩', t(lang, 'puzzles')],
    ['learn', '📚', t(lang, 'learn')],
    ['leaderboard', '🏆', t(lang, 'leaderboard')],
    ['players', '👥', t(lang, 'players')],
    ['history', '🕘', t(lang, 'history')],
  ];

  let content;
  if (authGate?.error) {
    content = <VerifyPage lang={lang} navigate={navigate} expired />;
  } else if (authGate?.type === 'recovery') {
    content = <RecoveryPage lang={lang} navigate={navigate} />;
  } else if (authGate && (authGate.type === 'signup' || authGate.type === 'email' || authGate.type === 'magiclink')) {
    content = <VerifyPage lang={lang} navigate={navigate} />;
  } else if (route === 'home') {
    content = <HomePage lang={lang} settings={settings} navigate={navigate} user={user} />;
  } else if (route === 'play') {
    content = <Computer lang={lang} settings={settings} />;
  } else if (route === 'online') {
    content = <Online lang={lang} settings={settings} user={user} profile={profile} navigate={navigate} />;
  } else if (route === 'puzzles') {
    content = <Puzzles lang={lang} settings={settings} user={user} profile={profile} refreshProfile={() => refreshProfile()} />;
  } else if (route === 'daily') {
    content = <Puzzles lang={lang} settings={settings} user={user} profile={profile} refreshProfile={() => refreshProfile()} daily />;
  } else if (route === 'learn') {
    content = <LearnPage lang={lang} navigate={navigate} />;
  } else if (route === 'leaderboard') {
    content = <LeaderboardPage lang={lang} user={user} profile={profile} navigate={navigate} />;
  } else if (route === 'players') {
    content = <PlayersPage lang={lang} user={user} navigate={navigate} />;
  } else if (route === 'history') {
    content = <HistoryPage lang={lang} settings={settings} user={user} />;
  } else if (route === 'settings') {
    content = <SettingsPage lang={lang} settings={settings} updateSettings={updateSettings} />;
  } else if (route === 'login' || route === 'signup' || route === 'forgot') {
    content = <AuthForm lang={lang} mode={route} navigate={navigate} />;
  } else if (route === 'profile') {
    content = user
      ? <ProfileView lang={lang} profile={profile} isOwn user={user} refreshProfile={() => refreshProfile()} settings={settings} />
      : <AuthForm lang={lang} mode="login" navigate={navigate} />;
  } else if (route.startsWith('player/')) {
    content = publicProfile === false
      ? <div className="card narrow"><p>{lang === 'en' ? 'Player not found.' : 'Jugador no encontrado.'}</p></div>
      : <ProfileView lang={lang} profile={publicProfile} isOwn={profile && publicProfile && profile.id === publicProfile.id}
          user={user} refreshProfile={() => refreshProfile()} settings={settings} />;
  } else {
    content = <HomePage lang={lang} settings={settings} navigate={navigate} user={user} />;
  }

  return (
    <div className="app">
      <header className="site-header">
        <button type="button" className="logo" onClick={() => navigate('home')} aria-label="Jaqueando">
          <span className="logo-knight"><img className="logo-knight-img" src={`${import.meta.env.BASE_URL}pieces/wN.svg`} alt="" /></span>
          <span className="logo-text">Jaque<span>ando</span></span>
        </button>
        <nav className="main-nav" aria-label="Main">
          {navItems.map(([id, icon, label]) => (
            <button key={id} type="button"
              className={`nav-item ${route === id ? 'active' : ''}`}
              onClick={() => navigate(id)}>
              <span aria-hidden="true">{icon}</span> {label}
            </button>
          ))}
        </nav>
        <div className="header-actions">
          <button type="button" className="icon-btn" aria-label="Language / Idioma"
            onClick={() => updateSettings({ lang: lang === 'es' ? 'en' : 'es' })}>
            {lang === 'es' ? 'EN' : 'ES'}
          </button>
          <button type="button" className="icon-btn" aria-label={t(lang, 'theme')}
            onClick={() => updateSettings({ theme: settings.theme === 'dark' ? 'light' : 'dark' })}>
            {settings.theme === 'dark' ? '☀️' : '🌙'}
          </button>
          <button type="button" className="icon-btn" aria-label={t(lang, 'settings')}
            onClick={() => navigate('settings')}>⚙️</button>
          {user ? (
            <>
              <button type="button" className="profile-btn" onClick={() => navigate('profile')}>
                <Avatar name={profile?.username || user.email} color={profile?.avatar_color} size={32} />
                <span className="profile-btn-name">{profile?.username || ''}</span>
              </button>
              <button type="button" className="btn btn-ghost btn-small" onClick={logout}>{t(lang, 'logout')}</button>
            </>
          ) : (
            <>
              <button type="button" className="btn btn-ghost btn-small" onClick={() => navigate('login')}>{t(lang, 'login')}</button>
              <button type="button" className="btn btn-primary btn-small" onClick={() => navigate('signup')}>{t(lang, 'signup')}</button>
            </>
          )}
        </div>
      </header>

      <main className="site-main">{content}</main>

      <footer className="site-footer">
        <p><img className="footer-knight" src={`${import.meta.env.BASE_URL}pieces/wN.svg`} alt="" /> <strong>Jaqueando</strong> — {t(lang, 'tagline')}</p>
        <p className="muted">{t(lang, 'footerNote')}</p>
        <p className="footer-links">
          <a href={`${import.meta.env.BASE_URL}que-es-jaqueando.html`}>{t(lang, 'whatIs')}</a>
          {' · '}
          <a href={`${import.meta.env.BASE_URL}what-is-jaqueando.html`}>What is Jaqueando?</a>
        </p>
      </footer>
    </div>
  );
}
