import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
const requireEngine = createRequire(path.join(process.env.PLAYATRIVEO_DIR || path.join(os.homedir(), 'playatriveo'), 'package.json'));
const { chromium } = requireEngine('playwright');
const root = path.resolve('dist-apply');
const ny = (t) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(t));
const now = Date.now(), today = ny(now), yesterday = ny(now - 86400000);
// Invented companies and roles only.
const rows = [
  { key: 'a:app1', day: today, appliedAt: new Date(now - 3600000).toISOString(), company: 'Example Robotics', title: 'Forward Deployed Engineer', location: 'New York, NY', track: 'forward-deployed', postingUrl: 'https://jobs.example.test/1', via: 'Apply with Atriveo', reachedOut: false, email: { yes: true, auto: true, at: new Date(now - 1800000).toISOString() }, response: { yes: false, auto: false, at: null, kind: null }, followUp: ny(now + 7 * 86400000), resume: { path: '/x/Example Robotics.pdf', sha256: 'a'.repeat(64) }, comment: '' },
  { key: 'j:0123456789ab', day: today, appliedAt: new Date(now - 7200000).toISOString(), company: 'Sample Labs', title: 'Software Engineer, New Grad', location: 'Remote', track: 'software-engineer', postingUrl: null, via: 'You marked it applied', reachedOut: true, email: { yes: false, auto: false, at: null }, response: { yes: true, auto: true, at: new Date(now - 600000).toISOString(), kind: 'interview' }, followUp: null, resume: null, comment: 'Recruiter said next week' },
  { key: 'j:fedcba987654', day: yesterday, appliedAt: new Date(now - 90000000).toISOString(), company: '', title: 'Job on jobs.example.test', location: null, track: null, postingUrl: 'https://jobs.example.test/9', via: 'You marked it applied', reachedOut: false, email: { yes: false, auto: false, at: null }, response: { yes: true, auto: true, at: new Date(now - 60000).toISOString(), kind: 'rejected' }, followUp: null, resume: null, comment: '' },
  { key: 'a:app2', day: yesterday, appliedAt: new Date(now - 86400000).toISOString(), company: 'Demo Data Co', title: 'Data Scientist I', location: null, track: 'data-science', postingUrl: null, via: 'Atriveo engine', reachedOut: false, email: { yes: false, auto: false, at: null }, response: { yes: false, auto: false, at: null }, followUp: today, resume: { path: '/x/ds.pdf', sha256: null }, comment: '' },
];

async function open(t, { width = 2000, fail = false } = {}) {
  const errors = [], writes = [];
  const server = http.createServer((req, res) => {
    const requested = path.join(root, new URL(req.url, 'http://localhost').pathname);
    const file = fs.existsSync(requested) && fs.statSync(requested).isFile() ? requested : path.join(root, 'index.html');
    res.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : file.endsWith('.ttf') ? 'font/ttf' : 'text/html'); res.end(fs.readFileSync(file));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width, height: 1000 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(8000); page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', async route => {
    const u = new URL(route.request().url()), method = route.request().method();
    if (u.pathname === '/api/auth/me') return route.fulfill({ json: { user: { name: 'Test Applicant', email: 'test@example.org' } } });
    if (u.origin === base) return route.continue();
    if (u.pathname.endsWith('/applications/applied-recent')) return route.fulfill({ json: { ok: true, days: 7, total: rows.length, reachedOut: rows.filter(r => r.reachedOut).length, rows } });
    if (method !== 'GET') {
      writes.push({ path: u.pathname, body: route.request().postData() });
      if (u.pathname.endsWith('/applications/applied-reachout')) return fail ? route.fulfill({ status: 503, json: { ok: false, error: 'offline' } }) : route.fulfill({ json: { ok: true } });
      return route.fulfill({ status: 403, json: { ok: false } });
    }
    return route.fulfill({ json: { ok: true } });
  });
  t.after(async () => { await browser.close(); server.close(); });
  await page.goto(`${base}/today`);
  return { page, errors, writes };
}

test('Today shows the last 7 days of applications by day: one cell per job, one-click pills, follow-up in days, résumé and notes', async t => {
  const { page, errors, writes } = await open(t);
  await page.waitForSelector('.tda table');
  const pill = (company, name) => page.locator('tr', { hasText: company }).first().getByRole('button', { name: new RegExp(`^${name}`) });
  assert.deepEqual(await page.locator('.tda-stats li').allTextContents(), ['4 applied', '1 LinkedIn', '1 emailed', '2 responses', '1 to follow up']);
  assert.equal(await page.locator('.tda-footer .tda-today-count').textContent(), '2 applied today');
  const days = await page.locator('.tda-day th').allTextContents();
  assert.equal(days.length, 2); assert.match(days[0], /^Today · .*2 applied$/); assert.match(days[1], /^Yesterday · .*2 applied$/);
  assert.deepEqual(await page.locator('.tda thead th').allTextContents(), ['Application', 'LinkedIn', 'Email', 'Response', 'Follow up', 'Résumé', 'Note']);
  // Company, time, role and place share one cell; a job with no company shows its site.
  const robot = page.locator('tr', { hasText: 'Example Robotics' }).first();
  assert.match(await robot.locator('.tda-line2').textContent(), /^Forward Deployed Engineer · New York, NY$/);
  assert.equal(await page.locator('tr', { hasText: 'jobs.example.test' }).first().locator('.tda-line1 strong').textContent(), 'jobs.example.test');
  // Pills: No until Yes; Gmail answers say so; a response says what came back.
  assert.equal(await pill('Example Robotics', 'LinkedIn outreach').getAttribute('aria-pressed'), 'false', 'starts at No');
  assert.equal(await pill('Example Robotics', 'Email outreach').textContent(), 'SentG');
  assert.match(await pill('Example Robotics', 'Email outreach').getAttribute('title'), /^Sent through Gmail/);
  assert.equal(await pill('Sample Labs', 'Response').textContent(), 'InterviewG');
  assert.match(await pill('jobs.example.test', 'Response').getAttribute('class'), /is-bad/);
  assert.equal(await pill('Demo Data Co', 'Response').textContent(), 'No');
  assert.match(await robot.locator('.tda-resume').getAttribute('href'), /resume-file\?sha=a{64}&kind=pdf$/);
  assert.equal(await robot.locator('.tda-follow').textContent(), 'in 7 days');
  assert.equal(await page.locator('tr', { hasText: 'Demo Data Co' }).locator('.tda-follow').textContent(), 'Today');
  assert.equal(await page.locator('tr', { hasText: 'Sample Labs' }).locator('.tda-follow').textContent(), '—', 'no follow-up after a response');
  assert.equal(await page.locator('tr', { hasText: 'Sample Labs' }).locator('.tda-note').textContent(), 'Recruiter said next week');
  // Nothing short is cut off: pills, follow-up, résumé and time fit their space.
  const clipped = await page.locator('.tda .tda-pill, .tda .tda-follow, .tda .tda-resume, .tda time').evaluateAll(els => { const badges = [...document.querySelectorAll('.tda-gmail')]; badges.forEach(b => { b.style.display = 'none'; }); const out = els.filter(e => e.scrollWidth > e.clientWidth + 1).map(e => e.textContent); badges.forEach(b => { b.style.display = ''; }); return out; });
  assert.deepEqual(clipped, [], 'never truncated');
  assert.equal((await page.locator('.td-grid').evaluate(e => getComputedStyle(e).gridTemplateColumns)).split(' ').length, 2, 'two cards across');
  assert.ok((await page.locator('.tda').boundingBox()).width > 1000, 'the table takes the rest of the width');
  // One click flips LinkedIn to Yes and saves only that.
  await pill('Example Robotics', 'LinkedIn outreach').click();
  assert.equal(await pill('Example Robotics', 'LinkedIn outreach').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('.tda-stats li').nth(1).textContent(), '2 LinkedIn');
  assert.deepEqual(writes.filter(w => w.path.endsWith('applied-reachout')).map(w => JSON.parse(w.body)), [{ key: 'a:app1', reachedOut: true }]);
  assert.deepEqual(writes.filter(w => w.path.includes('/applications/') && !w.path.endsWith('applied-reachout')).map(w => w.path), [], 'no other application is written');
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  // A note opens under the row and saves with Save.
  await page.locator('tr', { hasText: 'Demo Data Co' }).locator('.tda-note').click();
  await page.locator('.tda-comment textarea').fill('Ask Sam for a referral');
  await page.locator('.tda-comment').getByRole('button', { name: 'Save' }).click();
  await page.waitForSelector('.tda-comment', { state: 'detached' });
  assert.equal(await page.locator('tr', { hasText: 'Demo Data Co' }).locator('.tda-note').textContent(), 'Ask Sam for a referral');
  assert.deepEqual(JSON.parse(writes.filter(w => w.path.endsWith('applied-reachout')).at(-1).body), { key: 'a:app2', comment: 'Ask Sam for a referral' });
  // Your click on a Gmail answer replaces it.
  await pill('Example Robotics', 'Email outreach').click();
  assert.deepEqual(JSON.parse(writes.filter(w => w.path.endsWith('applied-reachout')).at(-1).body), { key: 'a:app1', email: false });
  assert.equal(await pill('Example Robotics', 'Email outreach').textContent(), 'No');
  // The table sits right of the cards and inside the screen (no page scroll).
  const box = await page.locator('.tda').boundingBox(), grid = await page.locator('.td-grid').boundingBox();
  assert.ok(box.x >= grid.x + grid.width - 1 && box.x + box.width <= 2000 && box.y + box.height <= 1000, JSON.stringify({ box, grid }));
  assert.deepEqual(errors, []);
});

test('a Yes that could not be saved goes back to No and says so', async t => {
  const { page } = await open(t, { fail: true });
  const pill = page.locator('tr', { hasText: 'Example Robotics' }).first().getByRole('button', { name: /^LinkedIn outreach/ });
  await pill.click();
  await page.waitForSelector('.tda-error');
  assert.match(await page.locator('.tda-error').innerText(), /Not saved/);
  assert.equal(await pill.getAttribute('aria-pressed'), 'false');
});

test('a narrow window keeps all card columns and leaves the table out', async t => {
  const { page } = await open(t, { width: 1100 });
  await page.waitForSelector('.td-grid');
  assert.equal(await page.locator('.tda').count(), 0);
});

test('no cell is cut off: times, Yes / No, follow-up and résumé fit; company and role wrap; a narrower window scrolls inside', async t => {
  for (const width of [1440, 1728, 2560]) {
    const { page } = await open(t, { width });
    await page.waitForSelector('.tda table');
    const { clipped, sideways } = await page.evaluate(() => {
      const clipped = [];
      for (const td of document.querySelectorAll('.tda tbody tr:not(.tda-day):not(.tda-comment) td'))
        for (const el of [td, ...td.querySelectorAll('*')]) if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflow !== 'visible') clipped.push(`${el.className || el.tagName} ${el.scrollWidth}>${el.clientWidth}`);
      const s = document.querySelector('.tda-scroll');
      return { clipped, sideways: s.scrollWidth > s.clientWidth };
    });
    assert.deepEqual(clipped, [], `at ${width}px`);
    if (width >= 1728) assert.equal(sideways, false, `the table fits at ${width}px`);
  }
});
