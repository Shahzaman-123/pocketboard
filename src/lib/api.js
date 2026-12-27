// PocketBoard server API client (Day 2). Talks to the Cloudflare Worker +
// D1 API in worker.js when it is reachable; every caller falls back to the
// local-first store when it is not (local preview, SPA-only hosting, offline).
// Pure helpers (mergeBoards, diffBoards) have no DOM/fetch dependency and are
// unit-tested by scripts/verify.mjs. No secrets here: auth rides on the
// HttpOnly session cookie set by the Worker.

// ---- Pure board merge / diff (sync logic) ----

// Union of local + server boards by id. On conflict the server version wins.
// Returns the merged list plus the local-only boards that still need uploading.
export function mergeBoards(localBoards, serverBoards) {
  const serverById = new Map(serverBoards.map((b) => [b.id, b]));
  const localOnly = [];
  const merged = [];
  const seen = new Set();
  for (const local of localBoards) {
    seen.add(local.id);
    if (serverById.has(local.id)) merged.push(serverById.get(local.id));
    else { merged.push(local); localOnly.push(local); }
  }
  for (const server of serverBoards) {
    if (!seen.has(server.id)) merged.push(server);
  }
  return { boards: merged, localOnly };
}

// Content fingerprint for change detection. updatedAt is excluded: the server
// stamps its own, and a timestamp-only touch is not a content change.
export const boardFingerprint = (b) =>
  JSON.stringify({ title: b.title, description: b.description, slides: b.slides });

// Diff current boards against the last-synced snapshot (Map id -> fingerprint).
export function diffBoards(snapshot, boards) {
  const created = [], changed = [], deletedIds = [];
  const currentIds = new Set();
  for (const b of boards) {
    currentIds.add(b.id);
    if (!snapshot.has(b.id)) created.push(b);
    else if (snapshot.get(b.id) !== boardFingerprint(b)) changed.push(b);
  }
  for (const id of snapshot.keys()) if (!currentIds.has(id)) deletedIds.push(id);
  return { created, changed, deletedIds };
}

// ---- Sync status (tiny pub/sub for the Shell / Settings label) ----
// 'local' = no server sync, 'pending' = syncing or failed and awaiting retry,
// 'synced' = local cache matches the server.
let syncStatus = 'local';
const statusListeners = new Set();
export const getSyncStatus = () => syncStatus;
export function setSyncStatus(next) {
  if (next === syncStatus) return;
  syncStatus = next;
  for (const fn of statusListeners) { try { fn(syncStatus); } catch { /* listener errors never break sync */ } }
}
export function subscribeSyncStatus(fn) {
  statusListeners.add(fn);
  return () => statusListeners.delete(fn);
}
export const syncStatusLabel = (s) =>
  s === 'synced' ? 'Synced to cloud' : s === 'pending' ? 'Sync pending' : 'Local only';

// ---- Transport ----
let serverProbe = null; // cached Promise<boolean>

// One cached probe: the server counts as available only when /api/health
// answers real JSON with db:true. SPA fallback HTML (vite preview), a 404, or
// a network failure all mean "local only".
export function detectServer() {
  if (serverProbe) return serverProbe;
  serverProbe = (async () => {
    try {
      const res = await fetch('/api/health', { credentials: 'include', signal: AbortSignal.timeout(3500) });
      if (!res.ok) return false;
      const data = await res.json();
      return data?.ok === true && data?.db === true;
    } catch { return false; }
  })();
  return serverProbe;
}

// JSON fetch with credentials. Server errors surface as Error(server {error})
// with .status set; network / non-JSON failures throw without .status so
// callers can tell "server said no" apart from "server unreachable".
export async function apiFetch(path, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(path, {
      method,
      credentials: 'include',
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new Error('Could not reach the PocketBoard server.');
  }
  let data = null;
  try { data = await res.json(); } catch { /* non-JSON response */ }
  if (!res.ok) {
    const err = new Error(data?.error || `Server error (${res.status}).`);
    if (data?.error) err.status = res.status;
    throw err;
  }
  if (data === null) throw new Error('Unexpected response from the PocketBoard server.');
  return data;
}
