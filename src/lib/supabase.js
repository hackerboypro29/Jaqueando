import { createClient } from '@supabase/supabase-js';

// Capture the Supabase auth callback BEFORE creating the client, so the
// verification / recovery / expired-link pages can react to it. Only the
// type and error are kept — never tokens.
function captureAuthCallback() {
  try {
    const hash = window.location.hash.startsWith('#') ? window.location.hash.slice(1) : '';
    const hashParams = new URLSearchParams(hash.includes('=') ? hash : '');
    const queryParams = new URLSearchParams(window.location.search);
    const type = hashParams.get('type') || queryParams.get('type');
    const error = hashParams.get('error') || queryParams.get('error');
    const errorCode = hashParams.get('error_code') || queryParams.get('error_code');
    const hasToken = hashParams.has('access_token') || queryParams.has('code');
    if (type || error || hasToken) {
      const data = { type: type || (hasToken ? 'signup' : null), error: error || errorCode || null };
      sessionStorage.setItem('jaq_auth_callback', JSON.stringify(data));
      return data;
    }
    const saved = sessionStorage.getItem('jaq_auth_callback');
    return saved ? JSON.parse(saved) : null;
  } catch {
    return null;
  }
}

export const authCallback = typeof window !== 'undefined' ? captureAuthCallback() : null;

export function clearAuthCallback() {
  try { sessionStorage.removeItem('jaq_auth_callback'); } catch { /* ignore */ }
}

const url = import.meta.env.VITE_SUPABASE_URL;
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

export const supabaseConfigured = Boolean(url && key && !String(url).includes('YOUR_'));
export const supabase = supabaseConfigured
  ? createClient(url, key, { auth: { detectSessionInUrl: true, persistSession: true, autoRefreshToken: true } })
  : null;

// Where verification / reset emails land: this site's root under its
// GitHub Pages subpath. The app then shows the beautiful verification
// page and redirects to Play.
export function siteUrl() {
  const base = import.meta.env.BASE_URL || '/';
  return window.location.origin + (base.endsWith('/') ? base : base + '/');
}
