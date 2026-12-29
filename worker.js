// PocketBoard Cloudflare Worker: /api/* on D1 (shared DB, owner-isolated
// boards), everything else from Static Assets with SPA fallback so deep
// routes like /board/:id/present survive refresh.
// Passwords: PBKDF2-SHA256. Sessions: SHA-256 hashed tokens, HttpOnly cookie
// + Bearer. Firebase: RS256 verify via Google JWKS, only when FIREBASE_*
// vars are set; otherwise honestly reported disabled. No secrets in code.
// Day 1: written + unit-tested logic, NOT deployed. Frontend is local-first;
// Day 2 wires it to this API.

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const COOKIE_NAME = 'pb_auth';
const JWKS_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
let jwksCache = null, jwksExpiresAt = 0;
const rateHits = new Map();

const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const unhex = (s) => { const a = new Uint8Array(s.length / 2); for (let i = 0; i < a.length; i++) a[i] = parseInt(s.substr(i * 2, 2), 16); return a; };
const sha256Hex = async (v) => hex(await crypto.subtle.digest('SHA-256', enc.encode(String(v))));
const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64urlDecode = (s) => { const p = s.replace(/-/g, '+').replace(/_/g, '/'); const pad = (4 - (p.length % 4)) % 4; return Uint8Array.from(atob(p + '='.repeat(pad)), (c) => c.charCodeAt(0)); };
export const isValidEmail = (e) => typeof e === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e.trim()) && e.trim().length <= 160;

export async function hashPassword(password, saltHex) {
  const salt = saltHex ? unhex(saltHex) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', enc.encode(String(password)), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 100000 }, key, 256);
  return { hash: 'pbkdf2$100000$' + hex(bits), salt: hex(salt) };
}
export async function verifyPassword(password, saltHex, expected) {
  if (!saltHex || !expected) return false;
  const { hash } = await hashPassword(password, saltHex);
  if (hash.length !== expected.length) return false;
  let diff = 0; for (let i = 0; i < hash.length; i++) diff |= hash.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

export function validateBoardPayload(body) {
  const title = typeof body?.title === 'string' ? body.title.trim() : '';
  if (!title) return { error: 'Give the board a title.' };
  if (title.length > 120) return { error: 'Board title must be 120 characters or fewer.' };
  const description = typeof body?.description === 'string' ? body.description.slice(0, 500) : '';
  const slides = Array.isArray(body?.slides) ? body.slides : null;
  if (!slides || slides.length < 1 || slides.length > 200) return { error: 'A board needs between 1 and 200 slides.' };
  for (const s of slides) {
    if (typeof s?.title !== 'string' || s.title.length > 160) return { error: 'Every slide needs a title of 160 characters or fewer.' };
    if (s.body != null && (typeof s.body !== 'string' || s.body.length > 4000)) return { error: 'Slide body is too long.' };
    if (s.bullets != null && (!Array.isArray(s.bullets) || s.bullets.length > 30)) return { error: 'A slide can have at most 30 bullets.' };
    if (s.strokes != null && (!Array.isArray(s.strokes) || s.strokes.length > 2000)) return { error: 'Too many whiteboard strokes on a slide.' };
    if (s.kind != null && s.kind !== 'board' && s.kind !== 'graph') return { error: 'Page kind must be board or graph.' };
    if (s.graph != null) {
      const fns = s.graph.functions;
      if (fns != null && (!Array.isArray(fns) || fns.length > 8 || fns.some((f) => typeof f?.expr !== 'string' || f.expr.length > 120)))
        return { error: 'A graph page can have at most 8 functions of 120 characters.' };
      if (s.graph.angle != null && !Number.isFinite(Number(s.graph.angle))) return { error: 'Graph angle must be a number.' };
    }
  }
  return { value: { title, description, slides } };
}

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'strict-origin-when-cross-origin', ...extra },
  });
}
const parseCookies = (h) => { const o = {}; if (!h) return o; for (const p of h.split(';')) { const i = p.indexOf('='); if (i > 0) { try { o[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); } catch { o[p.slice(0, i).trim()] = p.slice(i + 1).trim(); } } } return o; };
const extractToken = (req) => { const a = req.headers.get('authorization') || ''; return a.startsWith('Bearer ') ? a.slice(7).trim() : parseCookies(req.headers.get('cookie'))[COOKIE_NAME] || ''; };
const serializeUser = (r) => ({ id: r.id, email: r.email, name: r.name || '', role: r.role, provider: r.auth_provider, emailVerified: Boolean(r.email_verified) });
const serializeBoard = (r) => ({ id: r.id, ownerId: r.owner_id, title: r.title, description: r.description, slides: JSON.parse(r.data).slides, createdAt: r.created_at, updatedAt: r.updated_at });

function firebaseConfig(env) {
  const c = { apiKey: (env.FIREBASE_API_KEY || '').trim(), authDomain: (env.FIREBASE_AUTH_DOMAIN || '').trim(), projectId: (env.FIREBASE_PROJECT_ID || '').trim(), appId: (env.FIREBASE_APP_ID || '').trim() };
  if (!c.apiKey || !c.authDomain || !c.projectId || !c.appId) return null;
  if ((env.FIREBASE_STORAGE_BUCKET || '').trim()) c.storageBucket = env.FIREBASE_STORAGE_BUCKET.trim();
  if ((env.FIREBASE_MESSAGING_SENDER_ID || '').trim()) c.messagingSenderId = env.FIREBASE_MESSAGING_SENDER_ID.trim();
  return c;
}
async function verifyFirebase(idToken, projectId) {
  const parts = String(idToken || '').trim().split('.');
  if (parts.length !== 3) throw new Error('Malformed Firebase ID token.');
  let header, payload;
  try { header = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[0]))); payload = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[1]))); }
  catch { throw new Error('Invalid Firebase ID token encoding.'); }
  if (header.alg !== 'RS256' || !header.kid) throw new Error('Unsupported Firebase token algorithm or missing key ID.');
  if (!jwksCache || Date.now() > jwksExpiresAt) {
    const r = await fetch(JWKS_URL); if (!r.ok) throw new Error('Failed to fetch Firebase signing keys.');
    jwksCache = await r.json(); jwksExpiresAt = Date.now() + 3600 * 1000;
  }
  const jwk = (jwksCache.keys || []).find((k) => k.kid === header.kid);
  if (!jwk) throw new Error('Unknown Firebase signing key.');
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlDecode(parts[2]), enc.encode(parts[0] + '.' + parts[1]));
  if (!ok) throw new Error('Invalid Firebase ID token signature.');
  const now = Math.floor(Date.now() / 1000);
  if (payload.iss !== `https://securetoken.google.com/${projectId}`) throw new Error('Invalid Firebase token issuer.');
  if (payload.aud !== projectId) throw new Error('Invalid Firebase token audience.');
  if (typeof payload.exp !== 'number' || payload.exp <= now) throw new Error('Firebase ID token has expired.');
  if (!payload.email) throw new Error('Firebase token does not include an email address.');
  return { uid: payload.sub, email: payload.email.trim().toLowerCase(), name: typeof payload.name === 'string' ? payload.name.trim() : '', emailVerified: Boolean(payload.email_verified) };
}

function rateLimited(req) {
  const key = req.headers.get('cf-connecting-ip') || 'unknown';
  const now = Date.now(), rec = rateHits.get(key);
  if (!rec || now > rec.resetAt) { rateHits.set(key, { count: 1, resetAt: now + 15 * 60 * 1000 }); return false; }
  return ++rec.count > 120;
}
async function createSession(env, userId) {
  const raw = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const now = Date.now();
  await env.DB.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .bind(await sha256Hex(raw), userId, now, now + SESSION_TTL_MS).run();
  return { raw, cookie: `${COOKIE_NAME}=${encodeURIComponent(raw)}; HttpOnly; SameSite=Lax; Secure; Path=/; Max-Age=${SESSION_TTL_MS / 1000}` };
}
async function authUser(env, req) {
  const raw = extractToken(req); if (!raw) return null;
  const tokenHash = await sha256Hex(raw);
  const row = await env.DB.prepare('SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?')
    .bind(tokenHash, Date.now()).first();
  return row ? { user: row, tokenHash } : null;
}

async function handleApi(req, env, url) {
  const path = url.pathname, method = req.method;
  if (path === '/api/health') return json({ ok: true, app: 'PocketBoard', db: Boolean(env.DB), firebase: Boolean(firebaseConfig(env)) });
  if (!env.DB) return json({ error: 'Database not connected yet (D1 binding missing). The local-first app still works.' }, 503);
  if (rateLimited(req)) return json({ error: 'Too many requests. Try again later.' }, 429);

  let body = {};
  if (method !== 'GET' && method !== 'DELETE') {
    const text = await req.text();
    if (text.length > 2_000_000) return json({ error: 'Request too large.' }, 413);
    if (text) { try { body = JSON.parse(text); } catch { return json({ error: 'Invalid JSON request body.' }, 400); } }
  }
  const fb = firebaseConfig(env);

  if (path === '/api/auth/config' && method === 'GET')
    return json({ firebaseEnabled: Boolean(fb), firebaseConfig: fb, emailDeliveryConfigured: Boolean(fb) });

  if (path === '/api/auth/signup' && method === 'POST') {
    const email = String(body.email ?? '').trim().toLowerCase();
    if (!isValidEmail(email)) return json({ error: 'Enter a valid email address.' }, 400);
    if (String(body.password ?? '').length < 8) return json({ error: 'Password must be at least 8 characters.' }, 400);
    if (await env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).first())
      return json({ error: 'An account with this email already exists.' }, 409);
    const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first();
    const { hash, salt } = await hashPassword(body.password);
    const now = Date.now(), id = crypto.randomUUID();
    await env.DB.prepare(`INSERT INTO users (id, email, name, role, password_hash, password_salt, auth_provider, email_verified, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 'local', 0, ?, ?)`)
      .bind(id, email, String(body.name ?? '').trim().slice(0, 80), count.n === 0 ? 'owner' : 'viewer', hash, salt, now, now).run();
    const s = await createSession(env, id);
    const user = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
    return json({ user: serializeUser(user), token: s.raw }, 201, { 'Set-Cookie': s.cookie });
  }
  if (path === '/api/auth/login' && method === 'POST') {
    const email = String(body.email ?? '').trim().toLowerCase();
    const user = await env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();
    if (!user || user.auth_provider !== 'local' || !(await verifyPassword(body.password ?? '', user.password_salt, user.password_hash)))
      return json({ error: 'Wrong email or password.' }, 401);
    const s = await createSession(env, user.id);
    return json({ user: serializeUser(user), token: s.raw }, 200, { 'Set-Cookie': s.cookie });
  }
  if (path === '/api/auth/firebase' && method === 'POST') {
    if (!fb) return json({ error: 'Firebase Auth is not configured on this server yet.' }, 503);
    let profile;
    try { profile = await verifyFirebase(body.idToken, fb.projectId); }
    catch (e) { return json({ error: e.message }, 401); }
    let user = await env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(profile.email).first();
    const now = Date.now();
    if (!user) {
      const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first();
      const id = crypto.randomUUID();
      await env.DB.prepare(`INSERT INTO users (id, email, name, role, firebase_uid, auth_provider, email_verified, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 'firebase', ?, ?, ?)`)
        .bind(id, profile.email, profile.name, count.n === 0 ? 'owner' : 'viewer', profile.uid, profile.emailVerified ? 1 : 0, now, now).run();
      user = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
    }
    const s = await createSession(env, user.id);
    return json({ user: serializeUser(user), token: s.raw }, 200, { 'Set-Cookie': s.cookie });
  }

  const auth = await authUser(env, req);
  if (!auth) return json({ error: 'Sign in required.' }, 401);
  const me = auth.user;

  if (path === '/api/auth/me' && method === 'GET') return json({ user: serializeUser(me) });
  if (path === '/api/auth/logout' && method === 'POST') {
    await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(auth.tokenHash).run();
    return json({ ok: true }, 200, { 'Set-Cookie': `${COOKIE_NAME}=; HttpOnly; SameSite=Lax; Secure; Path=/; Max-Age=0` });
  }

  // Boards — every query is owner-scoped; another user's board is a 404.
  if (path === '/api/boards' && method === 'GET') {
    const { results } = await env.DB.prepare('SELECT * FROM boards WHERE owner_id = ? ORDER BY updated_at DESC').bind(me.id).all();
    return json({ boards: results.map(serializeBoard) });
  }
  if (path === '/api/boards' && method === 'POST') {
    const v = validateBoardPayload(body); if (v.error) return json({ error: v.error }, 400);
    const now = Date.now(), id = crypto.randomUUID();
    await env.DB.prepare('INSERT INTO boards (id, owner_id, title, description, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(id, me.id, v.value.title, v.value.description, JSON.stringify({ slides: v.value.slides }), now, now).run();
    const row = await env.DB.prepare('SELECT * FROM boards WHERE id = ? AND owner_id = ?').bind(id, me.id).first();
    return json({ board: serializeBoard(row) }, 201);
  }
  const m = path.match(/^\/api\/boards\/([^/]+)$/);
  if (m) {
    const id = decodeURIComponent(m[1]);
    const row = await env.DB.prepare('SELECT * FROM boards WHERE id = ? AND owner_id = ?').bind(id, me.id).first();
    if (!row) return json({ error: 'Board not found.' }, 404);
    if (method === 'GET') return json({ board: serializeBoard(row) });
    if (method === 'PUT') {
      const v = validateBoardPayload(body); if (v.error) return json({ error: v.error }, 400);
      await env.DB.prepare('UPDATE boards SET title = ?, description = ?, data = ?, updated_at = ? WHERE id = ? AND owner_id = ?')
        .bind(v.value.title, v.value.description, JSON.stringify({ slides: v.value.slides }), Date.now(), id, me.id).run();
      const updated = await env.DB.prepare('SELECT * FROM boards WHERE id = ? AND owner_id = ?').bind(id, me.id).first();
      return json({ board: serializeBoard(updated) });
    }
    if (method === 'DELETE') {
      await env.DB.prepare('DELETE FROM boards WHERE id = ? AND owner_id = ?').bind(id, me.id).run();
      return json({ ok: true });
    }
  }
  return json({ error: 'Not found.' }, 404);
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname.startsWith('/api/')) {
      try { return await handleApi(req, env, url); }
      catch (e) { return json({ error: 'Server error: ' + e.message }, 500); }
    }
    if (env.ASSETS) return env.ASSETS.fetch(req);
    return new Response('PocketBoard: static assets not bound.', { status: 503 });
  },
};
