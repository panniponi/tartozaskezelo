// Kis kliens a Supabase-hez (bejelentkezés + adatbázis-függvények hívása), külső könyvtár nélkül.
const CFG = window.TK_CONFIG;
const SKEY = 'tk_session';

function load() { try { return JSON.parse(localStorage.getItem(SKEY)); } catch { return null; } }
function save(s) { try { s ? localStorage.setItem(SKEY, JSON.stringify(s)) : localStorage.removeItem(SKEY); } catch { /* privát mód */ } }

export class AuthError extends Error {}

function friendly(msg = '', status = 0) {
  if (/invalid login credentials/i.test(msg)) return 'Hibás e-mail-cím vagy jelszó.';
  if (/email not confirmed/i.test(msg)) return 'Az e-mail-cím nincs megerősítve (Supabase: Auto Confirm User).';
  if (/check constraint|violates/i.test(msg)) return 'Valamelyik mező hibás vagy üres.';
  if (/invalid input syntax/i.test(msg)) return 'Hibás formátumú adat.';
  if (/failed to fetch|networkerror|load failed/i.test(msg)) return 'Nincs kapcsolat a szerverrel. Próbáld újra.';
  if (status === 404) return 'A szerver nem találja ezt a műveletet (lefutott a schema.sql?).';
  return msg || 'Ismeretlen hiba.';
}

async function authPost(path, body, token) {
  let r;
  try {
    r = await fetch(`${CFG.SUPABASE_URL}/auth/v1/${path}`, {
      method: 'POST',
      headers: { apikey: CFG.SUPABASE_KEY, 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body || {}),
    });
  } catch (e) { throw new Error(friendly(e.message)); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new AuthError(friendly(j.msg || j.error_description || j.message || j.error, r.status));
  return j;
}

const toSession = (j) => ({
  access_token: j.access_token,
  refresh_token: j.refresh_token,
  expires_at: j.expires_at || Math.floor(Date.now() / 1000) + (j.expires_in || 3600),
  email: j.user?.email || null,
});

let refreshing = null;
export const auth = {
  session: load(),
  get email() { return this.session?.email || ''; },
  async signIn(email, password) {
    this.session = toSession(await authPost('token?grant_type=password', { email, password }));
    save(this.session);
  },
  async token() {
    if (!this.session) return null;
    if (this.session.expires_at - 60 < Date.now() / 1000) {
      refreshing ||= authPost('token?grant_type=refresh_token', { refresh_token: this.session.refresh_token })
        .then((j) => { this.session = toSession(j); save(this.session); })
        .catch(() => { this.session = null; save(null); })
        .finally(() => { refreshing = null; });
      await refreshing;
    }
    return this.session?.access_token || null;
  },
  async signOut() {
    const t = this.session?.access_token;
    this.session = null; save(null);
    if (t) await authPost('logout', {}, t).catch(() => {});
  },
};

// rpc('share_view', { p_token }) – névtelenül; rpc('admin_overview', {}, true) – bejelentkezve
export async function rpc(fn, args = {}, asUser = false) {
  const headers = { apikey: CFG.SUPABASE_KEY, 'Content-Type': 'application/json' };
  if (asUser) {
    const t = await auth.token();
    if (!t) throw new AuthError('Lejárt a bejelentkezés, lépj be újra.');
    headers.Authorization = `Bearer ${t}`;
  }
  let r;
  try {
    r = await fetch(`${CFG.SUPABASE_URL}/rest/v1/rpc/${fn}`, { method: 'POST', headers, body: JSON.stringify(args) });
  } catch (e) { throw new Error(friendly(e.message)); }
  const text = await r.text();
  let j = null;
  try { j = text ? JSON.parse(text) : null; } catch { j = text; }
  if (!r.ok) {
    const msg = (j && (j.message || j.msg)) || String(text || '');
    if (r.status === 401 || /jwt/i.test(msg)) {
      if (asUser) { auth.session = null; save(null); }
      throw new AuthError('Lejárt a bejelentkezés, lépj be újra.');
    }
    throw new Error(friendly(msg, r.status));
  }
  return j;
}
