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
export const PAGE_KINDS = ['board', 'graph'];
export const GRAPH_COLORS = ['#f5a623', '#38bdf8', '#4ade80', '#f87171', '#c084fc', '#f4f1e8'];
export function normaliseGraph(g) {
  const fns = Array.isArray(g?.functions) ? g.functions : [];
  return {
    functions: fns.slice(0, 8).map((f, i) => ({
      id: String(f?.id || uid()),
      expr: String(f?.expr ?? '').slice(0, 120),
      color: GRAPH_COLORS.includes(f?.color) ? f.color : GRAPH_COLORS[i % GRAPH_COLORS.length],
      visible: f?.visible !== false,
    })),
    angle: Math.min(360, Math.max(0, Number.isFinite(Number(g?.angle)) ? Number(g.angle) : 45)),
    showAngle: g?.showAngle !== false,
    a: Math.min(5, Math.max(-5, Number.isFinite(Number(g?.a)) ? Number(g.a) : 1)),
    b: Math.min(5, Math.max(-5, Number.isFinite(Number(g?.b)) ? Number(g.b) : 1)),
  };
}
export function createSlide(partial = {}) {
  const kind = PAGE_KINDS.includes(partial.kind) ? partial.kind : 'board';
  return {
    id: partial.id || uid(),
    kind,
    title: String(partial.title ?? (kind === 'graph' ? 'Graph page' : 'Untitled page')).slice(0, 160),
    body: String(partial.body ?? '').slice(0, 4000),
    bullets: Array.isArray(partial.bullets) ? partial.bullets.map((b) => String(b).slice(0, 300)).slice(0, 30) : [],
    strokes: Array.isArray(partial.strokes) ? partial.strokes : [],
    graph: normaliseGraph(partial.graph),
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
      createSlide({ kind: 'graph', title: 'Graph page: sin and cos', body: 'Drag the a and b sliders, change the angle, or type your own function of x. Add a new page instead of erasing.', graph: { functions: [{ expr: 'a*sin(b*x)', color: '#f5a623' }, { expr: 'cos(x)', color: '#38bdf8' }], angle: 45, a: 1, b: 1 } }),
    ],
  });
}

// Slide operations (immutable, return new board)
const touch = (b) => ({ ...b, updatedAt: Date.now() });
export function addSlide(board, afterId, kind = 'board') {
  const s = kind === 'graph'
    ? createSlide({ kind: 'graph', title: 'Graph page', graph: { functions: [{ expr: 'sin(x)', color: '#f5a623' }], angle: 45, a: 1, b: 1 } })
    : createSlide({ title: 'New page' });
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
export const SHAPE_KINDS = ['pen', 'line', 'rect', 'circle'];
export function createStroke({ color = '#f5a623', width = 4, eraser = false, shape = 'pen' } = {}) {
  return { id: uid(), color, width, eraser: Boolean(eraser), shape: SHAPE_KINDS.includes(shape) ? shape : 'pen', points: [] };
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


// ---- Graph pages (Day 4): safe expression engine, no eval ----
// Grammar: numbers, x, a, b, pi, e, + - * / ^ ( ), unary -, functions
// sin cos tan asin acos atan sqrt abs log ln exp. Implicit multiply: 2x, 2(x+1), a sin(x) written a*sin(x) or asin conflicts avoided.
const GRAPH_FUNCS = { sin: Math.sin, cos: Math.cos, tan: Math.tan, asin: Math.asin, acos: Math.acos, atan: Math.atan, sqrt: Math.sqrt, abs: Math.abs, log: Math.log10, ln: Math.log, exp: Math.exp };
export function compileExpression(expr) {
  const src = String(expr ?? '').trim().toLowerCase().replace(/^y\s*=\s*/, '');
  if (!src) throw new Error('Type a function of x, for example sin(x).');
  if (src.length > 120) throw new Error('Function is too long (120 characters max).');
  if (!/^[0-9a-z\s.+\-*/^()]+$/.test(src)) throw new Error('Only numbers, x, a, b, pi, e and + - * / ^ ( ) are allowed.');
  const tokens = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (/[0-9.]/.test(c)) {
      let j = i; while (j < src.length && /[0-9.]/.test(src[j])) j++;
      const n = Number(src.slice(i, j));
      if (!Number.isFinite(n)) throw new Error('Bad number in function.');
      tokens.push({ t: 'num', v: n }); i = j; continue;
    }
    if (/[a-z]/.test(c)) {
      let j = i; while (j < src.length && /[a-z]/.test(src[j])) j++;
      const word = src.slice(i, j);
      if (word === 'x' || word === 'a' || word === 'b') tokens.push({ t: 'var', v: word });
      else if (word === 'pi') tokens.push({ t: 'num', v: Math.PI });
      else if (word === 'e') tokens.push({ t: 'num', v: Math.E });
      else if (GRAPH_FUNCS[word]) tokens.push({ t: 'fn', v: word });
      else throw new Error(`Unknown name "${word}". Use x, a, b, pi, e, sin, cos, tan, sqrt, abs, log, ln, exp.`);
      i = j; continue;
    }
    if ('+-*/^()'.includes(c)) { tokens.push({ t: c }); i++; continue; }
    throw new Error(`Unexpected character "${c}".`);
  }
  // insert implicit multiplication: num/var/')' followed by var/fn/'('
  const toks = [];
  for (const tk of tokens) {
    const prev = toks[toks.length - 1];
    if (prev && (prev.t === 'num' || prev.t === 'var' || prev.t === ')') && (tk.t === 'var' || tk.t === 'fn' || tk.t === '('))
      toks.push({ t: '*' });
    toks.push(tk);
  }
  let pos = 0;
  const peek = () => toks[pos];
  function parseExpr() {
    let node = parseTerm();
    while (peek()?.t === '+' || peek()?.t === '-') { const op = toks[pos++].t; node = { op, l: node, r: parseTerm() }; }
    return node;
  }
  function parseTerm() {
    let node = parsePower();
    while (peek()?.t === '*' || peek()?.t === '/') { const op = toks[pos++].t; node = { op, l: node, r: parsePower() }; }
    return node;
  }
  function parsePower() {
    const base = parseUnary();
    if (peek()?.t === '^') { pos++; return { op: '^', l: base, r: parsePower() }; }
    return base;
  }
  function parseUnary() {
    if (peek()?.t === '-') { pos++; return { op: 'neg', l: parseUnary() }; }
    if (peek()?.t === '+') { pos++; return parseUnary(); }
    return parseAtom();
  }
  function parseAtom() {
    const tk = toks[pos++];
    if (!tk) throw new Error('Function ends unexpectedly.');
    if (tk.t === 'num') return { op: 'num', v: tk.v };
    if (tk.t === 'var') return { op: 'var', v: tk.v };
    if (tk.t === 'fn') {
      if (toks[pos++]?.t !== '(') throw new Error(`${tk.v} needs brackets, for example ${tk.v}(x).`);
      const arg = parseExpr();
      if (toks[pos++]?.t !== ')') throw new Error('Missing closing bracket ).');
      return { op: 'fn', v: tk.v, l: arg };
    }
    if (tk.t === '(') {
      const inner = parseExpr();
      if (toks[pos++]?.t !== ')') throw new Error('Missing closing bracket ).');
      return inner;
    }
    throw new Error('Check the function syntax.');
  }
  const ast = parseExpr();
  if (pos !== toks.length) throw new Error('Check the function syntax.');
  const evalNode = (n, vars) => {
    switch (n.op) {
      case 'num': return n.v;
      case 'var': return vars[n.v];
      case 'neg': return -evalNode(n.l, vars);
      case 'fn': return GRAPH_FUNCS[n.v](evalNode(n.l, vars));
      case '+': return evalNode(n.l, vars) + evalNode(n.r, vars);
      case '-': return evalNode(n.l, vars) - evalNode(n.r, vars);
      case '*': return evalNode(n.l, vars) * evalNode(n.r, vars);
      case '/': return evalNode(n.l, vars) / evalNode(n.r, vars);
      case '^': return Math.pow(evalNode(n.l, vars), evalNode(n.r, vars));
      default: return NaN;
    }
  };
  return (x, a = 1, b = 1) => evalNode(ast, { x, a, b });
}
export function evaluateExpression(expr, x, a = 1, b = 1) {
  return compileExpression(expr)(x, a, b);
}
// Sample a function over the view; breaks segments at non-finite / huge jumps (tan asymptotes).
export function sampleFunction(expr, { a = 1, b = 1, xMin = -2 * Math.PI, xMax = 2 * Math.PI, yMax = 4, steps = 240 } = {}) {
  const f = compileExpression(expr);
  const segments = []; let current = []; let prevY = null;
  for (let k = 0; k <= steps; k++) {
    const x = xMin + ((xMax - xMin) * k) / steps;
    const y = f(x, a, b);
    if (!Number.isFinite(y) || Math.abs(y) > yMax * 1.6 || (prevY !== null && Math.abs(y - prevY) > yMax * 1.2)) {
      if (current.length > 1) segments.push(current);
      current = []; prevY = null;
      if (Number.isFinite(y) && Math.abs(y) <= yMax * 1.6) { current.push({ x, y }); prevY = y; }
      continue;
    }
    current.push({ x, y }); prevY = y;
  }
  if (current.length > 1) segments.push(current);
  return segments;
}
export function angleInfo(degrees) {
  const deg = Math.min(360, Math.max(0, Number(degrees) || 0));
  const rad = (deg * Math.PI) / 180;
  const sin = Math.sin(rad), cos = Math.cos(rad);
  const tan = Math.abs(cos) < 1e-10 ? null : Math.tan(rad);
  const quadrant = deg === 0 || deg === 360 ? 'on +x axis' : deg === 90 ? 'on +y axis' : deg === 180 ? 'on -x axis' : deg === 270 ? 'on -y axis'
    : deg < 90 ? 'Quadrant I' : deg < 180 ? 'Quadrant II' : deg < 270 ? 'Quadrant III' : 'Quadrant IV';
  return { deg, rad, sin, cos, tan, quadrant };
}
// Graph page as standalone SVG (used by export; the app renders the same maths live).
export function slideGraphSvg(slide) {
  const g = normaliseGraph(slide?.graph);
  const W = 960, H = 540, cx = W / 2, cy = H / 2, sx = W / (4 * Math.PI), sy = H / 8;
  let grid = '';
  for (let gx = -6; gx <= 6; gx++) { const px = cx + gx * (Math.PI / 2) * sx; grid += `<line x1="${px.toFixed(1)}" y1="0" x2="${px.toFixed(1)}" y2="${H}" stroke="#22304d" stroke-width="1"/>`; }
  for (let gy = -4; gy <= 4; gy++) { const py = cy - gy * sy; grid += `<line x1="0" y1="${py.toFixed(1)}" x2="${W}" y2="${py.toFixed(1)}" stroke="#22304d" stroke-width="1"/>`; }
  let curves = '', legend = '';
  g.functions.filter((f) => f.visible && f.expr.trim()).forEach((f, idx) => {
    try {
      for (const seg of sampleFunction(f.expr, { a: g.a, b: g.b })) {
        const pts = seg.map((p) => `${(cx + p.x * sx).toFixed(1)},${(cy - p.y * sy).toFixed(1)}`).join(' ');
        curves += `<polyline points="${pts}" fill="none" stroke="${f.color}" stroke-width="3" stroke-linejoin="round"/>`;
      }
      legend += `<text x="18" y="${30 + idx * 24}" fill="${f.color}" font-size="17" font-family="Georgia,serif">y = ${escapeHtml(f.expr)}</text>`;
    } catch { /* invalid function is skipped in export, shown as error in app */ }
  });
  let angleSvg = '';
  if (g.showAngle) {
    const info = angleInfo(g.angle), r = 150;
    const px = cx + r * info.cos, py = cy - r * info.sin;
    const large = g.angle > 180 ? 1 : 0;
    angleSvg = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#3d4f73" stroke-width="1.5" stroke-dasharray="5 5"/>`
      + `<path d="M ${cx + 56} ${cy} A 56 56 0 ${large} 0 ${cx + 56 * info.cos} ${cy - 56 * info.sin}" fill="none" stroke="#f4f1e8" stroke-width="2"/>`
      + `<line x1="${cx}" y1="${cy}" x2="${px.toFixed(1)}" y2="${py.toFixed(1)}" stroke="#f4f1e8" stroke-width="2.5"/>`
      + `<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="5" fill="#f4f1e8"/>`
      + `<text x="${cx + 66}" y="${cy - 10}" fill="#f4f1e8" font-size="16" font-family="Georgia,serif">${g.angle} deg</text>`;
  }
  return `<figure class="drawing"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Graph page" xmlns="http://www.w3.org/2000/svg"><rect width="${W}" height="${H}" fill="${BOARD_BG}"/>${grid}<line x1="0" y1="${cy}" x2="${W}" y2="${cy}" stroke="#5b6f96" stroke-width="1.5"/><line x1="${cx}" y1="0" x2="${cx}" y2="${H}" stroke="#5b6f96" stroke-width="1.5"/>${angleSvg}${curves}${legend}</svg></figure>`;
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
    if (pts.length >= 2 && s.shape === 'rect') {
      const [x1, y1] = pts[0].map(Number), [x2, y2] = pts[pts.length - 1].map(Number);
      return `<rect x="${Math.min(x1, x2)}" y="${Math.min(y1, y2)}" width="${Math.abs(x2 - x1)}" height="${Math.abs(y2 - y1)}" fill="none" stroke="${color}" stroke-width="${width}"/>`;
    }
    if (pts.length >= 2 && s.shape === 'circle') {
      const [x1, y1] = pts[0].map(Number), [x2, y2] = pts[pts.length - 1].map(Number);
      return `<ellipse cx="${((x1 + x2) / 2).toFixed(1)}" cy="${((y1 + y2) / 2).toFixed(1)}" rx="${(Math.abs(x2 - x1) / 2).toFixed(1)}" ry="${(Math.abs(y2 - y1) / 2).toFixed(1)}" fill="none" stroke="${color}" stroke-width="${width}"/>`;
    }
    if (pts.length >= 2 && s.shape === 'line')
      return `<line x1="${pts[0][0]}" y1="${pts[0][1]}" x2="${pts[pts.length - 1][0]}" y2="${pts[pts.length - 1][1]}" stroke="${color}" stroke-width="${width}" stroke-linecap="round"/>`;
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
      ${s.kind === 'graph' ? slideGraphSvg(s) : ''}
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
