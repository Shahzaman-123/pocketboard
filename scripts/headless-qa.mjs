import { chromium } from 'playwright-core';
const exe = process.env.HOME + '/.cache/ms-playwright/chromium_headless_shell-1259/chrome-headless-shell-linux64/chrome-headless-shell';
const base = 'http://127.0.0.1:4181';
let pass = 0, fail = 0;
const ok = (n, c) => { c ? pass++ : fail++; console.log((c ? '  ok  ' : 'FAIL  ') + n); };
const browser = await chromium.launch({ executablePath: exe });
const page = await browser.newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));
page.on('dialog', (d) => d.accept());

await page.goto(base + '/');
ok('landing loads', (await page.textContent('body')).includes('In your pocket'));
await page.goto(base + '/dashboard');
await page.waitForURL('**/login');
ok('protected /dashboard redirects to /login', page.url().endsWith('/login'));
await page.goto(base + '/signup');
ok('signup shows firebase not-connected notice', (await page.textContent('body')).includes('not connected yet'));
await page.fill('input[autocomplete=name]', 'QA Owner');
await page.fill('input[type=email]', 'qa-owner@example.com');
await page.fill('input[type=password]', 'qa-password-123');
await page.click('button:has-text("Create account")');
await page.waitForURL('**/dashboard');
const dash = await page.textContent('body');
ok('signup -> dashboard, owner role', dash.includes('qa-owner@example.com') && dash.includes('owner'));
ok('demo board seeded after signup (1 board, 4 pages incl graph)', /1\s*Boards/.test(dash) && /4\s*Slides/.test(dash));

// deep-route refresh + session persistence
await page.goto(base + '/boards');
ok('library lists demo board', (await page.textContent('body')).includes('Welcome to PocketBoard'));
await page.click('a:has-text("Open")');
await page.waitForURL(/\/board\/[^/]+$/);
const boardUrl = page.url();
await page.reload();
await page.waitForSelector('.whiteboard');
ok('deep-route refresh stays on board editor + session persists', page.url() === boardUrl && (await page.textContent('body')).includes('Whiteboard'));

// create board + slide ops + draw
await page.goto(base + '/boards');
await page.fill('input[aria-label="New board title"]', 'QA Pitch');
await page.click('button:has-text("Create board")');
await page.waitForURL(/\/board\/[^/]+$/);
await page.click('button:has-text("+ Add board page")');
ok('add board page => Pages (2)', (await page.textContent('body')).includes('Pages (2)'));
await page.locator('.whiteboard').scrollIntoViewIfNeeded(); const box = await page.locator('.whiteboard').boundingBox();
await page.mouse.move(box.x + 40, box.y + 40);
await page.mouse.down();
await page.mouse.move(box.x + 200, box.y + 120, { steps: 8 });
await page.mouse.up();
ok('drawing adds a stroke', (await page.textContent('body')).includes('1 stroke(s)'));


// Day 4: graph page + angle tool + shape tool (never erase, add pages)
await page.click('button:has-text("Rectangle")');
const box2 = await page.locator('.whiteboard').boundingBox();
await page.mouse.move(box2.x + 60, box2.y + 60); await page.mouse.down();
await page.mouse.move(box2.x + 260, box2.y + 180, { steps: 6 }); await page.mouse.up();
ok('rectangle shape adds a stroke', (await page.textContent('body')).includes('2 stroke(s)'));
await page.click('button:has-text("+ Add graph page")');
await page.waitForSelector('.graph-svg');
let gtext = await page.textContent('body');
ok('graph page renders svg + Pages (3)', gtext.includes('Pages (3)') && gtext.includes('Angle tool'));
ok('angle tool shows sin/cos/tan at 45', gtext.includes('sin θ = 0.707') && gtext.includes('tan θ = 1.000'));
await page.click('button:has-text("+ cos(x)")');
ok('preset adds cos function', (await page.textContent('body')).includes('y = cos(x)'));
const fnInput = page.locator('input[aria-label="Function of x"]').first();
await fnInput.fill('a*sin(b*x)');
ok('typed function accepted, no error', !(await page.textContent('body')).includes('Unknown name'));
await fnInput.fill('foo(x)');
ok('bad function shows honest error', (await page.textContent('body')).includes('Unknown name'));
await fnInput.fill('sin(x)');
await page.fill('input[aria-label="Angle in degrees"]', '90');
ok('angle 90 tan undefined shown', (await page.textContent('body')).includes('tan θ = undefined'));

// present mode + arrows + counter
await page.click('a:has-text("Present")');
await page.waitForURL(/\/present$/);
ok('present counter 1 / 3', (await page.textContent('body')).includes('Page 1 / 3'));
await page.keyboard.press('ArrowRight');
ok('arrow right -> page 2 / 3', (await page.textContent('body')).includes('Page 2 / 3'));
await page.reload();
ok('present deep-route refresh + session', (await page.textContent('body')).includes('Page 1 / 3'));

// settings owner backup + assistant
await page.goto(base + '/settings');
ok('settings owner JSON backup visible', (await page.textContent('body')).includes('Download JSON backup'));
await page.click('.assistant-fab');
await page.fill('input[aria-label="Ask the assistant"]', 'how many boards do I have?');
await page.click('button:has-text("Ask")');
await page.waitForFunction(() => document.body.textContent.includes('2 board(s)'));
ok('offline assistant answers from data (2 boards)', true);

// search-no-match empty state + clear search (Day 3)
await page.goto(base + '/boards');
await page.fill('input[aria-label="Search boards"]', 'zzzz-no-match');
ok('search no-match empty state', (await page.textContent('body')).includes('No boards match'));
await page.click('button:has-text("Clear search")');
ok('clear search restores library', (await page.textContent('body')).includes('Welcome to PocketBoard'));

// mobile ~390px: no horizontal overflow on boards / editor / present (Day 3)
await page.setViewportSize({ width: 390, height: 844 });
const noOverflow = async () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
await page.goto(base + '/boards');
ok('mobile 390px boards no horizontal overflow', await noOverflow());
await page.goto(boardUrl);
await page.waitForSelector('.whiteboard');
ok('mobile 390px editor no horizontal overflow', await noOverflow());
await page.goto(boardUrl + '/present');
ok('mobile 390px present no horizontal overflow', await noOverflow());
await page.setViewportSize({ width: 1280, height: 720 });

// sign out -> protected again
await page.click('button:has-text("Sign out")');
await page.goto(base + '/boards');
await page.waitForURL('**/login');
ok('after sign-out /boards redirects to /login', true);
// sign back in (session + account persisted)
await page.fill('input[type=email]', 'qa-owner@example.com');
await page.fill('input[type=password]', 'qa-password-123');
await page.click('button:has-text("Sign in")');
await page.waitForURL('**/dashboard');
ok('sign back in works, boards persisted', /2\s*Boards/.test(await page.textContent('body')));

// empty library + dashboard zero state (Day 3): delete both boards
await page.goto(base + '/boards');
await page.click('.card button:has-text("Delete")');
await page.click('.card button:has-text("Delete")');
const emptyLib = await page.textContent('body');
ok('empty library state with create action', emptyLib.includes('No boards yet') && emptyLib.includes('Create your first board'));
await page.goto(base + '/dashboard');
const zeroDash = await page.textContent('body');
ok('dashboard zero state', /0\s*Boards/.test(zeroDash) && zeroDash.includes('No boards yet'));

const realErrors = errors.filter((e) => !e.includes('favicon') && !e.includes('/api/auth/config'));
ok('console clean (excluding expected local /api probe): ' + JSON.stringify(realErrors), realErrors.length === 0);
console.log(`\nHeadless QA: ${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
