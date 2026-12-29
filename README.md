# PocketBoard

A carryable smart board as software: create presentation boards, draw
freehand on every slide, and present fullscreen on any screen, projector or
phone. English-only UI. Colour identity: deep ink navy + amber.

**Status: Day 4 of 4 COMPLETE (29 Dec 2026). Live at
https://pocketboard.shahzamaniqbal-studio.workers.dev — Worker + D1 +
Firebase bindings deployed, workers.dev toggle on, health verified
(`db: true`, `firebase: true`). Day 4 answered the owner's quality
criticism ("only one page, repeated erasing"): pages are now first-class
(board pages + graph pages, "add a new page instead of erasing"), graph
pages plot sin/cos/tan and any typed function of x with a/b sliders
(Desmos-style) plus a unit-circle angle tool (degrees/radians, quadrant,
sin/cos/tan), and the whiteboard gained line/rectangle/circle shape
tools (Excalidraw-style). Local logo/favicon applied (Sketchly skipped,
06:00 phone-approval rule). See COMPLETION-REPORT-2026-12-29.md.**

## Run it

```bash
npm install
npm run dev        # http://localhost:5181
npm run build      # production build into dist/
npm run preview    # http://localhost:4181
npm run verify     # logic test suite (scripts/verify.mjs)
node scripts/test-worker.mjs   # Worker API tests vs in-memory fake D1
```

Headless QA (needs `playwright-core` + a Chromium; run preview first):
`node scripts/headless-qa.mjs` — Day 3 run: 24/24 passed.

## What works (Day 1 core + Day 2 wiring + Day 3 polish + Day 4 graph pages)

- Real URL routing (react-router): `/`, `/login`, `/signup`, `/dashboard`,
  `/boards`, `/board/:id`, `/board/:id/present`, `/settings`. No hash
  routing; refresh stays on the page (verified headless, incl. deep routes).
- Owner signs up with their own email; first account = owner, later accounts
  = viewer (limited: own boards only, no JSON backup/restore). No seeded or
  demo login, no backdoor. A demo board is seeded only **after** signup.
- Local accounts: salted PBKDF2-SHA256 password hashing (WebCrypto),
  persistent 30-day session surviving refresh/reopen.
- Firebase Auth wiring for Google sign-in + email verification via
  `VITE_FIREBASE_*` env (see `.env.example`) or the Worker's
  `/api/auth/config`. Unconfigured = honest "not connected" message; email
  accounts keep working. To connect: create a Firebase project, enable
  Google + Email/Password, fill `.env`, add the deployed domain to Firebase
  authorized domains.
- Boards library: create, search, duplicate, delete (confirm dialog).
- Page editor: title/body/bullets, add board page / add graph page,
  duplicate/delete/reorder pages, per-page whiteboard (pen, straight
  line, rectangle, circle, eraser, undo, clear; mouse + touch; strokes
  stored normalised 0–1 so any screen replays them).
- Graph pages: up to 8 functions of x per page (presets sin/cos/tan/
  a*sin(b*x)/x^2/4/sqrt(abs(x)) or typed, e.g. `2*sin(x)+cos(2*x)`),
  safe hand-written expression parser (no eval; unknown names rejected
  with an honest error), a/b sliders, show/hide/remove per function,
  tan asymptotes break cleanly, unit-circle angle tool 0–360 degrees
  with radians/quadrant/sin/cos/tan readout (tan 90 = undefined).
  Graph pages render in Present mode and in the printable HTML export
  as inline SVG; shape strokes export as real line/rect/ellipse SVG.
- Present mode: fullscreen button, ←/→ arrow keys, slide counter, drawings
  rendered on the slide.
- Export: printable standalone HTML per board (browser Print → PDF) with
  each slide's whiteboard drawing rendered as inline SVG (960×540 stage,
  pen colour/width kept, eraser paints the board background, single-point
  strokes render as dots; all text escaped and stroke colours allow-listed
  to plain hex so tampered backup data cannot inject markup). JSON backup
  + restore in Settings (owner only).
- Empty states: empty library vs search-no-match are distinct (create /
  clear-search actions), dashboard zero state, and a no-slides guard in the
  editor and present mode for damaged/imported data.
- Mobile: rows wrap on small screens; boards/editor/present verified with
  no horizontal overflow at 390px (headless).
- Assistant: floating chat answering from your own board data offline
  (counts, titles, how-tos). Optional owner Groq key in Settings for live
  answers — stored only in the browser, never in code or backups.
- Dashboard totals reconcile with the library (boards/slides/strokes).
- **Server sync (Day 2):** the frontend probes `/api/health` once; when the
  Worker + D1 API answers with `db: true`, signup/login go server-first
  (server 409/401 errors shown as-is, never a silent local duplicate),
  Google sign-in exchanges the Firebase ID token at `/api/auth/firebase`,
  a live server cookie restores the session via `/api/auth/me`, and boards
  merge on login (union by id, server wins conflicts, local-only boards
  uploaded, demo seeded only when both sides are empty). Edits push in the
  background (600 ms debounce, POST/PUT/DELETE diffed against the
  last-synced snapshot); server ids are mapped to stable local ids so
  routes never change mid-edit. The header and Settings show the sync
  state: "Synced to cloud" / "Sync pending" / "Local only". With no server
  (local preview, offline) everything falls back to the Day 1 localStorage
  behaviour unchanged.

## Backend (written Day 1, wired Day 2, live since 27 Dec)

`worker.js` + `schema.sql` + `wrangler.toml`: Cloudflare Worker serving the
SPA (`not_found_handling = "single-page-application"`) plus a D1 shared-DB
API — `/api/health`, `/api/auth/config|signup|login|firebase|me|logout`,
owner-isolated `/api/boards` CRUD (another user's board = 404), PBKDF2
passwords, hashed session tokens (HttpOnly cookie + Bearer), Firebase RS256
JWKS verification when `FIREBASE_*` vars are set, rate limiting, payload
validation. The frontend now calls this API whenever it is reachable (see
Server sync above). Deployed 27 Dec 2026: D1 `pocketboard` + schema,
workers.dev toggle on, Firebase vars bound and the workers.dev domain added
to Firebase authorized domains, GitHub `Shahzaman-123/pocketboard` pushed.
Live: https://pocketboard.shahzamaniqbal-studio.workers.dev

## QA evidence

Day 4 (29 Dec 2026):

- `npm run verify` — **130 passed, 0 failed** (Day 3's 93 plus graph/angle/
  shape checks: sin/cos/a-b sliders/implicit multiply/power/sqrt values,
  bad functions rejected incl. injection attempts, tan asymptote breaks,
  angle quadrants and tan-90 undefined, graph caps/clamps, graph + shape
  SVG export escaping, worker graph validation).
- `node scripts/test-worker.mjs` — **45 passed, 0 failed**.
- `npm run build` — succeeds; JS 387.26 KB / gzip 105.86 KB, CSS 6.32 KB.
- Headless Chromium against `vite preview` — **31/31**, console clean
  (Day 3's 24 plus rectangle shape, graph page render, angle 45 sin/cos/
  tan readout, preset add, typed function, bad-function error, angle 90
  tan undefined). Graph page also screenshot-checked visually.

Day 3 (28 Dec 2026):

- `npm run verify` — **93 passed, 0 failed** (Day 2's 83 plus 10 export-SVG
  checks: svg/polyline rendered with scaled normalised points, pen
  colour/width kept, single-point dot, eraser = background at 4× width,
  stroke-count note gone, SVG only on drawn slides, malicious title/colour/
  width cannot inject markup).
- `node scripts/test-worker.mjs` — **45 passed, 0 failed** (unchanged).
- `npm run build` — succeeds; JS 373.71 KB / gzip 101.29 KB, CSS 5.92 KB.
- Headless Chromium against `vite preview` — **24/24**, console clean
  (Day 2's 17 plus search-no-match + clear search, 390px no-overflow on
  boards/editor/present, empty-library and dashboard-zero states). A
  separate 390px probe of landing/dashboard/boards/editor/present/settings
  found the boards page overflowing (584px) before the fix and clean on
  all six pages after it.
- Secrets scan over `src/`, `scripts/`, README — no Groq/OpenAI/Firebase
  key patterns, no private keys.

Day 2 (27 Dec 2026):

- `npm run verify` — **83 passed, 0 failed** (Day 1's 69 plus merge/diff
  sync-logic checks: union, server-wins, local-only, created/changed/
  deleted diff, timestamp-only touches ignored).
- `node scripts/test-worker.mjs` — **45 passed, 0 failed**: real Worker
  fetch handler vs in-memory fake D1 — health/config, owner then viewer
  signup, duplicate 409, wrong-password 401, `/me` via cookie + Bearer,
  boards CRUD, cross-user 404 on GET/PUT/DELETE, validation 400s, logout
  invalidates the session. No network, no real credentials.
- Store↔Worker sync simulation (throwaway harness, fake D1 + localStorage
  shim) — **16/16**: server signup seeds + uploads demo, duplicate 409,
  create/edit/delete propagate without id churn, sign-out kills the server
  session, second-device login pulls boards with no demo reseed, cookie
  session restore.
- `npm run build` — succeeds; JS 370.90 KB / gzip 100.51 KB, CSS 5.68 KB.
- Headless Chromium against `vite preview` (local-fallback mode) —
  **17/17**, console clean. This caught and fixed a sign-out race: the
  local session now clears synchronously before the server logout call.

Day 1 (26 Dec 2026): verify 69/69, headless 17/17 (landing, protected
redirect, signup→owner dashboard, demo seeded, deep-route refresh +
session, create/draw/present, backup, assistant, sign-out/in).

## Honest gaps

- Google sign-in live test still pending (Firebase is configured and the
  domain is authorized; the popup flow itself has not been exercised live
  yet).
- An account created local-only before deploy cannot sign in once the
  server is reachable (server 401 is shown); signing up with the same
  email on the server carries its local boards across via the merge.
- Offline edits to a board that also changed on the server lose to the
  server version at next login merge (server-wins by design).
- Groq live path untested (needs owner's own key; offline path tested).
- No staff invites/sharing yet; viewer role is account isolation only.

## Next (post-cycle, owner-ordered)

- Live account QA once the owner's own account exists (first account =
  owner, so no QA account was created): live signup/session/board-sync,
  Google popup, cross-account isolation on the live API.
- Beat-Excalidraw backlog from the 28 Dec research: infinite canvas with
  pan/zoom, text boxes on canvas, image insert, collaboration. Desmos
  backlog: tables of values, points of interest (max/min/intersections),
  polar/parametric. China smart-board features (split-screen dual app,
  wireless casting, AI handwriting-to-text) need hardware/native layers
  beyond this web build.
