// PocketBoard Worker API tests (Day 2): real worker.js fetch handler against
// an in-memory fake D1. No network, no real credentials.
// Run: node scripts/test-worker.mjs   (exit 1 on any failure)
import worker from '../worker.js';

// Minimal D1 stand-in covering exactly the SQL worker.js issues:
// prepare(sql).bind(...args).first() / .all() / .run()
function fakeD1() {
  const tables = { users: [], sessions: [], boards: [] };
  const norm = (sql) => sql.replace(/\s+/g, ' ').trim();
  function execute(sql, args) {
    const q = norm(sql);
    if (q.startsWith('INSERT INTO')) {
      const table = q.match(/INSERT INTO (\w+)/)[1];
      const cols = q.match(/\(([^)]+)\) VALUES/)[1].split(',').map((c) => c.trim());
      // Literal values in the column list (e.g. 'local', 0) are part of the
      // VALUES list, not bound args; walk both in order.
      const values = q.match(/VALUES \(([^)]+)\)/)[1].split(',').map((v) => v.trim());
      const row = {};
      let ai = 0;
      cols.forEach((col, i) => {
        const v = values[i];
        row[col] = v === '?' ? args[ai++] : /^'.*'$/.test(v) ? v.slice(1, -1) : Number(v);
      });
      tables[table].push(row);
      return { rows: [] };
    }
    if (q.startsWith('SELECT COUNT(*) AS n FROM users')) return { rows: [{ n: tables.users.length }] };
    if (q.startsWith('SELECT u.* FROM sessions')) {
      const [tokenHash, now] = args;
      const s = tables.sessions.find((x) => x.token_hash === tokenHash && x.expires_at > now);
      const u = s && tables.users.find((x) => x.id === s.user_id);
      return { rows: u ? [u] : [] };
    }
    if (q.startsWith('SELECT id FROM users WHERE email')) {
      return { rows: tables.users.filter((u) => u.email === args[0]).map((u) => ({ id: u.id })) };
    }
    if (q.startsWith('SELECT * FROM users WHERE email')) return { rows: tables.users.filter((u) => u.email === args[0]) };
    if (q.startsWith('SELECT * FROM users WHERE id')) return { rows: tables.users.filter((u) => u.id === args[0]) };
    if (q.startsWith('SELECT * FROM boards WHERE owner_id')) {
      return { rows: tables.boards.filter((b) => b.owner_id === args[0]).sort((a, b) => b.updated_at - a.updated_at) };
    }
    if (q.startsWith('SELECT * FROM boards WHERE id')) {
      return { rows: tables.boards.filter((b) => b.id === args[0] && b.owner_id === args[1]) };
    }
    if (q.startsWith('UPDATE boards SET')) {
      const [title, description, data, updatedAt, id, ownerId] = args;
      const row = tables.boards.find((b) => b.id === id && b.owner_id === ownerId);
      if (row) Object.assign(row, { title, description, data, updated_at: updatedAt });
      return { rows: [] };
    }
    if (q.startsWith('DELETE FROM sessions')) {
      tables.sessions = tables.sessions.filter((s) => s.token_hash !== args[0]);
      return { rows: [] };
    }
    if (q.startsWith('DELETE FROM boards')) {
      tables.boards = tables.boards.filter((b) => !(b.id === args[0] && b.owner_id === args[1]));
      return { rows: [] };
    }
    throw new Error('fakeD1 does not understand SQL: ' + q);
  }
  return {
    prepare(sql) {
      const stmt = (args) => ({
        first: async () => execute(sql, args).rows[0] ?? null,
        all: async () => ({ results: execute(sql, args).rows }),
        run: async () => execute(sql, args),
      });
      return { bind: (...args) => stmt(args), ...stmt([]) };
    },
  };
}

const env = { DB: fakeD1() };
let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; console.log('  ok  ' + name); } else { fail++; console.log('FAIL  ' + name); } };
const eq = (name, a, b) => ok(`${name} (${JSON.stringify(a)} === ${JSON.stringify(b)})`, a === b);

async function call(method, path, { body, cookie, token } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await worker.fetch(new Request('http://pocketboard.test' + path, {
    method, headers, body: body !== undefined ? JSON.stringify(body) : undefined,
  }), env);
  const data = await res.json().catch(() => null);
  const setCookie = res.headers.get('set-cookie') || '';
  return { status: res.status, data, cookie: setCookie.split(';')[0] || cookie };
}

const slide = { id: 's1', title: 'Intro', body: 'Hello', bullets: ['one'], strokes: [] };

// Health + config (no Firebase vars set => honestly disabled)
{
  const h = await call('GET', '/api/health');
  eq('health status', h.status, 200);
  ok('health reports db true, firebase false', h.data.ok === true && h.data.db === true && h.data.firebase === false);
  const c = await call('GET', '/api/auth/config');
  ok('auth config firebase disabled without vars', c.data.firebaseEnabled === false && c.data.firebaseConfig === null);
  const f = await call('POST', '/api/auth/firebase', { body: { idToken: 'x.y.z' } });
  eq('firebase exchange without config is 503', f.status, 503);
}

// Signup: first user is owner, second is viewer; validation + duplicate
const owner = await call('POST', '/api/auth/signup', { body: { name: 'Owner One', email: 'owner@example.com', password: 'owner-pass-123' } });
eq('signup owner status 201', owner.status, 201);
eq('first user role is owner', owner.data.user.role, 'owner');
ok('signup returns token + session cookie', Boolean(owner.data.token) && owner.cookie.startsWith('pb_auth='));
ok('signup user has no password fields', !('password_hash' in owner.data.user) && !('password' in owner.data.user));

const dup = await call('POST', '/api/auth/signup', { body: { name: 'Copy', email: 'owner@example.com', password: 'other-pass-123' } });
eq('duplicate email signup is 409', dup.status, 409);
ok('duplicate error message present', /already exists/.test(dup.data.error));

const viewer = await call('POST', '/api/auth/signup', { body: { name: 'Viewer Two', email: 'viewer@example.com', password: 'viewer-pass-123' } });
eq('second user role is viewer', viewer.data.user.role, 'viewer');

eq('short password signup is 400', (await call('POST', '/api/auth/signup', { body: { email: 'a@example.com', password: 'short' } })).status, 400);
eq('invalid email signup is 400', (await call('POST', '/api/auth/signup', { body: { email: 'nope', password: 'long-enough-1' } })).status, 400);

// Login: wrong password 401, correct works, unknown email 401
eq('login wrong password is 401', (await call('POST', '/api/auth/login', { body: { email: 'owner@example.com', password: 'wrong-pass-123' } })).status, 401);
eq('login unknown email is 401', (await call('POST', '/api/auth/login', { body: { email: 'ghost@example.com', password: 'whatever-123' } })).status, 401);
const login = await call('POST', '/api/auth/login', { body: { email: 'owner@example.com', password: 'owner-pass-123' } });
eq('login correct password is 200', login.status, 200);
eq('login returns same user id', login.data.user.id, owner.data.user.id);

// /me via cookie and via Bearer; unauthenticated is 401
const me = await call('GET', '/api/auth/me', { cookie: login.cookie });
eq('me via cookie returns owner', me.data.user.email, 'owner@example.com');
const meBearer = await call('GET', '/api/auth/me', { token: login.data.token });
eq('me via Bearer returns owner', meBearer.data.user.email, 'owner@example.com');
eq('me without session is 401', (await call('GET', '/api/auth/me')).status, 401);
eq('boards without session is 401', (await call('GET', '/api/boards')).status, 401);

// Boards CRUD (owner)
const created = await call('POST', '/api/boards', { cookie: login.cookie, body: { title: 'Pitch', description: 'Q1', slides: [slide] } });
eq('create board status 201', created.status, 201);
ok('server assigns board id', typeof created.data.board.id === 'string' && created.data.board.id.length > 8);
eq('created board slides round-trip', created.data.board.slides[0].title, 'Intro');
const boardId = created.data.board.id;

const list = await call('GET', '/api/boards', { cookie: login.cookie });
eq('list boards count', list.data.boards.length, 1);
eq('list contains created board', list.data.boards[0].id, boardId);

const got = await call('GET', `/api/boards/${boardId}`, { cookie: login.cookie });
eq('get board by id', got.data.board.title, 'Pitch');

const updated = await call('PUT', `/api/boards/${boardId}`, {
  cookie: login.cookie,
  body: { title: 'Pitch v2', description: 'Q2', slides: [slide, { ...slide, id: 's2', title: 'Second' }] },
});
eq('update board title', updated.data.board.title, 'Pitch v2');
eq('update board slide count', updated.data.board.slides.length, 2);

// Validation errors
const badTitle = await call('POST', '/api/boards', { cookie: login.cookie, body: { title: '  ', slides: [slide] } });
eq('empty board title is 400', badTitle.status, 400);
eq('empty title error message', badTitle.data.error, 'Give the board a title.');
eq('zero slides is 400', (await call('POST', '/api/boards', { cookie: login.cookie, body: { title: 'X', slides: [] } })).status, 400);
eq('update with empty title is 400', (await call('PUT', `/api/boards/${boardId}`, { cookie: login.cookie, body: { title: '', slides: [slide] } })).status, 400);

// Cross-user isolation: viewer's view of owner's board is 404 everywhere
eq('cross-user GET board is 404', (await call('GET', `/api/boards/${boardId}`, { cookie: viewer.cookie })).status, 404);
eq('cross-user PUT board is 404', (await call('PUT', `/api/boards/${boardId}`, { cookie: viewer.cookie, body: { title: 'Hijack', slides: [slide] } })).status, 404);
eq('cross-user DELETE board is 404', (await call('DELETE', `/api/boards/${boardId}`, { cookie: viewer.cookie })).status, 404);
eq('viewer board list is empty', (await call('GET', '/api/boards', { cookie: viewer.cookie })).data.boards.length, 0);
eq('owner board untouched by cross-user attempts', (await call('GET', `/api/boards/${boardId}`, { cookie: login.cookie })).data.board.title, 'Pitch v2');

// Delete own board, then it is gone
eq('delete own board is 200', (await call('DELETE', `/api/boards/${boardId}`, { cookie: login.cookie })).status, 200);
eq('deleted board GET is 404', (await call('GET', `/api/boards/${boardId}`, { cookie: login.cookie })).status, 404);
eq('list empty after delete', (await call('GET', '/api/boards', { cookie: login.cookie })).data.boards.length, 0);

// Logout invalidates the session (cookie and token both dead)
eq('logout is 200', (await call('POST', '/api/auth/logout', { cookie: login.cookie, body: {} })).status, 200);
eq('me after logout is 401', (await call('GET', '/api/auth/me', { cookie: login.cookie })).status, 401);
eq('Bearer token after logout is 401', (await call('GET', '/api/auth/me', { token: login.data.token })).status, 401);
eq('other user session survives logout', (await call('GET', '/api/auth/me', { cookie: viewer.cookie })).status, 200);

console.log(`\nPocketBoard worker tests: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
