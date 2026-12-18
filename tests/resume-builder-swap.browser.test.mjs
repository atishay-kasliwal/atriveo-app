import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// Matching's "Open in builder with this swap" (?swap=): the builder puts the bank bullet in the draft and saves nothing.
const requireEngine = createRequire(path.join(process.env.PLAYATRIVEO_DIR || path.join(os.homedir(), 'playatriveo'), 'package.json'));
const { chromium } = requireEngine('playwright');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const JOB = 'https://example.com/jobs/1';
const OLD = 'Resolved recurring production incidents for 100K+ British Telecom users.';
const NEW = 'Enhanced British Telecom partner integrations with FastAPI and Redis microservices.';
const loaded = {
  ok: true, source: { kind: 'job', jobUrl: JOB, company: 'Acme', title: 'Software Engineer', location: null }, headerTitle: 'Software Engineer', email: 'test@example.org', city: 'New York, NY',
  skills: ['Backend: Python, SQL'],
  sections: [{ role: 'accolite', kind: 'experience', label: 'Accolite Digital', bullets: [{ ac_id: 'AC-189', facet: 'default', text: 'Optimized ERP API latency from 350ms to 80ms.' }, { ac_id: 'AC-190', facet: 'default', text: OLD }], stack: null, stackAuto: [] }],
  options: { accolite: [{ ac_id: 'AC-192', facet: 'default', text: NEW }] }, roles: [{ role: 'accolite', kind: 'experience', label: 'Accolite Digital' }], track: 'software-engineer', minProjects: 2,
  current: { pdfPath: '/tmp/none.pdf', edited: false, generatedPdfPath: null, pages: 1, room: 0 }, jd: null,
  layout: { name: 'Test Applicant', phone: null, linkedin: null, github: null, education: [], roles: { accolite: { name: 'Accolite Digital', dates: '2021 -- 2024', place: 'Hyderabad, TG', order: 1, title: 'Engineer' } }, projects: {}, sbTitleOverrides: {} },
  ats: { posting: false, match: null, ready: null, note: null }, applied: null,
};

async function open(t, swap) {
  const calls = [], errors = [];
  const server = http.createServer((q, r) => {
    const u = new URL(q.url, 'http://x'), f = path.join(root, 'dist-apply', u.pathname);
    const file = fs.existsSync(f) && fs.statSync(f).isFile() ? f : path.join(root, 'dist-apply/index.html');
    r.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : file.endsWith('.ttf') ? 'font/ttf' : 'text/html'); r.end(fs.readFileSync(file));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ headless: true });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  page.setDefaultTimeout(10000); page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/*', async (route) => {
    const rq = route.request(), u = new URL(rq.url());
    if (u.origin === base && !u.pathname.startsWith('/api/') && !u.pathname.startsWith('/applications/')) return route.continue();
    if (u.pathname === '/api/auth/me') return route.fulfill({ json: { user: { id: 1, name: 'T', email: 'a@example.org' } } });
    if (u.pathname.includes('/resume-builder/')) calls.push(u.pathname.split('/').pop());
    if (u.pathname.endsWith('/resume-builder/load')) return route.fulfill({ json: loaded });
    if (u.pathname.startsWith('/api/loops')) return route.fulfill({ status: 404, json: { ok: false } });
    if (u.origin === base || u.origin === 'http://localhost:8787') return route.fulfill({ json: { ok: true } });
    return route.abort();
  });
  t.after(async () => { await browser.close(); await new Promise((r) => server.close(r)); });
  await page.goto(`${base}/resume_builder?job=${encodeURIComponent(JOB)}&swap=${encodeURIComponent(swap)}`);
  return { page, calls, errors };
}

test('a swap from Matching is in the draft, from the bank wording, and nothing is saved', async (t) => {
  const { page, calls, errors } = await open(t, 'accolite~AC-190~AC-192~default');
  await page.getByText('The suggested swap is in the draft. Check the preview, then Save.').waitFor();
  await page.getByText(NEW).first().waitFor();
  assert.equal(await page.getByText(OLD).count(), 0, 'the replaced bullet is gone from the editor');
  assert.ok(!calls.includes('save'), 'no Save until you press it');
  assert.deepEqual(errors, []);
});

test('a swap that no longer fits the resume changes nothing and says so', async (t) => {
  const { page, errors } = await open(t, 'accolite~AC-999~AC-192~default');
  await page.getByText('This resume changed since the suggestion was made, so nothing was swapped.').waitFor();
  await page.getByText(OLD).first().waitFor();
  assert.equal(await page.getByText(NEW).count(), 0);
  assert.deepEqual(errors, []);
});
