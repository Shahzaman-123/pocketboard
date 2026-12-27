// Local-first store with server sync (Day 2). localStorage stays the instant
// UI source so the app works with zero backend; when the Worker + D1 API is
// reachable (see lib/api.js), auth goes server-first and boards sync to the
// shared DB in the background. Server board ids are mapped to stable local
// ids (pb_server_ids_*) so routes never change under the user mid-edit.
import { hashPassword, verifyPassword, isValidEmail, uid, demoBoard, createBoard } from './core.js';
import { detectServer, apiFetch, mergeBoards, diffBoards, boardFingerprint, setSyncStatus } from './api.js';

const USERS = 'pb_users_v1';
const SESSION = 'pb_session_v1';
const boardsKey = (userId) => `pb_boards_v1_${userId}`;
const serverIdsKey = (userId) => `pb_server_ids_v1_${userId}`;
const read = (k, fallback) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : fallback; } catch { return fallback; } };
const write = (k, v) => localStorage.setItem(k, JSON.stringify(v));

export const getUsers = () => read(USERS, []);
const saveUsers = (u) => write(USERS, u);
export const publicUser = (u) => u && ({ id: u.id, email: u.email, name: u.name, role: u.role, provider: u.provider, emailVerified: Boolean(u.emailVerified) });

export function currentUser() {
  const s = read(SESSION, null);
  if (!s || s.expiresAt < Date.now()) return null;
  return publicUser(getUsers().find((u) => u.id === s.userId));
}
function startSession(userId) {
  write(SESSION, { userId, token: uid() + uid(), expiresAt: Date.now() + 30 * 24 * 60 * 60 * 1000 });
}
export function signOut() { localStorage.removeItem(SESSION); }

function seedDemoIfFirstBoard(userId) {
  if (!localStorage.getItem(boardsKey(userId))) write(boardsKey(userId), [demoBoard()]);
}

// First account becomes the owner; later accounts are viewers (limited role:
// they see only their own boards, no Settings backup/export of other
// people's data — boards are always isolated per account).
export async function signUpLocal({ name, email, password }) {
  email = String(email ?? '').trim().toLowerCase();
  if (!isValidEmail(email)) throw new Error('Enter a valid email address.');
  if (String(password ?? '').length < 8) throw new Error('Password must be at least 8 characters.');
  const users = getUsers();
  if (users.some((u) => u.email === email)) throw new Error('An account with this email already exists. Sign in instead.');
  const { hash, salt } = await hashPassword(password);
  const user = {
    id: uid(), email, name: String(name ?? '').trim().slice(0, 80) || email.split('@')[0],
    role: users.length === 0 ? 'owner' : 'viewer', provider: 'local',
    passwordHash: hash, passwordSalt: salt, emailVerified: false, createdAt: Date.now(),
  };
  saveUsers([...users, user]);
  seedDemoIfFirstBoard(user.id);
  startSession(user.id);
  return publicUser(user);
}

export async function signInLocal({ email, password }) {
  email = String(email ?? '').trim().toLowerCase();
  const user = getUsers().find((u) => u.email === email);
  if (!user || user.provider !== 'local') throw new Error('No local account for this email. Sign up first, or use Google if connected.');
  if (!(await verifyPassword(password, user.passwordSalt, user.passwordHash))) throw new Error('Wrong password.');
  startSession(user.id);
  return publicUser(user);
}

// Google / Firebase accounts land here after Firebase verifies identity.
export function signInExternal({ email, name, emailVerified }) {
  email = String(email ?? '').trim().toLowerCase();
  if (!isValidEmail(email)) throw new Error('Google account did not provide a valid email.');
  const users = getUsers();
  let user = users.find((u) => u.email === email);
  if (!user) {
    user = {
      id: uid(), email, name: String(name ?? '').trim().slice(0, 80) || email.split('@')[0],
      role: users.length === 0 ? 'owner' : 'viewer', provider: 'firebase',
      emailVerified: Boolean(emailVerified), createdAt: Date.now(),
    };
    saveUsers([...users, user]);
    seedDemoIfFirstBoard(user.id);
  } else if (emailVerified && !user.emailVerified) {
    user = { ...user, emailVerified: true };
    saveUsers(users.map((u) => (u.id === user.id ? user : u)));
  }
  startSession(user.id);
  return publicUser(user);
}

export const getBoards = (userId) => read(boardsKey(userId), []).map((b) => createBoard(b));
const writeBoardsRaw = (userId, boards) => write(boardsKey(userId), boards);
// Every UI save goes through here: cache instantly, sync in the background.
export function saveBoards(userId, boards) {
  writeBoardsRaw(userId, boards);
  scheduleSync(userId, boards);
}

// Groq key: owner-entered, browser-only, never in code or exports.
export const getGroqKey = () => localStorage.getItem('pb_groq_key') || '';
export const setGroqKey = (k) => (k ? localStorage.setItem('pb_groq_key', k.trim()) : localStorage.removeItem('pb_groq_key'));

// ---------------------------------------------------------------------------
// Server sync (Day 2). All of it is best-effort: failures set the sync status
// to 'pending' and never block or break the local-first UI.
// ---------------------------------------------------------------------------

// External board changes (initial merge) notify mounted views to re-read cache.
const boardsListeners = new Set();
export function subscribeBoardsChanged(fn) {
  boardsListeners.add(fn);
  return () => boardsListeners.delete(fn);
}
const notifyBoardsChanged = () => { for (const fn of boardsListeners) { try { fn(); } catch { /* ignore */ } } };

let snapshot = null;        // Map localBoardId -> fingerprint, last synced state
let snapshotUserId = null;
let syncTimer = null;
let syncInFlight = null;
let initialSyncPromise = null;
let initialSyncUserId = null;

const getServerIds = (userId) => read(serverIdsKey(userId), {});
const setServerId = (userId, localId, serverId) => {
  const map = getServerIds(userId);
  if (serverId) map[localId] = serverId; else delete map[localId];
  write(serverIdsKey(userId), map);
};
const serverIdFor = (userId, localId) => getServerIds(userId)[localId] || localId;
const isServerUser = (userId) => Boolean(getUsers().find((u) => u.id === userId)?.server);

// Mirror a server account into the local store so currentUser() stays sync
// and boards keep a stable local home. A pre-existing local account with the
// same email is rekeyed to the server id, carrying its boards across.
function mirrorServerUser(serverUser) {
  const users = getUsers();
  const byId = users.find((u) => u.id === serverUser.id);
  const byEmail = users.find((u) => u.email === serverUser.email && u.id !== serverUser.id);
  if (byEmail) {
    const carried = getBoards(byEmail.id);
    const existing = getBoards(serverUser.id);
    if (carried.length) {
      const merged = mergeBoards(existing, carried).boards;
      writeBoardsRaw(serverUser.id, merged);
    }
    localStorage.removeItem(boardsKey(byEmail.id));
    localStorage.removeItem(serverIdsKey(byEmail.id));
  }
  const record = {
    ...(byId || {}),
    id: serverUser.id, email: serverUser.email, name: serverUser.name || serverUser.email.split('@')[0],
    role: serverUser.role, provider: serverUser.provider,
    emailVerified: Boolean(serverUser.emailVerified), server: true,
    createdAt: byId?.createdAt || Date.now(),
  };
  saveUsers([...users.filter((u) => u.id !== serverUser.id && u.email !== serverUser.email), record]);
  startSession(record.id);
  return publicUser(record);
}

// Initial merge after login / on load: union local + server boards (server
// wins conflicts), upload local-only boards, seed the demo only when both
// sides are empty. Runs once per user per page load; safe to call repeatedly.
export function ensureBoardsSynced(user) {
  if (!user) return Promise.resolve(null);
  // Cached per user, unless the local cache was wiped since (then re-merge).
  if (initialSyncPromise && initialSyncUserId === user.id && localStorage.getItem(boardsKey(user.id)))
    return initialSyncPromise;
  initialSyncUserId = user.id;
  initialSyncPromise = (async () => {
    if (!isServerUser(user.id) || !(await detectServer())) { setSyncStatus('local'); return null; }
    setSyncStatus('pending');
    try {
      const { boards: serverBoards } = await apiFetch('/api/boards');
      // Translate server ids back to stable local ids where we know the map.
      const idMap = getServerIds(user.id);
      const reverse = Object.fromEntries(Object.entries(idMap).map(([local, server]) => [server, local]));
      const translated = serverBoards.map((b) => createBoard({ ...b, id: reverse[b.id] || b.id }));
      let local = getBoards(user.id);
      if (!local.length && !translated.length) local = [demoBoard()];
      const { boards: merged, localOnly } = mergeBoards(local, translated);
      snapshot = new Map();
      snapshotUserId = user.id;
      for (const b of translated) snapshot.set(b.id, boardFingerprint(b));
      // Upload local-only boards; the server assigns ids, we keep local ids
      // in the UI and remember the mapping for PUT/DELETE.
      for (const b of localOnly) {
        const { board: created } = await apiFetch('/api/boards', {
          method: 'POST',
          body: { title: b.title, description: b.description, slides: b.slides },
        });
        setServerId(user.id, b.id, created.id);
        snapshot.set(b.id, boardFingerprint(b));
      }
      writeBoardsRaw(user.id, merged);
      setSyncStatus('synced');
      notifyBoardsChanged();
      return merged;
    } catch {
      setSyncStatus('pending');
      initialSyncPromise = null; // allow the next save / mount to retry
      initialSyncUserId = null;
      return null;
    }
  })();
  return initialSyncPromise;
}

// Debounced background push of local edits: POST new, PUT changed, DELETE
// removed, diffed against the last-synced snapshot.
function scheduleSync(userId, boards) {
  if (!isServerUser(userId)) return;
  clearTimeout(syncTimer);
  setSyncStatus('pending');
  syncTimer = setTimeout(() => { pushSync(userId, boards); }, 600);
}

async function pushSync(userId, boards) {
  if (syncInFlight) { // coalesce: re-run with the freshest cache afterwards
    syncInFlight.then(() => scheduleSync(userId, getBoards(userId)));
    return;
  }
  if (!(await detectServer())) { setSyncStatus('local'); return; }
  if (!snapshot || snapshotUserId !== userId) {
    const user = publicUser(getUsers().find((u) => u.id === userId));
    await ensureBoardsSynced(user);
    if (!snapshot || snapshotUserId !== userId) return; // still pending; next save retries
    boards = getBoards(userId);
  }
  syncInFlight = (async () => {
    try {
      const { created, changed, deletedIds } = diffBoards(snapshot, boards);
      for (const b of created) {
        const { board: made } = await apiFetch('/api/boards', {
          method: 'POST',
          body: { title: b.title, description: b.description, slides: b.slides },
        });
        setServerId(userId, b.id, made.id);
        snapshot.set(b.id, boardFingerprint(b));
      }
      for (const b of changed) {
        try {
          await apiFetch(`/api/boards/${encodeURIComponent(serverIdFor(userId, b.id))}`, {
            method: 'PUT',
            body: { title: b.title, description: b.description, slides: b.slides },
          });
        } catch (err) {
          if (err.status !== 404) throw err;
          // Deleted on the server elsewhere: recreate it under a fresh id.
          const { board: made } = await apiFetch('/api/boards', {
            method: 'POST',
            body: { title: b.title, description: b.description, slides: b.slides },
          });
          setServerId(userId, b.id, made.id);
        }
        snapshot.set(b.id, boardFingerprint(b));
      }
      for (const id of deletedIds) {
        try {
          await apiFetch(`/api/boards/${encodeURIComponent(serverIdFor(userId, id))}`, { method: 'DELETE' });
        } catch (err) { if (err.status !== 404) throw err; }
        setServerId(userId, id, null);
        snapshot.delete(id);
      }
      setSyncStatus('synced');
    } catch {
      setSyncStatus('pending'); // non-blocking; the next save retries the diff
    } finally {
      syncInFlight = null;
    }
  })();
  return syncInFlight;
}

// ---------------------------------------------------------------------------
// Server-first auth with local fallback. When the server answers (409/401/
// 400) its error is shown as-is — never silently create a local duplicate.
// Only an unreachable server falls back to the Day 1 local behaviour.
// ---------------------------------------------------------------------------

export async function signUp({ name, email, password }) {
  if (await detectServer()) {
    try {
      const { user } = await apiFetch('/api/auth/signup', { method: 'POST', body: { name, email, password } });
      const mirrored = mirrorServerUser(user);
      await ensureBoardsSynced(mirrored);
      return mirrored;
    } catch (err) {
      if (err.status) throw err;
      // Server vanished between probe and signup: fall through to local.
    }
  }
  setSyncStatus('local');
  return signUpLocal({ name, email, password });
}

export async function signIn({ email, password }) {
  if (await detectServer()) {
    try {
      const { user } = await apiFetch('/api/auth/login', { method: 'POST', body: { email, password } });
      const mirrored = mirrorServerUser(user);
      await ensureBoardsSynced(mirrored);
      return mirrored;
    } catch (err) {
      if (err.status) throw err;
    }
  }
  setSyncStatus('local');
  return signInLocal({ email, password });
}

// Google: exchange the Firebase ID token for a server session when possible;
// a server without Firebase config (503) or no server at all keeps the Day 1
// local external-account path.
export async function signInGoogle(profile) {
  if (profile?.idToken && (await detectServer())) {
    try {
      const { user } = await apiFetch('/api/auth/firebase', { method: 'POST', body: { idToken: profile.idToken } });
      const mirrored = mirrorServerUser(user);
      await ensureBoardsSynced(mirrored);
      return mirrored;
    } catch (err) {
      if (err.status && err.status !== 503) throw err;
    }
  }
  setSyncStatus('local');
  return signInExternal(profile);
}

// On load with no local session, a live server cookie restores the user.
export async function restoreServerSession() {
  const existing = currentUser();
  if (existing) return existing;
  if (!(await detectServer())) return null;
  try {
    const { user } = await apiFetch('/api/auth/me');
    const mirrored = mirrorServerUser(user);
    await ensureBoardsSynced(mirrored);
    return mirrored;
  } catch {
    return null; // 401 (no cookie) or unreachable: stay signed out locally
  }
}

export async function signOutEverywhere() {
  // Local session clears synchronously, before any await, so a fast
  // navigation can never resurrect the signed-in state.
  const probe = detectServer();
  signOut();
  snapshot = null;
  snapshotUserId = null;
  initialSyncPromise = null;
  initialSyncUserId = null;
  setSyncStatus('local');
  try {
    if (await probe) await apiFetch('/api/auth/logout', { method: 'POST', body: {} });
  } catch { /* best effort: local sign-out above already happened */ }
}
