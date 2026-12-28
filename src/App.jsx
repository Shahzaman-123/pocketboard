import { useEffect, useMemo, useRef, useState } from 'react';
import { Routes, Route, Link, Navigate, useNavigate, useParams, useLocation } from 'react-router-dom';
import {
  createBoard, validateBoardInput, addSlide, duplicateSlide, deleteSlide, moveSlide, updateSlide,
  duplicateBoard, searchBoards, createStroke, addPoint, addStroke, undoStroke, clearStrokes,
  totals, exportBoardHtml, exportBackupJson, parseBackupJson, assistantAnswer,
} from './lib/core.js';
import {
  currentUser, signUp, signIn, signInGoogle, signOutEverywhere, restoreServerSession,
  ensureBoardsSynced, subscribeBoardsChanged, getBoards, saveBoards, getGroqKey, setGroqKey,
} from './lib/store.js';
import { getSyncStatus, subscribeSyncStatus, syncStatusLabel } from './lib/api.js';
import { loadFirebaseClient, signInWithGoogleFirebase, resendFirebaseVerification, signOutFirebase } from './firebase.js';

const PEN_COLORS = ['#f5a623', '#f4f1e8', '#38bdf8', '#4ade80', '#f87171', '#0b1220'];
const download = (name, text, type = 'text/plain') => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name; a.click(); URL.revokeObjectURL(a.href);
};

function useBoards(user) {
  const [boards, setBoards] = useState(() => (user ? getBoards(user.id) : []));
  const update = (next) => { setBoards(next); if (user) saveBoards(user.id, next); };
  // Server merge on login/load lands in the local cache; re-read it here.
  useEffect(() => {
    if (!user) return;
    const reload = () => setBoards(getBoards(user.id));
    reload();
    const off = subscribeBoardsChanged(reload);
    ensureBoardsSynced(user);
    return off;
  }, [user?.id]);
  return [boards, update];
}

function useSyncStatus() {
  const [status, setStatus] = useState(getSyncStatus());
  useEffect(() => subscribeSyncStatus(setStatus), []);
  return status;
}

function Shell({ user, setUser, children }) {
  const navigate = useNavigate();
  const syncStatus = useSyncStatus();
  return (
    <div className="shell">
      <header className="topbar">
        <Link to="/" className="brand"><span className="brand-mark">▦</span> PocketBoard</Link>
        <nav>
          {user ? (<>
            <Link to="/dashboard">Dashboard</Link><Link to="/boards">Boards</Link><Link to="/settings">Settings</Link>
            <span className="who">{user.email} · {user.role} · {syncStatusLabel(syncStatus)}</span>
            <button className="btn ghost" onClick={async () => { await signOutEverywhere(); await signOutFirebase(); setUser(null); navigate('/'); }}>Sign out</button>
          </>) : (<>
            <Link to="/login">Sign in</Link><Link to="/signup" className="btn small">Create account</Link>
          </>)}
        </nav>
      </header>
      <main>{children}</main>
      {user && <Assistant user={user} />}
      <footer>PocketBoard — a big presentation board that fits in your pocket. Runs on any screen, projector or phone.</footer>
    </div>
  );
}

function Landing({ user }) {
  return (
    <section className="hero">
      <p className="eyebrow">The carryable smart board, as software</p>
      <h1>Your board.<br />In your pocket.<br /><span className="amber">On any screen.</span></h1>
      <p className="lede">Create boards and slides, draw freehand on every slide, then present fullscreen on a projector, TV or phone. No special hardware — the board travels with you.</p>
      <div className="row">
        {user ? <Link className="btn" to="/dashboard">Open my dashboard</Link>
          : (<><Link className="btn" to="/signup">Create your account</Link><Link className="btn ghost" to="/login">Sign in</Link></>)}
      </div>
      <div className="cards">
        <div className="card"><h3>Boards &amp; slides</h3><p>Title, body and bullets per slide. Reorder, duplicate, search your library.</p></div>
        <div className="card"><h3>Whiteboard canvas</h3><p>Pen colours, eraser, undo and clear on every slide — mouse or touch.</p></div>
        <div className="card"><h3>Present mode</h3><p>Fullscreen with arrow-key navigation and a slide counter, drawings included.</p></div>
        <div className="card"><h3>Export anywhere</h3><p>Printable HTML (print to PDF) and a JSON backup you own, in Settings.</p></div>
      </div>
    </section>
  );
}

function AuthForm({ mode, setUser }) {
  const navigate = useNavigate();
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [error, setError] = useState(''); const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false); const [firebaseOn, setFirebaseOn] = useState(null);
  useEffect(() => { loadFirebaseClient().then((c) => setFirebaseOn(c.enabled)); }, []);
  const submit = async (e) => {
    e.preventDefault(); if (busy) return; setBusy(true); setError('');
    try {
      const user = mode === 'signup' ? await signUp(form) : await signIn(form);
      setUser(user); navigate('/dashboard');
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  const google = async () => {
    if (busy) return; setBusy(true); setError('');
    try {
      const g = await signInWithGoogleFirebase();
      setUser(await signInGoogle(g)); navigate('/dashboard');
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  return (
    <section className="panel narrow">
      <h1>{mode === 'signup' ? 'Create your account' : 'Welcome back'}</h1>
      <p className="muted">{mode === 'signup'
        ? 'Sign up with your own email. The first account becomes the owner. A demo board is added after signup — never a seeded login.'
        : 'Sign in to your boards. Your session survives refresh and reopening the browser.'}</p>
      <button className="btn wide ghost" onClick={google} disabled={busy}>Continue with Google</button>
      {firebaseOn === false && <p className="notice">Google sign-in is not connected yet (no Firebase config). Email accounts below work now; see README to connect Firebase.</p>}
      <div className="divider">or with email</div>
      <form onSubmit={submit}>
        {mode === 'signup' && <label>Your name<input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} autoComplete="name" /></label>}
        <label>Email<input type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} autoComplete="email" /></label>
        <label>Password<input type="password" required minLength={8} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} /></label>
        {error && <p className="error" role="alert">{error}</p>}
        {notice && <p className="notice">{notice}</p>}
        <button className="btn wide" disabled={busy}>{busy ? 'Please wait…' : mode === 'signup' ? 'Create account' : 'Sign in'}</button>
      </form>
      <p className="muted">{mode === 'signup'
        ? <>Already have an account? <Link to="/login">Sign in</Link></>
        : <>New to PocketBoard? <Link to="/signup">Create an account</Link></>}</p>
    </section>
  );
}

function Dashboard({ user }) {
  const [boards] = useBoards(user);
  const t = totals(boards);
  const recent = [...boards].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 5);
  return (
    <section>
      <h1>Dashboard</h1>
      <p className="muted">Signed in as {user.email} ({user.role}{user.emailVerified ? ', email verified' : ''}).</p>
      <div className="stats">
        <div className="stat"><strong>{t.boards}</strong><span>Boards</span></div>
        <div className="stat"><strong>{t.slides}</strong><span>Slides</span></div>
        <div className="stat"><strong>{t.drawings}</strong><span>Whiteboard strokes</span></div>
      </div>
      <div className="row"><Link className="btn" to="/boards">Open board library</Link></div>
      <h2>Recently updated</h2>
      {recent.length ? <ul className="list">{recent.map((b) => (
        <li key={b.id}><Link to={`/board/${b.id}`}>{b.title}</Link><span className="muted">{b.slides.length} slide(s) · {new Date(b.updatedAt).toLocaleString()}</span></li>
      ))}</ul> : (
        <div className="panel">
          <h3>No boards yet</h3>
          <p className="muted">Your library is empty. Create your first board, add slides and drawings, then present it on any screen.</p>
          <Link className="btn" to="/boards">Create your first board</Link>
        </div>
      )}
    </section>
  );
}

function BoardsPage({ user }) {
  const [boards, setBoards] = useBoards(user);
  const [query, setQuery] = useState(''); const [title, setTitle] = useState('');
  const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  const titleRef = useRef(null);
  const navigate = useNavigate();
  const shown = useMemo(() => searchBoards(boards, query), [boards, query]);
  const create = (e) => {
    e.preventDefault(); if (busy) return;
    const err = validateBoardInput({ title }); if (err) { setError(err); return; }
    setBusy(true);
    const board = createBoard({ title });
    setBoards([board, ...boards]); setTitle(''); setError(''); setBusy(false);
    navigate(`/board/${board.id}`);
  };
  return (
    <section>
      <h1>Board library</h1>
      <form className="row" onSubmit={create}>
        <input ref={titleRef} placeholder="New board title…" value={title} onChange={(e) => setTitle(e.target.value)} aria-label="New board title" />
        <button className="btn" disabled={busy}>Create board</button>
        <input placeholder="Search boards…" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search boards" />
      </form>
      {error && <p className="error" role="alert">{error}</p>}
      <p className="muted">{shown.length} of {boards.length} board(s)</p>
      <div className="cards">
        {shown.map((b) => (
          <div className="card" key={b.id}>
            <h3>{b.title}</h3>
            <p className="muted">{b.description || 'No description.'}</p>
            <p className="muted">{b.slides.length} slide(s) · updated {new Date(b.updatedAt).toLocaleDateString()}</p>
            <div className="row wrap">
              <Link className="btn small" to={`/board/${b.id}`}>Open</Link>
              <Link className="btn small ghost" to={`/board/${b.id}/present`}>Present</Link>
              <button className="btn small ghost" onClick={() => setBoards([duplicateBoard(b), ...boards])}>Duplicate</button>
              <button className="btn small danger" onClick={() => { if (window.confirm(`Delete board "${b.title}"? This cannot be undone.`)) setBoards(boards.filter((x) => x.id !== b.id)); }}>Delete</button>
            </div>
          </div>
        ))}
      </div>
      {!boards.length && (
        <div className="panel">
          <h3>No boards yet</h3>
          <p className="muted">Your library is empty. Give your first board a title above, then add slides and drawings and present it on any screen.</p>
          <button className="btn" onClick={() => titleRef.current?.focus()}>Create your first board</button>
        </div>
      )}
      {!!boards.length && !shown.length && (
        <div className="panel">
          <h3>No boards match “{query.trim()}”</h3>
          <p className="muted">Try a different search, or clear it to see all {boards.length} board(s) in your library.</p>
          <button className="btn ghost" onClick={() => setQuery('')}>Clear search</button>
        </div>
      )}
    </section>
  );
}

function drawStrokes(canvas, strokes) {
  const ctx = canvas.getContext('2d');
  const { width: w, height: h } = canvas;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#101a30'; ctx.fillRect(0, 0, w, h);
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  for (const s of strokes) {
    ctx.strokeStyle = s.eraser ? '#101a30' : s.color;
    ctx.lineWidth = s.eraser ? s.width * 4 : s.width;
    ctx.beginPath();
    s.points.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x * w, p.y * h) : ctx.lineTo(p.x * w, p.y * h)));
    if (s.points.length === 1) ctx.lineTo(s.points[0].x * w + 0.1, s.points[0].y * h + 0.1);
    ctx.stroke();
  }
}

function Whiteboard({ slide, onChange, readOnly = false }) {
  const ref = useRef(null);
  const [color, setColor] = useState(PEN_COLORS[0]);
  const [eraser, setEraser] = useState(false);
  const [width, setWidth] = useState(4);
  const drawing = useRef(null);
  useEffect(() => { if (ref.current) drawStrokes(ref.current, slide.strokes); }, [slide.strokes]);
  const pos = (e) => {
    const r = ref.current.getBoundingClientRect();
    const t = e.touches?.[0] || e;
    return { x: (t.clientX - r.left) / r.width, y: (t.clientY - r.top) / r.height };
  };
  const start = (e) => { if (readOnly) return; e.preventDefault(); const p = pos(e); drawing.current = addPoint(createStroke({ color, width, eraser }), p.x, p.y); drawStrokes(ref.current, [...slide.strokes, drawing.current]); };
  const move = (e) => { if (!drawing.current) return; const p = pos(e); drawing.current = addPoint(drawing.current, p.x, p.y); drawStrokes(ref.current, [...slide.strokes, drawing.current]); };
  const end = () => { if (!drawing.current) return; onChange(addStroke(slide, drawing.current)); drawing.current = null; };
  return (
    <div>
      {!readOnly && (
        <div className="row wrap toolbar">
          {PEN_COLORS.map((c) => (
            <button key={c} aria-label={`Pen colour ${c}`} className={`swatch ${color === c && !eraser ? 'active' : ''}`}
              style={{ background: c }} onClick={() => { setColor(c); setEraser(false); }} />
          ))}
          <button className={`btn small ${eraser ? '' : 'ghost'}`} onClick={() => setEraser(!eraser)}>Eraser</button>
          <label className="inline">Width<input type="range" min="2" max="12" value={width} onChange={(e) => setWidth(Number(e.target.value))} /></label>
          <button className="btn small ghost" onClick={() => onChange(undoStroke(slide))} disabled={!slide.strokes.length}>Undo</button>
          <button className="btn small danger" onClick={() => { if (window.confirm('Clear all drawing on this slide?')) onChange(clearStrokes(slide)); }} disabled={!slide.strokes.length}>Clear</button>
          <span className="muted">{slide.strokes.length} stroke(s)</span>
        </div>
      )}
      <canvas ref={ref} width={960} height={540} className="whiteboard"
        onMouseDown={start} onMouseMove={move} onMouseUp={end} onMouseLeave={end}
        onTouchStart={start} onTouchMove={move} onTouchEnd={end} />
    </div>
  );
}

function BoardEditor({ user }) {
  const { id } = useParams(); const navigate = useNavigate();
  const [boards, setBoards] = useBoards(user);
  const board = boards.find((b) => b.id === id);
  const [slideId, setSlideId] = useState(null);
  const [busy, setBusy] = useState(false);
  if (!board) return <section className="panel"><h1>Board not found</h1><p className="muted">It may have been deleted, or it belongs to another account.</p><Link className="btn" to="/boards">Back to library</Link></section>;
  const save = (next) => setBoards(boards.map((b) => (b.id === board.id ? next : b)));
  // The model keeps at least one slide, but guard against damaged/imported data.
  if (!board.slides.length) return (
    <section className="panel">
      <h1>{board.title}</h1>
      <p className="muted">This board has no slides yet. Add the first slide to start building your presentation.</p>
      <button className="btn" onClick={() => { const r = addSlide(board); save(r.board); setSlideId(r.slideId); }}>+ Add first slide</button>{' '}
      <Link className="btn ghost" to="/boards">Back to library</Link>
    </section>
  );
  const slide = board.slides.find((s) => s.id === slideId) || board.slides[0];
  const patchSlide = (patch) => save(updateSlide(board, slide.id, patch));
  return (
    <section>
      <div className="row wrap">
        <input className="title-input" value={board.title} aria-label="Board title"
          onChange={(e) => save({ ...board, title: e.target.value.slice(0, 120), updatedAt: Date.now() })} />
        <Link className="btn" to={`/board/${board.id}/present`}>▶ Present</Link>
        <button className="btn ghost" disabled={busy} onClick={() => { setBusy(true); download(`${board.title.replace(/[^\w-]+/g, '-')}.html`, exportBoardHtml(board), 'text/html'); setBusy(false); }}>Export printable HTML</button>
        <button className="btn danger" onClick={() => { if (window.confirm(`Delete board "${board.title}"?`)) { setBoards(boards.filter((b) => b.id !== board.id)); navigate('/boards'); } }}>Delete board</button>
      </div>
      <label>Description<input value={board.description} onChange={(e) => save({ ...board, description: e.target.value.slice(0, 500), updatedAt: Date.now() })} /></label>
      <div className="editor">
        <aside className="slides">
          <h3>Slides ({board.slides.length})</h3>
          {board.slides.map((s, i) => (
            <div key={s.id} className={`slide-item ${s.id === slide.id ? 'active' : ''}`}>
              <button className="slide-name" onClick={() => setSlideId(s.id)}>{i + 1}. {s.title}</button>
              <div className="row wrap tiny">
                <button onClick={() => save(moveSlide(board, s.id, -1))} aria-label="Move up">↑</button>
                <button onClick={() => save(moveSlide(board, s.id, 1))} aria-label="Move down">↓</button>
                <button onClick={() => { const r = duplicateSlide(board, s.id); save(r.board); setSlideId(r.slideId); }}>Duplicate</button>
                <button disabled={board.slides.length <= 1}
                  onClick={() => { if (window.confirm(`Delete slide "${s.title}"?`)) { save(deleteSlide(board, s.id)); setSlideId(null); } }}>Delete</button>
              </div>
            </div>
          ))}
          <button className="btn wide" onClick={() => { const r = addSlide(board, slide.id); save(r.board); setSlideId(r.slideId); }}>+ Add slide</button>
        </aside>
        <div className="slide-edit">
          <label>Slide title<input value={slide.title} onChange={(e) => patchSlide({ title: e.target.value })} /></label>
          <label>Body<textarea rows={3} value={slide.body} onChange={(e) => patchSlide({ body: e.target.value })} /></label>
          <label>Bullets (one per line)<textarea rows={4} value={slide.bullets.join('\n')}
            onChange={(e) => patchSlide({ bullets: e.target.value.split('\n').filter((x) => x.trim() !== '' || e.target.value.endsWith('\n')).map((x) => x) })} /></label>
          <h3>Whiteboard</h3>
          <Whiteboard slide={slide} onChange={(next) => patchSlide({ strokes: next.strokes })} />
        </div>
      </div>
    </section>
  );
}

function Present({ user }) {
  const { id } = useParams(); const navigate = useNavigate();
  const [boards] = useBoards(user);
  const board = boards.find((b) => b.id === id);
  const [index, setIndex] = useState(0);
  const stageRef = useRef(null);
  const go = (d) => setIndex((i) => Math.min(Math.max(i + d, 0), (board?.slides.length || 1) - 1));
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'ArrowRight' || e.key === ' ') go(1);
      if (e.key === 'ArrowLeft') go(-1);
      if (e.key === 'Escape' && !document.fullscreenElement) navigate(`/board/${id}`);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  if (!board) return <section className="panel"><h1>Board not found</h1><Link className="btn" to="/boards">Back to library</Link></section>;
  if (!board.slides.length) return (
    <section className="panel">
      <h1>{board.title}</h1>
      <p className="muted">This board has no slides to present yet. Open it in the editor and add the first slide.</p>
      <Link className="btn" to={`/board/${board.id}`}>Open in editor</Link>{' '}
      <Link className="btn ghost" to="/boards">Back to library</Link>
    </section>
  );
  const slide = board.slides[Math.min(index, board.slides.length - 1)];
  return (
    <section className="present" ref={stageRef}>
      <div className="row wrap">
        <strong>{board.title}</strong>
        <span className="muted">Slide {index + 1} / {board.slides.length}</span>
        <button className="btn small ghost" onClick={() => go(-1)} disabled={index === 0}>← Prev</button>
        <button className="btn small ghost" onClick={() => go(1)} disabled={index >= board.slides.length - 1}>Next →</button>
        <button className="btn small" onClick={() => stageRef.current?.requestFullscreen?.().catch(() => {})}>Fullscreen</button>
        <Link className="btn small ghost" to={`/board/${board.id}`}>Exit present</Link>
      </div>
      <div className="stage">
        <h1>{slide.title}</h1>
        {slide.body && <p className="lede">{slide.body}</p>}
        {slide.bullets.length > 0 && <ul className="big-bullets">{slide.bullets.map((b, i) => <li key={i}>{b}</li>)}</ul>}
        {slide.strokes.length > 0 && <Whiteboard slide={slide} readOnly onChange={() => {}} />}
      </div>
      <p className="muted">Use ← → arrow keys. Esc exits fullscreen.</p>
    </section>
  );
}

function Settings({ user }) {
  const [boards, setBoards] = useBoards(user);
  const syncStatus = useSyncStatus();
  const [key, setKey] = useState(getGroqKey());
  const [notice, setNotice] = useState(''); const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const isOwner = user.role === 'owner';
  const restore = async (e) => {
    const file = e.target.files?.[0]; if (!file || busy) return;
    setBusy(true); setError('');
    try {
      const restored = parseBackupJson(await file.text());
      if (window.confirm(`Restore ${restored.length} board(s) from backup? They are added to your library.`)) {
        setBoards([...restored, ...boards]); setNotice(`Restored ${restored.length} board(s).`);
      }
    } catch (err) { setError(err.message); } finally { setBusy(false); e.target.value = ''; }
  };
  return (
    <section className="panel">
      <h1>Settings</h1>
      <p className="muted">Account: {user.email} · Role: {user.role} · Provider: {user.provider} · Email verified: {user.emailVerified ? 'yes' : 'no'}</p>
      <p className="muted">Board sync: {syncStatusLabel(syncStatus)}{syncStatus === 'local' ? ' — boards live in this browser until the cloud server is connected.' : ''}</p>
      {!user.emailVerified && (
        <p className="notice">Email verification runs through Firebase Auth when connected.
          <button className="btn small ghost" onClick={async () => { try { await resendFirebaseVerification(); setNotice('Verification email sent.'); } catch (err) { setError(err.message); } }}>Resend verification email</button></p>
      )}
      <h2>Backup &amp; restore {isOwner ? '' : '(owner only)'}</h2>
      {isOwner ? (<>
        <div className="row wrap">
          <button className="btn" disabled={busy} onClick={() => download('pocketboard-backup.json', exportBackupJson(boards, user.email), 'application/json')}>Download JSON backup ({boards.length} boards)</button>
          <label className="btn ghost">Restore from JSON<input type="file" accept="application/json" hidden onChange={restore} /></label>
        </div>
      </>) : <p className="muted">JSON backup/restore is limited to the owner account. Your own boards stay isolated to your account.</p>}
      <h2>AI assistant (Groq)</h2>
      <p className="muted">The assistant answers from your board data offline. Optionally add your own Groq API key for open questions — it is stored only in this browser, never in code or backups.</p>
      <div className="row wrap">
        <input type="password" placeholder="Groq API key (optional)" value={key} onChange={(e) => setKey(e.target.value)} aria-label="Groq API key" />
        <button className="btn" onClick={() => { setGroqKey(key); setNotice(key ? 'Groq key saved in this browser.' : 'Groq key removed.'); }}>Save key</button>
      </div>
      {notice && <p className="notice">{notice}</p>}
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
}

function Assistant({ user }) {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState('');
  const [msgs, setMsgs] = useState([{ from: 'bot', text: 'Hi! Ask me about your boards — try "list my boards".' }]);
  const [busy, setBusy] = useState(false);
  const ask = async (e) => {
    e.preventDefault(); const q = input.trim(); if (!q || busy) return;
    setInput(''); setMsgs((m) => [...m, { from: 'you', text: q }]); setBusy(true);
    const boards = getBoards(user.id);
    const key = getGroqKey();
    let answer = assistantAnswer(q, boards);
    if (key) {
      try {
        const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
          body: JSON.stringify({
            model: 'llama-3.1-8b-instant',
            messages: [
              { role: 'system', content: `You are the PocketBoard assistant. The user's boards: ${JSON.stringify(boards.map((b) => ({ title: b.title, slides: b.slides.map((s) => s.title) })))}. Answer briefly in English.` },
              { role: 'user', content: q },
            ],
          }),
        });
        if (!res.ok) throw new Error(`Groq returned ${res.status}`);
        const data = await res.json();
        answer = data.choices?.[0]?.message?.content || answer;
      } catch (err) { answer = `${answer}\n(Live Groq call failed: ${err.message} — answered offline instead.)`; }
    }
    setMsgs((m) => [...m, { from: 'bot', text: answer }]); setBusy(false);
  };
  return (
    <div className="assistant">
      {open && (
        <div className="assistant-box">
          <div className="assistant-head"><strong>PocketBoard assistant</strong><button onClick={() => setOpen(false)} aria-label="Close assistant">✕</button></div>
          <div className="assistant-msgs">{msgs.map((m, i) => <p key={i} className={m.from}><strong>{m.from === 'you' ? 'You' : 'Assistant'}:</strong> {m.text}</p>)}</div>
          <form className="row" onSubmit={ask}>
            <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="Ask about your boards…" aria-label="Ask the assistant" />
            <button className="btn small" disabled={busy}>{busy ? '…' : 'Ask'}</button>
          </form>
        </div>
      )}
      <button className="assistant-fab" onClick={() => setOpen(!open)} aria-label="Toggle assistant">?</button>
    </div>
  );
}

function Protected({ user, children }) {
  const location = useLocation();
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  return children;
}

export default function App() {
  const [user, setUser] = useState(() => currentUser());
  // No local session but a live server cookie: restore the user from /api/auth/me.
  useEffect(() => {
    if (user) return;
    let live = true;
    restoreServerSession().then((restored) => { if (live && restored) setUser(restored); });
    return () => { live = false; };
  }, []);
  return (
    <Shell user={user} setUser={setUser}>
      <Routes>
        <Route path="/" element={<Landing user={user} />} />
        <Route path="/login" element={user ? <Navigate to="/dashboard" replace /> : <AuthForm mode="login" setUser={setUser} />} />
        <Route path="/signup" element={user ? <Navigate to="/dashboard" replace /> : <AuthForm mode="signup" setUser={setUser} />} />
        <Route path="/dashboard" element={<Protected user={user}><Dashboard user={user} /></Protected>} />
        <Route path="/boards" element={<Protected user={user}><BoardsPage user={user} /></Protected>} />
        <Route path="/board/:id" element={<Protected user={user}><BoardEditor user={user} /></Protected>} />
        <Route path="/board/:id/present" element={<Protected user={user}><Present user={user} /></Protected>} />
        <Route path="/settings" element={<Protected user={user}><Settings user={user} /></Protected>} />
        <Route path="*" element={<section className="panel"><h1>Page not found</h1><Link className="btn" to="/">Go home</Link></section>} />
      </Routes>
    </Shell>
  );
}
