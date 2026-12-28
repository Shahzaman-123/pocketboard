// PocketBoard pure logic — no DOM, no storage. Unit-tested by scripts/verify.mjs.

export const uid = () =>
  (globalThis.crypto?.randomUUID ? crypto.randomUUID() : 'id-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10));

export const isValidEmail = (e) =>
  typeof e === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e.trim()) && e.trim().length <= 160;

export function escapeHtml(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

// ---- Password hashing: PBKDF2-SHA256, per-user random salt (WebCrypto) ----
const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const unhex = (s) => { const a = new Uint8Array(s.length / 2); for (let i = 0; i < a.length; i++) a[i] = parseInt(s.substr(i * 2, 2), 16); return a; };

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
  let diff = 0;
  for (let i = 0; i < hash.length; i++) diff |= hash.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

// ---- Board / slide model ----
export function createSlide(partial = {}) {
  return {
    id: partial.id || uid(),
    title: String(partial.title ?? 'Untitled slide').slice(0, 160),
    body: String(partial.body ?? '').slice(0, 4000),
    bullets: Array.isArray(partial.bullets) ? partial.bullets.map((b) => String(b).slice(0, 300)).slice(0, 30) : [],
    strokes: Array.isArray(partial.strokes) ? partial.strokes : [],
  };
}
export function createBoard(partial = {}) {
  const now = Date.now();
  return {
    id: partial.id || uid(),
    title: String(partial.title ?? 'Untitled board').trim().slice(0, 120) || 'Untitled board',
    description: String(partial.description ?? '').slice(0, 500),
    slides: Array.isArray(partial.slides) && partial.slides.length ? partial.slides.map(createSlide) : [createSlide()],
    createdAt: partial.createdAt || now,
    updatedAt: partial.updatedAt || now,
  };
}
export function validateBoardInput({ title }) {
  const t = String(title ?? '').trim();
  if (!t) return 'Give the board a title.';
  if (t.length > 120) return 'Board title must be 120 characters or fewer.';
  return null;
}
export function demoBoard() {
  return createBoard({
    title: 'Welcome to PocketBoard',
    description: 'Your pocket presentation board. Edit me, present me, or delete me.',
    slides: [
      createSlide({ title: 'A big board, from your pocket', body: 'PocketBoard turns any screen, projector or phone into your presentation board.', bullets: ['Create boards and slides', 'Draw freehand on every slide', 'Present fullscreen with arrow keys'] }),
      createSlide({ title: 'How it works', body: 'Build slides on the left, draw on the whiteboard, then hit Present.', bullets: ['Pen colours, eraser, undo', 'Reorder, duplicate, delete slides', 'Export printable HTML or JSON backup'] }),
      createSlide({ title: 'Your turn', body: 'Delete this demo board whenever you like — your own boards live in the library.', bullets: [] }),
    ],
  });
}

// Slide operations (immutable, return new board)
const touch = (b) => ({ ...b, updatedAt: Date.now() });
export function addSlide(board, afterId) {
  const s = createSlide({ title: 'New slide' });
  const slides = [...board.slides];
  const i = afterId ? slides.findIndex((x) => x.id === afterId) : slides.length - 1;
  slides.splice(i + 1, 0, s);
  return { board: touch({ ...board, slides }), slideId: s.id };
}
export function duplicateSlide(board, slideId) {
  const i = board.slides.findIndex((x) => x.id === slideId);
  if (i < 0) return { board, slideId: null };
  const copy = createSlide({ ...structuredClone(board.slides[i]), id: uid(), title: board.slides[i].title + ' (copy)' });
  const slides = [...board.slides]; slides.splice(i + 1, 0, copy);
  return { board: touch({ ...board, slides }), slideId: copy.id };
}
export function deleteSlide(board, slideId) {
  if (board.slides.length <= 1) return board; // a board always keeps at least one slide
  return touch({ ...board, slides: board.slides.filter((x) => x.id !== slideId) });
}
export function moveSlide(board, slideId, dir) {
  const slides = [...board.slides];
  const i = slides.findIndex((x) => x.id === slideId);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= slides.length) return board;
  [slides[i], slides[j]] = [slides[j], slides[i]];
  return touch({ ...board, slides });
}
export function updateSlide(board, slideId, patch) {
  return touch({ ...board, slides: board.slides.map((x) => (x.id === slideId ? createSlide({ ...x, ...patch, id: x.id }) : x)) });
}
export function duplicateBoard(board) {
  const copy = structuredClone(board);
  copy.id = uid(); copy.title = (board.title + ' (copy)').slice(0, 120);
  copy.slides = copy.slides.map((s) => ({ ...s, id: uid() }));
  copy.createdAt = copy.updatedAt = Date.now();
  return copy;
}
export function searchBoards(boards, query) {
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return boards;
  return boards.filter((b) =>
    b.title.toLowerCase().includes(q) || b.description.toLowerCase().includes(q) ||
    b.slides.some((s) => s.title.toLowerCase().includes(q)));
}

// ---- Canvas stroke model: points normalised 0..1 so any screen size replays ----
export function createStroke({ color = '#f5a623', width = 4, eraser = false } = {}) {
  return { id: uid(), color, width, eraser: Boolean(eraser), points: [] };
}
export function addPoint(stroke, x, y) {
  const clamp = (v) => Math.min(1, Math.max(0, Number(v) || 0));
  return { ...stroke, points: [...stroke.points, { x: clamp(x), y: clamp(y) }] };
}
export function addStroke(slide, stroke) {
  if (!stroke.points.length) return slide;
  return { ...slide, strokes: [...slide.strokes, stroke] };
}
export function undoStroke(slide) { return { ...slide, strokes: slide.strokes.slice(0, -1) }; }
export function clearStrokes(slide) { return { ...slide, strokes: [] }; }

// ---- Totals (dashboard numbers must reconcile with the library) ----
export function totals(boards) {
  return {
    boards: boards.length,
    slides: boards.reduce((n, b) => n + b.slides.length, 0),
    drawings: boards.reduce((n, b) => n + b.slides.reduce((m, s) => m + s.strokes.length, 0), 0),
  };
}

// ---- Export: printable standalone HTML (all user text escaped) ----
// Drawings render as inline SVG on the same 960x540 stage the canvas uses,
// so normalised 0..1 points and stroke widths replay exactly. Eraser strokes
// paint the board background colour, matching the canvas. Stroke colours are
// allow-listed to plain hex so imported/backup data cannot inject markup.
const EXPORT_W = 960, EXPORT_H = 540, BOARD_BG = '#101a30';
const safeStrokeColor = (c) => (/^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(String(c ?? '')) ? String(c) : '#f5a623');
const safeStrokeWidth = (w) => Math.min(48, Math.max(1, Number(w) || 4));
export function slideDrawingSvg(slide) {
  const strokes = (Array.isArray(slide?.strokes) ? slide.strokes : []).filter((s) => Array.isArray(s?.points) && s.points.length);
  if (!strokes.length) return '';
  const clamp01 = (v) => Math.min(1, Math.max(0, Number(v) || 0));
  const shapes = strokes.map((s) => {
    const color = s.eraser ? BOARD_BG : safeStrokeColor(s.color);
    const width = safeStrokeWidth(s.eraser ? safeStrokeWidth(s.width) * 4 : s.width);
    const pts = s.points.map((p) => [(clamp01(p?.x) * EXPORT_W).toFixed(1), (clamp01(p?.y) * EXPORT_H).toFixed(1)]);
    if (pts.length === 1)
      return `<circle cx="${pts[0][0]}" cy="${pts[0][1]}" r="${(width / 2).toFixed(1)}" fill="${color}"/>`;
    return `<polyline points="${pts.map((p) => p.join(',')).join(' ')}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`;
  }).join('');
  return `<figure class="drawing"><svg viewBox="0 0 ${EXPORT_W} ${EXPORT_H}" role="img" aria-label="Whiteboard drawing" xmlns="http://www.w3.org/2000/svg"><rect width="${EXPORT_W}" height="${EXPORT_H}" fill="${BOARD_BG}"/>${shapes}</svg></figure>`;
}
export function exportBoardHtml(board) {
  const slides = board.slides.map((s, i) => `
    <section class="slide">
      <div class="num">${i + 1} / ${board.slides.length}</div>
      <h2>${escapeHtml(s.title)}</h2>
      ${s.body ? `<p>${escapeHtml(s.body)}</p>` : ''}
      ${s.bullets.length ? `<ul>${s.bullets.map((b) => `<li>${escapeHtml(b)}</li>`).join('')}</ul>` : ''}
      ${slideDrawingSvg(s)}
    </section>`).join('');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(board.title)} — PocketBoard</title>
<style>body{font-family:Georgia,serif;background:#0b1220;color:#f4f1e8;margin:0;padding:32px}
h1{color:#f5a623}.slide{border:1px solid #2a3752;border-radius:12px;padding:28px;margin:20px 0;page-break-inside:avoid}
.num{color:#f5a623;font-size:13px;letter-spacing:2px}.note{color:#9fb0cc;font-style:italic}
.drawing{margin:20px 0 4px}.drawing svg{display:block;width:100%;height:auto;border:1px solid #2a3752;border-radius:12px}
@media print{body{background:#fff;color:#111}.slide{border-color:#bbb}h1{color:#111}.drawing svg{border-color:#bbb;print-color-adjust:exact;-webkit-print-color-adjust:exact}}</style></head>
<body><h1>${escapeHtml(board.title)}</h1>${board.description ? `<p>${escapeHtml(board.description)}</p>` : ''}${slides}
<p class="note">Exported from PocketBoard. Use your browser Print dialog to save as PDF.</p></body></html>`;
}
export function exportBackupJson(boards, ownerEmail) {
  return JSON.stringify({ app: 'PocketBoard', version: 1, exportedAt: new Date().toISOString(), owner: ownerEmail, boards }, null, 2);
}
export function parseBackupJson(text) {
  const data = JSON.parse(text);
  if (data?.app !== 'PocketBoard' || !Array.isArray(data.boards)) throw new Error('Not a PocketBoard backup file.');
  return data.boards.map((b) => createBoard({ ...b, id: uid() }));
}

// ---- Offline assistant: answers from the owner's own board data ----
export function assistantAnswer(question, boards) {
  const q = String(question ?? '').toLowerCase();
  const t = totals(boards);
  if (!q.trim()) return 'Ask me about your boards — for example "how many boards do I have?"';
  if (/(how many|count|total).*(board)/.test(q) || q.includes('boards do i have'))
    return `You have ${t.boards} board(s) with ${t.slides} slide(s) and ${t.drawings} whiteboard stroke(s) in total.`;
  if (/(how many|count|total).*(slide)/.test(q)) return `You have ${t.slides} slide(s) across ${t.boards} board(s).`;
  if (q.includes('list') || q.includes('titles') || q.includes('which boards'))
    return boards.length ? 'Your boards: ' + boards.map((b) => `"${b.title}" (${b.slides.length} slides)`).join(', ') + '.' : 'You have no boards yet. Create one from the Boards page.';
  if (q.includes('present')) return 'Open a board, then press Present. Use the left and right arrow keys to move between slides, and Esc to exit fullscreen.';
  if (q.includes('export') || q.includes('pdf') || q.includes('backup'))
    return 'In a board you can export printable HTML (print it to PDF from your browser). A full JSON backup is in Settings, owner only.';
  if (q.includes('draw') || q.includes('whiteboard') || q.includes('pen'))
    return 'Every slide has a whiteboard: pick a pen colour, draw with mouse or touch, use the eraser, undo, or clear. Drawings show in Present mode too.';
  const hit = boards.find((b) => q.includes(b.title.toLowerCase()));
  if (hit) return `"${hit.title}" has ${hit.slides.length} slide(s): ${hit.slides.map((s) => s.title).join(' · ')}.`;
  return `I can answer from your board data offline (${t.boards} board(s), ${t.slides} slide(s)). Try "list my boards" or "how many slides?". For open questions, add your own Groq key in Settings.`;
}
