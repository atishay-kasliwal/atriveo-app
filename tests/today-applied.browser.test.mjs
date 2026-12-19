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

test('Today shows the last 7 days of applications by day, with your own Yes / No for LinkedIn outreach', async t => {
  const { page, errors, writes } = await open(t);
  await page.waitForSelector('.tda table');
  assert.match(await page.locator('.tda-head').innerText(), /3\s*applied · 1\s*reached out on LinkedIn · 1\s*responses/);
  const days = await page.locator('.tda-day th').allInnerTexts();
  assert.equal(days.length, 2); assert.match(days[0], /^Today · .*2 applied$/); assert.match(days[1], /^Yesterday · .*1 applied$/);
  assert.deepEqual(await page.locator('.tda thead th').allInnerTexts(), ['Company', 'Role', 'Applied', 'LinkedIn outreach', 'Email outreach', 'Response', 'Follow up', 'Résumé', 'Comment']);
  // Gmail-filled answers carry the Gmail mark; the follow-up shows its day; the resume links to its PDF.
  const robot = page.locator('tr', { hasText: 'Example Robotics' }).first();
  assert.equal(await robot.getByRole('radiogroup', { name: /Email outreach/ }).getAttribute('class'), 'td-yn is-auto');
  assert.equal(await robot.getByRole('radiogroup', { name: /Email outreach/ }).getByRole('radio', { name: 'Yes' }).getAttribute('aria-checked'), 'true');
  assert.match(await robot.locator('.tda-resume').getAttribute('href'), /resume-file\?sha=a{64}&kind=pdf$/);
  assert.equal(await page.locator('tr', { hasText: 'Demo Data Co' }).locator('.tda-follow').innerText(), 'Today');
  assert.equal(await page.locator('tr', { hasText: 'Sample Labs' }).locator('.tda-follow').innerText(), '—', 'no follow-up after a response');
  assert.equal(await page.locator('tr', { hasText: 'Sample Labs' }).locator('.tda-note').innerText(), 'Recruiter said next week');
  assert.equal((await page.locator('.td-grid').evaluate(e => getComputedStyle(e).gridTemplateColumns)).split(' ').length, 2, 'two cards across');
  assert.ok((await page.locator('.tda').boundingBox()).width > 1000, 'the table takes the rest of the width');
  const row = page.locator('tr', { hasText: 'Example Robotics' }).first().getByRole('radiogroup', { name: /LinkedIn outreach/ });
  assert.equal(await row.getByRole('radio', { name: 'No' }).getAttribute('aria-checked'), 'true', 'starts at No');
  assert.equal(await page.locator('tr', { hasText: 'Sample Labs' }).getByRole('radiogroup', { name: /LinkedIn outreach/ }).getByRole('radio', { name: 'Yes' }).getAttribute('aria-checked'), 'true');
  await row.getByRole('radio', { name: 'Yes' }).click();
  assert.equal(await row.getByRole('radio', { name: 'Yes' }).getAttribute('aria-checked'), 'true');
  assert.match(await page.locator('.tda-head').innerText(), /2\s*reached out/);
  assert.deepEqual(writes.filter(w => w.path.endsWith('applied-reachout')).map(w => JSON.parse(w.body)), [{ key: 'a:app1', reachedOut: true }]);
  assert.deepEqual(writes.filter(w => w.path.includes('/applications/') && !w.path.endsWith('applied-reachout')).map(w => w.path), [], 'no other application is written');
  // A comment opens under the row and saves with Save.
  await page.locator('tr', { hasText: 'Demo Data Co' }).locator('.tda-note').click();
  await page.locator('.tda-comment textarea').fill('Ask Sam for a referral');
  await page.locator('.tda-comment').getByRole('button', { name: 'Save' }).click();
  await page.waitForSelector('.tda-comment', { state: 'detached' });
  assert.equal(await page.locator('tr', { hasText: 'Demo Data Co' }).locator('.tda-note').innerText(), 'Ask Sam for a referral');
  assert.deepEqual(JSON.parse(writes.filter(w => w.path.endsWith('applied-reachout')).at(-1).body), { key: 'a:app2', comment: 'Ask Sam for a referral' });
  // Your click on a Gmail answer replaces it.
  await page.locator('tr', { hasText: 'Example Robotics' }).first().getByRole('radiogroup', { name: /Email outreach/ }).getByRole('radio', { name: 'No' }).click();
  assert.deepEqual(JSON.parse(writes.filter(w => w.path.endsWith('applied-reachout')).at(-1).body), { key: 'a:app1', email: false });
  // The table sits right of the cards and inside the screen (no page scroll).
  const box = await page.locator('.tda').boundingBox(), grid = await page.locator('.td-grid').boundingBox();
  assert.ok(box.x >= grid.x + grid.width - 1 && box.x + box.width <= 2000 && box.y + box.height <= 1000, JSON.stringify({ box, grid }));
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  assert.deepEqual(errors, []);
});

test('a Yes that could not be saved goes back to No and says so', async t => {
  const { page } = await open(t, { fail: true });
  const row = page.locator('tr', { hasText: 'Example Robotics' }).first().getByRole('radiogroup', { name: /LinkedIn outreach/ });
  await row.getByRole('radio', { name: 'Yes' }).click();
  await page.waitForSelector('.tda-error');
  assert.match(await page.locator('.tda-error').innerText(), /Not saved/);
  assert.equal(await row.getByRole('radio', { name: 'No' }).getAttribute('aria-checked'), 'true');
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
