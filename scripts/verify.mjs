// PocketBoard Day 1 verification: real logic tests, no mocks of our own code.
// Run: node scripts/verify.mjs   (exit 1 on any failure)
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  hashPassword, verifyPassword, isValidEmail, escapeHtml, createBoard, createSlide, demoBoard,
  validateBoardInput, addSlide, duplicateSlide, deleteSlide, moveSlide, updateSlide,
  duplicateBoard, searchBoards, createStroke, addPoint, addStroke, undoStroke, clearStrokes,
  totals, exportBoardHtml, exportBackupJson, parseBackupJson, assistantAnswer,
  evaluateExpression, compileExpression, sampleFunction, angleInfo, normaliseGraph, slideGraphSvg,
} from '../src/lib/core.js';
import { validateBoardPayload, hashPassword as workerHash, verifyPassword as workerVerify } from '../worker.js';
import { mergeBoards, diffBoards, boardFingerprint, syncStatusLabel } from '../src/lib/api.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; console.log('  ok  ' + name); } else { fail++; console.log('FAIL  ' + name); } };
const eq = (name, a, b) => ok(`${name} (${JSON.stringify(a)} === ${JSON.stringify(b)})`, a === b);

// --- Auth hashing ---
{
  const { hash, salt } = await hashPassword('correct horse battery');
  ok('hash is pbkdf2 format', hash.startsWith('pbkdf2$100000$'));
  ok('salt is 16 bytes hex', /^[0-9a-f]{32}$/.test(salt));
  ok('correct password verifies', await verifyPassword('correct horse battery', salt, hash));
  ok('wrong password rejected', !(await verifyPassword('wrong password', salt, hash)));
  const again = await hashPassword('correct horse battery');
  ok('random salt => different hash', again.hash !== hash && again.salt !== salt);
  ok('empty salt rejected', !(await verifyPassword('x', '', hash)));
  const w = await workerHash('worker-pass-123');
  ok('worker hash verifies with worker verify', await workerVerify('worker-pass-123', w.salt, w.hash));
  ok('worker rejects wrong password', !(await workerVerify('nope', w.salt, w.hash)));
  ok('core and worker hashing interop (same algorithm)', await verifyPassword('worker-pass-123', w.salt, w.hash));
}
ok('valid email accepted', isValidEmail('owner@example.com'));
ok('invalid email rejected', !isValidEmail('not-an-email') && !isValidEmail('a@b') && !isValidEmail(''));

// --- Board / slide CRUD model ---
{
  let board = createBoard({ title: '  Pitch  ' });
  eq('title trimmed', board.title, 'Pitch');
  eq('new board has 1 slide', board.slides.length, 1);
  eq('empty title rejected', validateBoardInput({ title: '  ' }), 'Give the board a title.');
  eq('good title accepted', validateBoardInput({ title: 'Ok' }), null);

  const r1 = addSlide(board, board.slides[0].id); board = r1.board;
  eq('add slide => 2', board.slides.length, 2);
  eq('added slide is second', board.slides[1].id, r1.slideId);
  board = updateSlide(board, r1.slideId, { title: 'Second', bullets: ['a', 'b'] });
  eq('update slide title', board.slides[1].title, 'Second');
  eq('update slide bullets', board.slides[1].bullets.join(','), 'a,b');
  const dup = duplicateSlide(board, r1.slideId); board = dup.board;
  eq('duplicate slide => 3', board.slides.length, 3);
  eq('duplicate title marked copy', board.slides[2].title, 'Second (copy)');
  ok('duplicate gets new id', dup.slideId !== r1.slideId);
  board = moveSlide(board, board.slides[2].id, -1);
  eq('move up reorders', board.slides[1].title, 'Second (copy)');
  board = moveSlide(board, board.slides[0].id, -1);
  eq('move past start is no-op', board.slides[0].title, 'Untitled page');
  board = deleteSlide(board, board.slides[0].id);
  eq('delete slide => 2', board.slides.length, 2);
  const single = createBoard({ title: 'One' });
  eq('last slide cannot be deleted', deleteSlide(single, single.slides[0].id).slides.length, 1);

  const copy = duplicateBoard(board);
  ok('duplicate board new id', copy.id !== board.id);
  ok('duplicate board slides new ids', copy.slides.every((s, i) => s.id !== board.slides[i].id));
  eq('duplicate board title', copy.title, 'Pitch (copy)');

  const demo = demoBoard();
  eq('demo board pages (incl graph page)', demo.slides.length, 4);
  eq('demo graph page kind', demo.slides[3].kind, 'graph');
  eq('search finds by slide title', searchBoards([board, demo], 'pocket').length, 1);
  eq('search empty query returns all', searchBoards([board, demo], '').length, 2);
  eq('search no match', searchBoards([board, demo], 'zzzz').length, 0);
}

// --- Canvas stroke model ---
{
  let slide = createSlide({ title: 'Draw' });
  let stroke = createStroke({ color: '#f5a623', width: 4 });
  stroke = addPoint(stroke, 0.1, 0.2); stroke = addPoint(stroke, 1.5, -0.5);
  eq('points clamp to 0..1', `${stroke.points[1].x},${stroke.points[1].y}`, '1,0');
  slide = addStroke(slide, stroke);
  eq('stroke added', slide.strokes.length, 1);
  slide = addStroke(slide, createStroke({ eraser: true }));
  eq('empty stroke ignored', slide.strokes.length, 1);
  slide = addStroke(slide, addPoint(createStroke({ eraser: true }), 0.5, 0.5));
  eq('eraser stroke added', slide.strokes.length, 2);
  ok('eraser flag kept', slide.strokes[1].eraser === true);
  slide = undoStroke(slide);
  eq('undo removes last stroke', slide.strokes.length, 1);
  slide = clearStrokes(slide);
  eq('clear removes all strokes', slide.strokes.length, 0);
}

// --- Totals reconcile ---
{
  const a = createBoard({ title: 'A', slides: [createSlide(), createSlide()] });
  const b = demoBoard();
  a.slides[0] = addStroke(a.slides[0], addPoint(createStroke(), 0.2, 0.2));
  const t = totals([a, b]);
  eq('totals boards', t.boards, 2);
  eq('totals slides = sum', t.slides, a.slides.length + b.slides.length);
  eq('totals drawings', t.drawings, 1);
  eq('totals empty', totals([]).slides, 0);
}

// --- Export escaping + backup round-trip ---
{
  const evil = createBoard({
    title: '<script>alert(1)</script>',
    description: '"><img src=x onerror=alert(2)>',
    slides: [createSlide({ title: '<b>Hi</b>', body: 'a & b', bullets: ['<li>fake</li>'] })],
  });
  const html = exportBoardHtml(evil);
  ok('export escapes script title', !html.includes('<script>alert(1)</script>') && html.includes('&lt;script&gt;'));
  ok('export escapes attribute injection', !html.includes('onerror=alert(2)>'));
  ok('export escapes bullets', html.includes('&lt;li&gt;fake&lt;/li&gt;'));
  eq('escapeHtml quotes', escapeHtml(`"'&<>`), '&quot;&#39;&amp;&lt;&gt;');

  // Drawings render as inline SVG in the export (Day 3), never a stroke-count note.
  let drawn = createSlide({ title: 'Sketch' });
  let pen = createStroke({ color: '#38bdf8', width: 6 });
  pen = addPoint(pen, 0.1, 0.2); pen = addPoint(pen, 0.5, 0.6); pen = addPoint(pen, 0.9, 0.3);
  drawn = addStroke(drawn, pen);
  drawn = addStroke(drawn, addPoint(createStroke({ color: '#f87171', width: 4 }), 0.25, 0.75)); // single dot
  drawn = addStroke(drawn, addPoint(addPoint(createStroke({ eraser: true, width: 4 }), 0.4, 0.4), 0.6, 0.4));
  const drawnHtml = exportBoardHtml(createBoard({ title: 'Drawn', slides: [drawn, createSlide({ title: 'Plain' })] }));
  ok('export renders drawing as inline svg', drawnHtml.includes('<svg viewBox="0 0 960 540"'));
  ok('export svg has polyline with normalised points scaled', drawnHtml.includes('<polyline points="96.0,108.0 480.0,324.0 864.0,162.0"'));
  ok('export svg keeps pen colour and width', drawnHtml.includes('stroke="#38bdf8" stroke-width="6"'));
  ok('export svg renders single-point stroke as dot', drawnHtml.includes('<circle cx="240.0" cy="405.0"'));
  ok('export svg eraser paints board background at 4x width', drawnHtml.includes('stroke="#101a30" stroke-width="16"'));
  ok('export has no stroke-count note', !drawnHtml.includes('stroke(s) — view in PocketBoard'));
  eq('export svg only on drawn slide', drawnHtml.split('<svg').length - 1, 1);
  // Malicious stroke data (e.g. from a tampered backup) cannot inject markup.
  const tampered = createBoard({ title: '"><svg onload=alert(3)>', slides: [createSlide({
    title: '<img src=x onerror=alert(4)>',
    strokes: [{ id: 'x', color: 'red"/><script>alert(5)</script>', width: '6" onload="alert(6)', eraser: false, points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] }],
  })] });
  const tamperedHtml = exportBoardHtml(tampered);
  ok('export escapes malicious board/slide titles beside drawing', !tamperedHtml.includes('<svg onload=') && !tamperedHtml.includes('<img src=x onerror='));
  ok('export rejects non-hex stroke colour (falls back to amber)', !tamperedHtml.includes('<script>alert(5)</script>') && tamperedHtml.includes('stroke="#f5a623"'));
  ok('export sanitises stroke width', !tamperedHtml.includes('onload="alert(6)') && tamperedHtml.includes('stroke-width="4"'));

  const backup = exportBackupJson([evil], 'owner@example.com');
  const restored = parseBackupJson(backup);
  eq('backup round-trip count', restored.length, 1);
  eq('backup round-trip title', restored[0].title, evil.title);
  ok('restore assigns fresh ids', restored[0].id !== evil.id);
  let threw = false; try { parseBackupJson('{"app":"Other","boards":[]}'); } catch { threw = true; }
  ok('foreign backup rejected', threw);
}

// --- Offline assistant from board data ---
{
  const boards = [demoBoard(), createBoard({ title: 'Sales Pitch' })];
  ok('assistant counts boards', assistantAnswer('how many boards do I have?', boards).includes('2 board'));
  ok('assistant counts slides', assistantAnswer('how many slides total?', boards).includes('5 slide'));
  ok('assistant lists titles', assistantAnswer('list my boards', boards).includes('Sales Pitch'));
  ok('assistant explains present', assistantAnswer('how do I present?', boards).toLowerCase().includes('arrow'));
  ok('assistant knows a named board', assistantAnswer('tell me about Sales Pitch', boards).includes('1 slide'));
}

// --- Worker payload validation ---
{
  eq('worker rejects empty title', validateBoardPayload({ title: '', slides: [{}] }).error, 'Give the board a title.');
  ok('worker rejects zero slides', Boolean(validateBoardPayload({ title: 'X', slides: [] }).error));
  ok('worker accepts valid board', Boolean(validateBoardPayload({ title: 'X', slides: [{ title: 'S', bullets: ['a'], strokes: [] }] }).value));
  ok('worker rejects oversized bullets', Boolean(validateBoardPayload({ title: 'X', slides: [{ title: 'S', bullets: Array(31).fill('a') }] }).error));
}

// --- Day 2 sync merge / diff (pure logic from lib/api.js) ---
{
  const localA = createBoard({ id: 'a', title: 'Local A' });
  const localB = createBoard({ id: 'b', title: 'Local B (stale)' });
  const serverB = createBoard({ id: 'b', title: 'Server B (fresh)' });
  const serverC = createBoard({ id: 'c', title: 'Server C' });
  const { boards, localOnly } = mergeBoards([localA, localB], [serverB, serverC]);
  eq('merge union count', boards.length, 3);
  eq('merge server wins on conflict', boards.find((b) => b.id === 'b').title, 'Server B (fresh)');
  eq('merge keeps local-only board', boards.find((b) => b.id === 'a').title, 'Local A');
  eq('merge keeps server-only board', boards.find((b) => b.id === 'c').title, 'Server C');
  eq('merge localOnly lists only unuploaded', localOnly.map((b) => b.id).join(','), 'a');
  eq('merge both empty', mergeBoards([], []).boards.length, 0);
  eq('merge identical sides has no localOnly', mergeBoards([serverB], [serverB]).localOnly.length, 0);

  const snapshot = new Map([['a', boardFingerprint(localA)], ['b', boardFingerprint(serverB)], ['gone', 'x']]);
  const editedA = { ...localA, title: 'Local A edited', updatedAt: Date.now() + 9999 };
  const touchedB = { ...serverB, updatedAt: Date.now() + 9999 };
  const fresh = createBoard({ id: 'new', title: 'Brand new' });
  const diff = diffBoards(snapshot, [editedA, touchedB, fresh]);
  eq('diff detects created', diff.created.map((b) => b.id).join(','), 'new');
  eq('diff detects changed content', diff.changed.map((b) => b.id).join(','), 'a');
  eq('diff ignores timestamp-only touch', diff.changed.some((b) => b.id === 'b'), false);
  eq('diff detects deleted', diff.deletedIds.join(','), 'gone');
  eq('sync label local', syncStatusLabel('local'), 'Local only');
  eq('sync label synced', syncStatusLabel('synced'), 'Synced to cloud');
  eq('sync label pending', syncStatusLabel('pending'), 'Sync pending');
}


// --- Day 4 graph pages, angle tool, shape tools ---
{
  const near = (name, a, b) => ok(`${name} (${a} ~= ${b})`, Math.abs(a - b) < 1e-9);
  near('sin(pi/2)=1', evaluateExpression('sin(x)', Math.PI / 2), 1);
  near('cos(0)=1', evaluateExpression('cos(x)', 0), 1);
  near('a*sin(b*x) sliders', evaluateExpression('a*sin(b*x)', Math.PI / 4, 2, 2), 2);
  near('implicit multiply 2x+1', evaluateExpression('2x+1', 3), 7);
  near('power x^2', evaluateExpression('x^2', 3), 9);
  near('y= prefix accepted', evaluateExpression('y = sin(x)', 0), 0);
  near('sqrt(abs(x))', evaluateExpression('sqrt(abs(x))', -9), 3);
  for (const bad of ['x; alert(1)', 'process.exit()', 'sin x', 'foo(x)', 'x +', '((x)', ''])
    ok(`rejects bad function ${JSON.stringify(bad)}`, (() => { try { compileExpression(bad); return false; } catch { return true; } })());
  ok('tan sampling breaks at asymptotes', sampleFunction('tan(x)').length >= 3);
  ok('sin sampling one segment', sampleFunction('sin(x)').length === 1);
  const a90 = angleInfo(90);
  near('angle 90 sin=1', a90.sin, 1); ok('angle 90 tan undefined', a90.tan === null);
  eq('angle 135 quadrant', angleInfo(135).quadrant, 'Quadrant II');
  near('angle 45 tan=1', angleInfo(45).tan, 1);
  eq('angle clamps to 360', angleInfo(999).deg, 360);
  const g = normaliseGraph({ functions: Array(20).fill({ expr: 'sin(x)' }), angle: 999, a: 99 });
  eq('graph functions capped at 8', g.functions.length, 8);
  eq('graph angle clamped', g.angle, 360); eq('slider a clamped', g.a, 5);
  let board = createBoard({ title: 'Pages' });
  const r = addSlide(board, board.slides[0].id, 'graph'); board = r.board;
  eq('add graph page kind', board.slides[1].kind, 'graph');
  eq('graph page default function', board.slides[1].graph.functions[0].expr, 'sin(x)');
  eq('old board page kept (never erase)', board.slides.length, 2);
  const svg = slideGraphSvg(board.slides[1]);
  ok('graph export svg has curve + angle', svg.includes('<polyline') && svg.includes('45 deg') && svg.includes('y = sin(x)'));
  const evilGraph = createSlide({ kind: 'graph', graph: { functions: [{ expr: '<script>alert(7)</script>' }] } });
  ok('graph export escapes function text', !slideGraphSvg(evilGraph).includes('<script>alert(7)</script>'));
  // shape strokes export as real shapes
  let slide = createSlide({ title: 'Shapes' });
  for (const shape of ['line', 'rect', 'circle']) {
    let st = createStroke({ shape, color: '#4ade80', width: 4 });
    st = addPoint(st, 0.1, 0.1); st = addPoint(st, 0.6, 0.5);
    slide = addStroke(slide, st);
  }
  const html = exportBoardHtml(createBoard({ title: 'Shapes', slides: [slide] }));
  ok('export line shape', html.includes('<line x1="96.0"'));
  ok('export rect shape', html.includes('<rect x="96"'));
  ok('export circle shape as ellipse', html.includes('<ellipse'));
  eq('unknown shape falls back to pen', createStroke({ shape: 'star' }).shape, 'pen');
  ok('worker rejects bad page kind', Boolean(validateBoardPayload({ title: 'X', slides: [{ title: 'S', kind: 'evil' }] }).error));
  ok('worker rejects 9 graph functions', Boolean(validateBoardPayload({ title: 'X', slides: [{ title: 'S', kind: 'graph', graph: { functions: Array(9).fill({ expr: 'sin(x)' }) } }] }).error));
  ok('worker accepts graph page', Boolean(validateBoardPayload({ title: 'X', slides: [{ title: 'S', kind: 'graph', graph: { functions: [{ expr: 'sin(x)' }], angle: 45 } }] }).value));
}

// --- Secrets + language scan over source ---
{
  const files = [];
  const walk = (dir) => { for (const n of readdirSync(dir)) { if (n === 'node_modules' || n === 'dist') continue; const p = join(dir, n); statSync(p).isDirectory() ? walk(p) : files.push(p); } };
  walk(root);
  const text = files.filter((f) => /\.(js|jsx|json|toml|sql|html|css|md)$/.test(f)).map((f) => readFileSync(f, 'utf8')).join('\n');
  ok('no Groq key pattern in source', !/gsk_[A-Za-z0-9]{10,}/.test(text));
  ok('no OpenAI key pattern in source', !/sk-[A-Za-z0-9]{20,}/.test(text));
  ok('no Firebase apiKey literal in source', !/apiKey:\s*['"][A-Za-z0-9_-]{10,}['"]/.test(text));
  ok('no Urdu/Arabic script in source (English-only UI)', !/[\u0600-\u06FF]/.test(text));
  ok('no hash routing', !text.includes('HashRouter') && !text.includes('#/'));
  ok('real routes declared', ['/login', '/signup', '/dashboard', '/boards', '/board/:id', '/board/:id/present', '/settings'].every((r) => text.includes(`path="${r}"`)));
  ok('SPA fallback configured', readFileSync(join(root, 'wrangler.toml'), 'utf8').includes('not_found_handling = "single-page-application"'));
  ok('no seeded demo login credentials', !/demo@|password123|admin123/i.test(text));
}

console.log(`\nPocketBoard verify: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
