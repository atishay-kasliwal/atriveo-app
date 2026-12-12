import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { SignJWT } from 'jose';
import { MongoClient } from 'mongodb';
import { handleAgentWeb } from '../../scripts/agent-web.mjs';
import { revokeGrants } from '../../scripts/agent-oauth.mjs';
import { nyDay } from '../../scripts/agent-picks.mjs';

// The /agent page end to end: the real page (functions/agent/[[path]].ts, bundled) and the Google sign-in return
// (callback.ts) calling the dashboard server's agent-web routes on a test server, with a temp resume folder, an
// in-memory Mongo and a stand-in builder. Also: the agent's cookie never opens the console.
const requireEngine = createRequire(path.join(process.env.PLAYATRIVEO_DIR || path.join(os.homedir(), 'playatriveo'), 'package.json'));
const { MongoMemoryServer } = requireEngine('mongodb-memory-server');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-web-'));
const bundle = async (rel, name) => { const out = path.join(dir, `${name}.mjs`); await build({ entryPoints: [path.resolve(rel)], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' }); return import(out); };
const page = await bundle('functions/agent/[[path]].ts', 'agent-page');
const callback = await bundle('functions/api/auth/callback.ts', 'callback');
const middleware = await bundle('functions/_middleware.ts', 'middleware');

const TAILOR_TOKEN = 'tailor-test-token';
const JWT_SECRET = 'j'.repeat(40);
const ME = 'me@example.test';
const GENERAL = {
  'software-engineer': { title: 'Software Engineer', folder: 'Software Engineer' },
  'ai-engineer': { title: 'AI Engineer', folder: 'AI Engineer' },
  'data-analytics': { title: 'Data Analyst', folder: 'Data Analyst' },
  'data-science': { title: 'Data Scientist', folder: 'Data Scientist' },
  'forward-deployed': { title: 'Forward Deployed Engineer', folder: 'Forward Deployed Engineer' },
};
const JD = `Example Co is hiring a Backend Engineer to build payment APIs.\n${'You will design services in Python and Go, own on-call, and work with product. '.repeat(8)}`;
class BuilderError extends Error {}
const pdf = (label) => Buffer.from(`%PDF-1.4\n% ${label}\n%%EOF\n`);

async function setup(t) {
  const outRoot = fs.mkdtempSync(path.join(dir, 'out-'));
  for (const g of Object.values(GENERAL)) {
    fs.mkdirSync(path.join(outRoot, 'general', g.folder), { recursive: true });
    fs.writeFileSync(path.join(outRoot, 'general', g.folder, 'Atishay Kasliwal.pdf'), pdf(g.title));
  }
  const mongo = await MongoMemoryServer.create();
  const client = await MongoClient.connect(mongo.getUri());
  const db = client.db('t');
  const gate = { release: null };
  const startPasted = async (_db, input) => {
    if (gate.wait) await gate.wait;
    if (input.title === 'Refuse Me') throw new BuilderError('This posting needs US citizenship.');
    const id = createHash('sha256').update(input.jd + input.title).digest('hex').slice(0, 10);
    fs.mkdirSync(path.join(outRoot, 'pasted', id), { recursive: true });
    fs.writeFileSync(path.join(outRoot, 'pasted', id, 'Atishay Kasliwal.pdf'), pdf(`custom ${id}`));
    const at = new Date().toISOString();
    await _db.collection('builder_resumes').insertOne({ _id: id, company: input.company, title: input.title, location: input.location || null, jd: input.jd, edited: false, createdAt: at, updatedAt: at });
    return { ok: true, source: { kind: 'pasted', pasted: id, company: input.company, title: input.title, location: input.location || null } };
  };
  const listPasted = async (_db) => ({ ok: true, resumes: (await _db.collection('builder_resumes').find({}, { projection: { jd: 0 } }).sort({ createdAt: -1 }).toArray())
    .map((d) => ({ id: d._id, company: d.company, title: d.title, location: d.location, edited: d.edited, createdAt: d.createdAt, pdfPath: 'x' })) });
  const deps = { outRoot, generalResumes: GENERAL, pastedCollection: 'builder_resumes', startPasted, listPasted, BuilderError, withDb: (fn) => fn(db), linkSecret: null, publicUrl: null, buildCap: 25, tailorToken: TAILOR_TOKEN, loopsUser: ME };
  const server = http.createServer(async (req, res) => {
    if (await handleAgentWeb(req, res, new URL(req.url, 'http://localhost'), deps)) return;
    res.writeHead(401); res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const env = { JWT_SECRET, SITE: 'apply', ADMIN_EMAILS: ME, TAILOR_ORIGIN: origin, TAILOR_TOKEN, GOOGLE_CLIENT_ID: 'x', GOOGLE_CLIENT_SECRET: 'y' };
  t.after(async () => { await new Promise((r) => server.close(r)); await client.close(); await mongo.stop(); });

  const open = (p, { cookie = '', method = 'GET', form } = {}) => page.onRequest({ request: new Request(`https://apply.atriveo.com${p}`, { method, headers: { ...(cookie ? { cookie } : {}), ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) }, body: form ? new URLSearchParams(form) : undefined }), env });
  /** You sign an agent's browser in: /agent/signin → Google (faked) → callback → the agent's cookie. */
  const signIn = async (agent = 'dots') => {
    const start = await open(`/agent/signin?agent=${agent}`);
    assert.equal(start.status, 302);
    assert.equal(start.headers.get('location'), '/api/auth/google');
    const signinCookie = /agent_signin=[^;]+/.exec(start.headers.get('set-cookie'))[0];
    const d1 = { prepare: () => ({ bind: () => ({ first: async () => ({ state: 's', cnt: 1 }), run: async () => ({}) }), first: async () => ({ state: 's' }), run: async () => ({}) }) };
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (u, init) => (String(u).startsWith(origin) ? realFetch(u, init) : new Response(JSON.stringify(String(u).includes('token') ? { access_token: 'g', id_token: 'i' } : { sub: '1', email: ME, name: 'Me', picture: '', email_verified: true })));
    try {
      const res = await callback.onRequestGet({ request: new Request('https://apply.atriveo.com/api/auth/callback?code=c&state=s', { headers: { cookie: signinCookie } }), env: { ...env, atriveo_auth: d1 } });
      return res;
    } finally { globalThis.fetch = realFetch; }
  };
  const cookieFrom = (res) => /atriveo_agent=[^;]+/.exec(res.headers.getSetCookie().join('\n'))?.[0];
  return { db, env, open, signIn, cookieFrom, gate, outRoot };
}

test('signed out: the sign-in page; a bad agent name is refused', async (t) => {
  const { open } = await setup(t);
  const res = await open('/agent');
  assert.equal(res.status, 200);
  assert.match(await res.text(), /Sign in an agent/);
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.match(await (await open('/agent/signin?agent=Bad Name')).text(), /lowercase letters/);
  assert.equal((await open('/agent/pdf?track=software-engineer')).status, 200, 'shows the sign-in page, not a file');
  assert.match((await open('/agent/pdf?track=software-engineer')).headers.get('content-type'), /text\/html/);
});

test('signing in an agent gives that browser only the agent cookie, never the console\'s', async (t) => {
  const { db, signIn, cookieFrom } = await setup(t);
  const res = await signIn('dots');
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/agent');
  const cookies = res.headers.getSetCookie().join('\n');
  assert.ok(cookieFrom(res));
  assert.doesNotMatch(cookies, /atriveo_token=[^;]/, 'no console sign-in');
  assert.match(cookies, /agent_signin=;/, 'the sign-in marker is cleared');
  const s = await db.collection('agent_oauth_tokens').findOne({ kind: 'web' });
  assert.deepEqual([s.agent, s.email, s.revoked], ['dots', ME, false]);
  // It lasts 90 days: the session and the cookie.
  assert.ok(Math.abs(s.refreshExpiresAt - s.createdAt - 90 * 86400e3) < 1000);
  assert.match(cookies, /atriveo_agent=[^;]+;.*Max-Age=7776000/);
});

test('the agent cookie opens nothing in the console, even renamed to the console\'s cookie', async (t) => {
  const { env, signIn, cookieFrom } = await setup(t);
  const jwt = cookieFrom(await signIn()).split('=')[1];
  const run = (p, cookie) => middleware.onRequest({ request: new Request(`https://apply.atriveo.com${p}`, { headers: { cookie } }), env, next: async () => new Response('console'), params: {} });
  for (const cookie of [`atriveo_agent=${jwt}`, `atriveo_token=${jwt}`]) {
    const api = await run('/api/jobs', cookie);
    assert.equal(api.status, 401, cookie.split('=')[0]);
    const pageRes = await run('/job-matching', cookie);
    assert.equal(pageRes.status, 302, cookie.split('=')[0]);
  }
  // A console session the other way round doesn't open /agent tools either: the page wants its own cookie.
  const consoleJwt = await new SignJWT({ email: ME, name: 'Me' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('7d').sign(new TextEncoder().encode(JWT_SECRET));
  const { open } = { open: (p, c) => page.onRequest({ request: new Request(`https://apply.atriveo.com${p}`, { headers: { cookie: c } }), env }) };
  assert.match(await (await open('/agent', `atriveo_agent=${consoleJwt}`)).text(), /Sign in an agent/);
  // And the middleware lets /agent through to the page itself.
  assert.equal(await (await run('/agent', '')).text(), 'console');
});

test('Flow 1 on the page: the role picks the resume; Download gives the PDF; Software Engineer when unsure', async (t) => {
  const { open, signIn, cookieFrom, outRoot, db } = await setup(t);
  const cookie = cookieFrom(await signIn());
  const html = await (await open('/agent?role=ML+Engineer', { cookie })).text();
  assert.match(html, /Signed in as agent <strong>dots<\/strong>/);
  assert.match(html, /Use <strong>AI Engineer<\/strong>/);
  assert.match(html, /AI Engineer <strong>← Use this one<\/strong>/);
  assert.equal((html.match(/Download PDF/g) || []).length, 5);
  assert.match(await (await open('/agent?role=Associate', { cookie })).text(), /Use <strong>Software Engineer<\/strong>.*default/s);
  const file = await open('/agent/pdf?track=ai-engineer', { cookie });
  assert.equal(file.headers.get('content-type'), 'application/pdf');
  assert.match(file.headers.get('content-disposition'), /attachment; filename="Atishay Kasliwal.pdf"/);
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), fs.readFileSync(path.join(outRoot, 'general', 'AI Engineer', 'Atishay Kasliwal.pdf')));
  const log = await db.collection('agent_calls').find({ tool: 'get_resume_pdf' }).toArray();
  assert.deepEqual(log.map((e) => [e.agent, e.ok]), [['dots', true]]);
});

test('Flow 1: a missing resume shows a stop message and no file', async (t) => {
  const { open, signIn, cookieFrom, outRoot } = await setup(t);
  const cookie = cookieFrom(await signIn());
  fs.rmSync(path.join(outRoot, 'general', 'Data Scientist', 'Atishay Kasliwal.pdf'));
  assert.match(await (await open('/agent', { cookie })).text(), /Missing: do not send a resume/);
  const res = await open('/agent/pdf?track=data-science', { cookie });
  assert.equal(res.status, 404);
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.match(await res.text(), /Do not send a resume/);
});

test('Flow 2 on the page: Build → a page that waits by itself → Download; then listed under already built', async (t) => {
  const { open, signIn, cookieFrom, gate } = await setup(t);
  const cookie = cookieFrom(await signIn());
  const token = /name="token" value="([^"]+)"/.exec(await (await open('/agent', { cookie })).text())[1];
  let release; gate.wait = new Promise((r) => { release = r; });
  const started = await open('/agent/build', { cookie, method: 'POST', form: { token, jd: JD, company: 'Example Co', title: 'Backend Engineer', location: 'Austin, TX' } });
  assert.equal(started.status, 303);
  const jobPath = started.headers.get('location');
  assert.match(jobPath, /^\/agent\/job\/job_[A-Za-z0-9_-]{24}$/);
  const waiting = await open(jobPath, { cookie });
  const waitingHtml = await waiting.text();
  assert.match(waitingHtml, /Building the resume/);
  assert.match(waitingHtml, /http-equiv="refresh" content="5"/);
  release(); gate.wait = null;
  let done;
  for (let i = 0; i < 50 && !done; i++) { const h = await (await open(jobPath, { cookie })).text(); if (/Resume ready/.test(h)) done = h; else await new Promise((r) => setTimeout(r, 20)); }
  assert.ok(done, 'the build finished');
  const id = /custom=([a-f0-9]{10})/.exec(done)[1];
  const file = await open(`/agent/pdf?custom=${id}`, { cookie });
  assert.equal(file.headers.get('content-type'), 'application/pdf');
  const listed = await (await open('/agent?company=Example', { cookie })).text();
  assert.match(listed, new RegExp(`custom=${id}`));
});

test('Flow 2: a refused build says why and says stop; a forged form is refused', async (t) => {
  const { open, signIn, cookieFrom } = await setup(t);
  const cookie = cookieFrom(await signIn());
  const token = /name="token" value="([^"]+)"/.exec(await (await open('/agent', { cookie })).text())[1];
  assert.equal((await open('/agent/build', { cookie, method: 'POST', form: { token: 'forged', jd: JD, company: 'A', title: 'B' } })).status, 403);
  for (const [form, re, next] of [[{ jd: JD, company: 'Example Co', title: 'Refuse Me' }, /needs US citizenship/, /Do not send a resume/], [{ jd: 'too short', company: 'Example Co', title: 'Backend Engineer' }, /whole job description/, /fix it and press the button again/]]) {
    const jobPath = (await open('/agent/build', { cookie, method: 'POST', form: { token, ...form } })).headers.get('location');
    let html = '';
    for (let i = 0; i < 50 && !/Couldn't build/.test(html); i++) { html = await (await open(jobPath, { cookie })).text(); if (!/Couldn't build/.test(html)) await new Promise((r) => setTimeout(r, 20)); }
    assert.match(html, re);
    assert.match(html, next);
    assert.doesNotMatch(html, /Download PDF/);
  }
});

test('cancelling the agent\'s sign-in sends it back to the sign-in page at once', async (t) => {
  const { db, open, signIn, cookieFrom } = await setup(t);
  const cookie = cookieFrom(await signIn('dots'));
  assert.match(await (await open('/agent', { cookie })).text(), /Atriveo resumes/);
  assert.equal(await revokeGrants(db, 'dots'), 1);
  const res = await open('/agent', { cookie });
  assert.equal(res.status, 401);
  assert.match(await res.text(), /sign-in ended or was cancelled/);
  assert.match(res.headers.get('set-cookie'), /atriveo_agent=;/);
});

test('the server routes need the website\'s token and a live session', async (t) => {
  const { env } = await setup(t);
  const post = (p, body, token) => fetch(env.TAILOR_ORIGIN + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { 'X-Tailor-Token': token } : {}) }, body: JSON.stringify(body) });
  assert.equal((await post('/integrations/agent/web/session', { email: ME, agent: 'dots' })).status, 401);
  assert.equal((await post('/integrations/agent/web/session', { email: ME, agent: 'dots' }, 'wrong')).status, 401);
  assert.equal((await post('/integrations/agent/web/session', { email: ME, agent: 'Bad Name' }, TAILOR_TOKEN)).status, 400);
  assert.equal((await post('/integrations/agent/web/call', { sid: 'web_' + 'x'.repeat(32), tool: 'list_general_resumes' }, TAILOR_TOKEN)).status, 401);
});

test('People & messages on the page: add, log, draft for approval, send only after the tap, with dates shown', async (t) => {
  const { open, signIn, cookieFrom, db } = await setup(t);
  const { decideDraft } = await import('../../scripts/agent-workflow.mjs');
  const cookie = cookieFrom(await signIn());
  const people = await (await open('/agent/people', { cookie })).text();
  assert.match(people, /People &amp; messages/);
  assert.match(people, /Nothing approved to send right now/);
  const token = /name="token" value="([^"]+)"/.exec(people)[1];

  // A forged form is refused.
  assert.equal((await open('/agent/people/add', { cookie, method: 'POST', form: { token: 'nope', name: 'X' } })).status, 403);
  const added = await open('/agent/people/add', { cookie, method: 'POST', form: { token, name: 'Priya Raman', role: 'Senior Recruiter', company: 'Northwind Labs', linkedin: 'https://www.linkedin.com/in/priya-raman-test/' } });
  assert.equal(added.status, 303);
  const personPath = added.headers.get('location');
  const id = personPath.split('/').pop();
  assert.match(await (await open(`/agent/people?q=priya`, { cookie })).text(), new RegExp(`/agent/person/${id}`));

  const logged = await (await open('/agent/log', { cookie, method: 'POST', form: { token, person_id: id, kind: 'reply_received', channel: 'linkedin', text: 'Could you send me your resume?', at: '2026-12-08 6:12 PM' } })).text();
  assert.match(logged, /id="logged">Logged/);
  assert.match(logged, /Dec 8, 2026, 6:12 PM/, 'when it happened, with its date, in New York time');
  const person = await db.collection('network_people').findOne({ _id: id });
  assert.equal(person.history.find((h) => h.type === 'reply').at, '2026-12-08T23:12:00.000Z');

  const drafted = await open('/agent/draft', { cookie, method: 'POST', form: { token, person_id: id, what: 'message', why: 'Asked for your resume', text: 'Hi Priya, my resume is attached.', track: 'software-engineer' } });
  assert.equal(drafted.status, 303);
  const draftPath = drafted.headers.get('location');
  const waiting = await (await open(draftPath, { cookie })).text();
  assert.match(waiting, /Waiting for the user\. Do not send it/);
  assert.doesNotMatch(waiting, /I sent exactly this/);

  await decideDraft(db, { id: draftPath.split('/').pop(), action: 'approve', text: 'Hi Priya, my resume is attached. Talk soon!' });
  const ready = await (await open('/agent/people', { cookie })).text();
  assert.match(ready, /Talk soon!/, 'the user\'s edit is what the agent sends');
  assert.match(ready, /Approved \w{3}, \w{3} \d+, \d{4}/, 'approved with its date');
  assert.match(ready, /\/agent\/pdf\?track=software-engineer/);
  const sent = await open('/agent/sent', { cookie, method: 'POST', form: { token, draft_id: draftPath.split('/').pop(), sent_text: 'Hi Priya, my resume is attached. Talk soon!' } });
  assert.equal(sent.status, 303);
  assert.match(await (await open(draftPath, { cookie })).text(), /Sent\. Nothing to do/);
  assert.equal((await db.collection('agent_drafts').findOne({})).agent, 'dots');

  // Approving in Dots' own chat: the draft page records it with the user's words.
  const again = await open('/agent/draft', { cookie, method: 'POST', form: { token, person_id: id, what: 'message', why: 'Follow-up', text: 'Hi Priya, just following up.' } });
  const againPath = again.headers.get('location');
  const pendingPage = await (await open(againPath, { cookie })).text();
  assert.match(pendingPage, /The user approved it in my chat/);
  const chat = await open('/agent/chat-approve', { cookie, method: 'POST', form: { token, draft_id: againPath.split('/').pop(), user_words: 'yes send it', text: 'Hi Priya, just following up.' } });
  assert.equal(chat.status, 303);
  const approvedPage = await (await open(againPath, { cookie })).text();
  assert.match(approvedPage, /Approved in your chat/);
  assert.match(approvedPage, /I sent exactly this/);
  const doc = await db.collection('agent_drafts').findOne({ _id: againPath.split('/').pop() });
  assert.deepEqual([doc.status, doc.approvedVia, doc.userWords, doc.edited], ['approved', 'chat', 'yes send it', undefined]);
});

test('First messages on the page: the jobs applied to this week, a person opened with the job filled in, an invite note drafted', async (t) => {
  const { open, signIn, cookieFrom, db } = await setup(t);
  const cookie = cookieFrom(await signIn());
  const url = 'https://jobs.test/northwind/backend-engineer';
  const at = new Date(Date.now() - 86_400_000).toISOString();
  await db.collection('jobs').insertOne({ job_url: url, title: 'Backend Engineer', company: 'Northwind Labs', resume: { status: 'success' } });
  await db.collection('applications').insertOne({ status: 'APPLIED', title: 'Backend Engineer', company: 'Northwind Labs', jobUrls: [url], lifecycle: { appliedAt: at } });
  const people = await (await open('/agent/people', { cookie })).text();
  const token = /name="token" value="([^"]+)"/.exec(people)[1];
  const added = await open('/agent/people/add', { cookie, method: 'POST', form: { token, name: 'Lena Ortiz', role: 'Staff Engineer', company: 'Northwind Labs', linkedin: 'https://www.linkedin.com/in/lena-ortiz-test/' } });
  const id = added.headers.get('location').split('/').pop();

  const first = await (await open('/agent/first', { cookie })).text();
  assert.match(first, /aria-current="page">First messages/);
  assert.match(first, /Backend Engineer/); assert.match(first, /Northwind Labs · applied/);
  assert.match(first, /0 of 20 people written to this week · resume built/);
  assert.match(first, /Never mention Atriveo/);
  const link = `/agent/person/${id}?job=${encodeURIComponent(url)}#draft`;
  assert.ok(first.includes(link.replace(/&/g, '&amp;')), 'Lena opens with the job filled in');

  const person = await (await open(link.replace(/#.*/, ''), { cookie })).text();
  assert.match(person, new RegExp(`name="job_url" maxlength="1000" value="${url.replace(/[/.]/g, '\\$&')}"`));
  assert.match(person, /id="d-first" name="first_message" value="true" checked/);
  assert.match(person, /<option value="invite" selected>/, 'no email known: an invite note');

  const tooLong = await (await open('/agent/draft', { cookie, method: 'POST', form: { token, person_id: id, what: 'invite', why: 'On the team', text: 'x'.repeat(201), first_message: 'true', job_url: url } })).text();
  assert.match(tooLong, /Couldn&#39;t save the draft/); assert.match(tooLong, /at most 200 characters/);
  const drafted = await open('/agent/draft', { cookie, method: 'POST', form: { token, person_id: id, what: 'invite', why: 'On the team', text: 'Hi Lena, I applied for the Backend role on your team and would love to connect.', first_message: 'true', job_url: url } });
  assert.equal(drafted.status, 303);
  const page = await (await open(drafted.headers.get('location'), { cookie })).text();
  assert.match(page, /a LinkedIn invite note · first message · Backend Engineer at Northwind Labs/);
  const doc = await db.collection('agent_drafts').findOne({ personId: id });
  assert.deepEqual([doc.kind, doc.form, doc.channel, doc.company, doc.job.title], ['first', 'invite', 'linkedin', 'Northwind Labs', 'Backend Engineer']);
});

test('Conversations on the page: paste word for word, saved with dates and links, saving again adds only new ones, search, bad pastes refused', async (t) => {
  const { open, signIn, cookieFrom, db } = await setup(t);
  const cookie = cookieFrom(await signIn());
  const empty = await (await open('/agent/conversations', { cookie })).text();
  assert.match(empty, /aria-current="page">Conversations/);
  assert.match(empty, /Nothing saved yet/);
  assert.match(empty, /<strong>dots<\/strong> for you/, 'the guide names the agent');
  const token = /name="token" value="([^"]+)"/.exec(empty)[1];
  assert.match(await (await open('/agent/people', { cookie })).text(), /save each conversation<\/strong> word for word/);

  const added = await open('/agent/people/add', { cookie, method: 'POST', form: { token, name: 'Priya Raman', role: 'Senior Recruiter', company: 'Northwind Labs', linkedin: 'https://www.linkedin.com/in/priya-raman-test/' } });
  const id = added.headers.get('location').split('/').pop();
  assert.ok((await (await open(`/agent/person/${id}`, { cookie })).text()).includes(`/agent/conversations?person=${id}#save`), 'the person page links to the form');
  const form = await (await open(`/agent/conversations?person=${id}`, { cookie })).text();
  assert.match(form, /id="about">About <strong>Priya Raman<\/strong> \(Northwind Labs\)/);
  assert.match(form, new RegExp(`name="person_id" value="${id}"`));
  assert.match(form, /<option value="linkedin" selected>/, 'she is on LinkedIn');

  // A forged form, a paste that isn't messages, and an empty message are refused, and say how to fix it.
  assert.equal((await open('/agent/conversations/save', { cookie, method: 'POST', form: { token: 'nope', kind: 'chat', summary: 's', messages: '[] user: hi' } })).status, 403);
  const bad = await (await open('/agent/conversations/save', { cookie, method: 'POST', form: { token, kind: 'chat', title: 'x', summary: 's', messages: 'hello there\n[] user: hi' } })).text();
  assert.match(bad, /Couldn&#39;t read the messages/); assert.match(bad, /Line 1 doesn&#39;t start a message/); assert.match(bad, /fix it and press the button again/);
  assert.match(await (await open('/agent/conversations/save', { cookie, method: 'POST', form: { token, kind: 'chat', title: 'x', summary: 's', messages: '[] user: hi\n[] Priya Raman:   ' } })).text(), /The message from Priya Raman on line 2 is empty/);
  assert.equal(await db.collection('agent_conversations').countDocuments(), 0);

  const key = 'https://www.linkedin.com/messaging/thread/abc-test/';
  const messages = '[2026-12-09 5:12 PM] Priya Raman: Hi Atishay! Could you send me your resume?\nAlso, are you free this week?\n\n[2026-12-09 6:00 PM] user: Hi Priya, attached!\n[] dots: Logged it.';
  const first = { token, kind: 'linkedin', conversation_key: key, title: 'Priya Raman (Northwind Labs) asks for a resume', summary: 'Priya asked for a resume; the user sent the SWE one.', messages, person_id: id, companies: 'Northwind Labs, Globex', track: 'software-engineer', custom_id: 'abcdef0123' };
  const saved = await open('/agent/conversations/save', { cookie, method: 'POST', form: first });
  assert.equal(saved.status, 200);
  const page = await saved.text();
  assert.match(page, /id="saved-note"[^>]*>Saved: 3 messages\./);
  assert.match(page, /Saved, but:.*abcdef0123: no such resume/s, 'a link it could not make is shown');
  assert.match(page, /Wed, Dec 9, 2026, 5:12 PM/, 'each message with its date');
  assert.match(page, /Could you send me your resume\?\nAlso, are you free this week\?<\/pre>/, 'a message goes on over lines');
  assert.match(page, /<strong>The user<\/strong>/);
  assert.ok(page.includes(`href="/agent/person/${id}">Priya Raman</a>`));
  for (const chip of ['Northwind Labs', 'Globex', 'Software Engineer resume']) assert.ok(page.includes(`<span class="chip">${chip}</span>`), chip);

  const doc = await db.collection('agent_conversations').findOne({});
  assert.deepEqual([doc.scope, doc.key, doc.with, doc.channel, doc.agents], ['thread', key, 'others', 'linkedin', ['dots']]);
  assert.deepEqual(doc.messages.map((m) => [m.from, m.role, m.at ?? null]), [['Priya Raman', 'them', '2026-12-09T22:12:00.000Z'], ['user', 'user', '2026-12-09T23:00:00.000Z'], ['dots', 'agent', null]]);
  assert.equal(doc.messages[0].text, 'Hi Atishay! Could you send me your resume?\nAlso, are you free this week?');
  assert.ok(doc.links.people.some((p) => p.id === id));

  // The whole thread again with one more message, by its link: only the new one is added, to the same record.
  const again = await (await open('/agent/conversations/save', { cookie, method: 'POST', form: { ...first, custom_id: '', messages: `${messages}\n[2026-12-10 9:15 AM] Priya Raman: Tuesday 2 PM works.` } })).text();
  assert.match(again, /Added 1 new message, 3 already saved\./);
  // From its page (conversation_id): nothing new.
  const cv = doc._id;
  const fromPage = await (await open(`/agent/conversation/${cv}`, { cookie })).text();
  assert.ok(fromPage.includes(`name="conversation_id" value="${cv}"`)); assert.match(fromPage, /name="kind" value="linkedin"/);
  assert.match(await (await open('/agent/conversations/save', { cookie, method: 'POST', form: { token, conversation_id: cv, kind: 'linkedin', summary: 'Tuesday 2 PM is set.', messages: '[2026-12-10 9:15 AM] Priya Raman: Tuesday 2 PM works.' } })).text(), /Nothing new: every message was already saved/);
  const after = await db.collection('agent_conversations').find({}).toArray();
  assert.deepEqual([after.length, after[0].messageCount, after[0].summary], [1, 4, 'Tuesday 2 PM is set.']);

  // The user's chat with this agent is its own record.
  await open('/agent/conversations/save', { cookie, method: 'POST', form: { token, kind: 'chat', title: 'Reply to Priya', summary: 'The user approved the reply.', messages: '[2026-12-10 9:20 AM] user: yes send it' } });
  assert.equal((await db.collection('agent_conversations').findOne({ with: 'user' })).scope, 'chat:dots');

  // Search, and the list about one person.
  const found = await (await open('/agent/conversations?q=tuesday', { cookie })).text();
  assert.ok(found.includes(`/agent/conversation/${cv}`)); assert.match(found, /Matching “tuesday”/); assert.doesNotMatch(found, /Reply to Priya/);
  assert.ok((await (await open(`/agent/conversations?person=${id}`, { cookie })).text()).includes(`/agent/conversation/${cv}`));
  assert.match(await (await open('/agent/conversations?q=nothing-like-this', { cookie })).text(), /Nothing saved matches/);
  assert.equal((await open('/agent/conversation/cv_0000000000000000', { cookie })).status, 404);
});

test("Today's jobs on the page: Dots picks with reasons, the user approves in Dots's chat without one, never applies", async (t) => {
  const { open, signIn, cookieFrom, db, outRoot } = await setup(t);
  const cookie = cookieFrom(await signIn());
  const pdfAt = (name) => { const dirPath = path.join(outRoot, 'li', name); fs.mkdirSync(dirPath, { recursive: true }); const f = path.join(dirPath, 'Atishay Kasliwal.pdf'); fs.writeFileSync(f, pdf(name)); return f; };
  const at = new Date(Date.now() - 3_600_000);
  await db.collection('jobs').insertMany([
    { job_url: 'https://www.linkedin.com/jobs/view/101', company: 'Northwind Labs', title: 'Backend Engineer', location: 'New York, NY', score_pct: 88, run_at: at, resume: { status: 'success', pdf_path: pdfAt('a') } },
    { job_url: 'https://www.linkedin.com/jobs/view/102', company: 'Initech', title: 'Principal Engineer', location: 'Austin, TX', score_pct: 61, run_at: at, resume: { status: 'success', pdf_path: pdfAt('b') } },
  ]);
  const page = await (await open('/agent/jobs', { cookie })).text();
  assert.match(page, /aria-current="page">Today&#39;s jobs/);
  assert.match(page, /<strong>Pick about 15<\/strong>/); assert.match(page, /Never apply to a job yourself/);
  assert.match(page, /2 jobs on Today, best first · goal 15 · 0 picked today/);
  assert.match(page, /fit 88/);
  assert.match(page, /No list today yet/);
  const token = /name="token" value="([^"]+)"/.exec(page)[1];
  const idOf = (i) => new RegExp(`name="id_${i}" value="([^"]+)"`).exec(page)[1];
  assert.deepEqual([idOf(0), idOf(1)], ['https://www.linkedin.com/jobs/view/101', 'https://www.linkedin.com/jobs/view/102']);

  assert.match(await (await open('/agent/jobs/pick', { cookie, method: 'POST', form: { token, rows: '2', id_0: idOf(0), act_0: '', id_1: idOf(1), act_1: 'skip', why_1: 'Too senior' } })).text(), /Pick at least one job/);
  assert.equal((await open('/agent/jobs/pick', { cookie, method: 'POST', form: { token: 'nope', rows: '1', id_0: idOf(0), act_0: 'pick', why_0: 'Great fit' } })).status, 403);
  const picked = await open('/agent/jobs/pick', { cookie, method: 'POST', form: { token, rows: '2', id_0: idOf(0), act_0: 'pick', why_0: 'Backend, fit 88', id_1: idOf(1), act_1: 'skip', why_1: 'Principal: too senior', note: 'One strong one today.' } });
  assert.equal(picked.status, 303); assert.equal(picked.headers.get('location'), '/agent/jobs#mine');
  const waiting = await (await open('/agent/jobs', { cookie })).text();
  assert.match(waiting, /Waiting for the user\./); assert.match(waiting, /The user approved it in my chat/);
  assert.match(waiting, /in a batch waiting for the user \(Dots\)/, 'the rows say what is already in a batch');
  const id = /name="pick_list_id" value="(pk_[a-f0-9]{16})"/.exec(waiting)[1];

  // The user said yes in Dots's chat but wants the Initech job left on Today: Dots unticks it.
  const chat = await open('/agent/jobs/chat-approve', { cookie, method: 'POST', form: { token, pick_list_id: id, user_words: 'yes, but keep Initech', keep: idOf(0) } });
  assert.equal(chat.status, 303);
  const done = await (await open('/agent/jobs', { cookie })).text();
  assert.match(done, /Approved in your chat\./); assert.match(done, /\(the user left it out\)/);
  const doc = await db.collection('agent_picks').findOne({ _id: id });
  assert.deepEqual([doc.agent, doc.status, doc.approvedVia, doc.userWords, doc.dropped], ['dots', 'approved', 'chat', 'yes, but keep Initech', [idOf(1)]]);
  assert.equal(await db.collection('applications').countDocuments(), 0, 'nothing applied to');
});

test('People for jobs on the page: the jobs, who the user knows there, and linking a person (nothing sent)', async (t) => {
  const { open, signIn, cookieFrom, db } = await setup(t);
  const cookie = cookieFrom(await signIn());
  const job = 'https://www.linkedin.com/jobs/view/4242';
  await db.collection('agent_picks').insertOne({ _id: 'pk_dddddddddddddddd', day: nyDay(), agent: 'muse', status: 'approved', picks: [{ id: job, kind: 'approve', company: 'Northwind Labs', title: 'Backend Engineer', url: job, why: 'Resume ready' }], skips: [], createdAt: new Date().toISOString(), decidedAt: new Date().toISOString() });
  await db.collection('network_people').insertMany([
    { _id: 'p_dana', name: 'Dana Whit', role: 'Staff Engineer', company: 'Northwind Labs', linkedin: 'https://www.linkedin.com/in/dana-whit/', history: [] },
    { _id: 'p_sam', name: 'Sam Nolink', role: 'Recruiter', company: 'Globex', history: [] },
  ]);
  const page = await (await open('/agent/job-people', { cookie })).text();
  assert.match(page, /aria-current="page">People for jobs/);
  assert.match(page, /Linking sends nothing/);
  assert.match(page, /Backend Engineer<\/strong><span>Northwind Labs · picked by Muse <span class="when">[A-Z][a-z]{2}, [A-Z][a-z]{2} \d+, \d{4}, \d+:\d{2} [AP]M<\/span> · 0 of 5 linked/);
  assert.match(page, /The user knows them there[\s\S]*Dana Whit/);
  const token = /name="token" value="([^"]+)"/.exec(page)[1];
  assert.equal((await open('/agent/job-people/link', { cookie, method: 'POST', form: { token: 'nope', job_id: job, person_id: 'p_dana', why: 'x' } })).status, 403);
  const linked = await open('/agent/job-people/link', { cookie, method: 'POST', form: { token, job_id: job, person_id: 'p_dana', why: 'Staff engineer on the team; can refer' } });
  assert.equal(linked.status, 303); assert.equal(linked.headers.get('location'), '/agent/job-people#jobs');
  const after = await (await open('/agent/job-people', { cookie })).text();
  assert.match(after, /<h3 class="sub">Linked<\/h3>[\s\S]*Dana Whit[\s\S]*Staff engineer on the team; can refer · linked by Dots/);
  assert.match(after, /1 of 5 linked/);
  const refused = await (await open('/agent/job-people/link', { cookie, method: 'POST', form: { token, job_id: job, person_id: 'p_sam', why: 'Recruiter' } })).text();
  assert.match(refused, /Couldn&#39;t link them[\s\S]*no LinkedIn link or email/);
  assert.match(await (await open('/agent/job-people?show=missing', { cookie })).text(), /Every job has someone linked\./);
  assert.equal(await db.collection('agent_drafts').countDocuments(), 0, 'nothing drafted or sent');
});

test("Loops on the page: Dots adds what the user said, notes progress, says it looks done, and never finishes it", async (t) => {
  const { open, signIn, cookieFrom, db } = await setup(t);
  const cookie = cookieFrom(await signIn());
  const page = await (await open('/agent/loops', { cookie })).text();
  assert.match(page, /aria-current="page">Loops/);
  assert.match(page, /Never finish a loop yourself/);
  assert.match(page, /No open loops\./);
  const token = /name="token" value="([^"]+)"/.exec(page)[1];

  assert.equal((await open('/agent/loops/add', { cookie, method: 'POST', form: { token: 'nope', user_words: 'x', summary: 'y', tasks: 'z' } })).status, 403);
  const added = await open('/agent/loops/add', { cookie, method: 'POST', form: { token, user_words: 'remind me to message Sarah at NVIDIA tomorrow', summary: 'Message Sarah at NVIDIA', tasks: '- Message Sarah about the role\n2) Send her the AI resume\n\n', company: 'NVIDIA', person: 'Sarah' } });
  assert.equal(added.status, 303); assert.equal(added.headers.get('location'), '/agent/loops#open');
  const doc = await db.collection('captures').findOne({});
  assert.deepEqual([doc.userId, doc.status, doc.inputType, doc.addedBy, doc.text, doc.tasks.map((x) => x.title)],
    [ME, 'NEEDS_REVIEW', 'AGENT', 'dots', 'remind me to message Sarah at NVIDIA tomorrow', ['Message Sarah about the role', 'Send her the AI resume']]);
  assert.match(await (await open('/agent/loops', { cookie })).text(), /Waiting for the user to confirm[\s\S]*Message Sarah at NVIDIA[\s\S]*added by Dots/);

  // The user confirms it on Atriveo; then Dots notes progress and says one task looks done.
  await db.collection('captures').updateOne({ _id: doc._id }, { $set: { status: 'ACTIVE', confirmedAt: new Date(), 'reminder.nextAt': new Date(Date.now() + 6 * 3_600_000) } });
  const open1 = await (await open('/agent/loops', { cookie })).text();
  assert.match(open1, new RegExp(`id="loop-${doc._id}"`));
  assert.match(open1, /next reminder <span class="when">/);
  const noted = await open('/agent/loops/note', { cookie, method: 'POST', form: { token, loop_id: doc._id, note: 'Sent Sarah the message on LinkedIn, Thu Dec 10' } });
  assert.equal(noted.status, 303); assert.equal(noted.headers.get('location'), `/agent/loops#loop-${doc._id}`);
  const proposed = await open('/agent/loops/done', { cookie, method: 'POST', form: { token, loop_id: doc._id, task_id: 't1', why: 'The message went out on Dec 10' } });
  assert.equal(proposed.status, 303);
  const after = await (await open('/agent/loops', { cookie })).text();
  assert.match(after, /Last note \(Dots, <span class="when">[^<]+<\/span>\): Sent Sarah the message on LinkedIn, Thu Dec 10/);
  assert.match(after, /Dots said it looks done\.<\/strong> The message went out on Dec 10 Waiting for the user's Done or Not yet\./);
  const c = await db.collection('captures').findOne({ _id: doc._id });
  assert.equal(c.status, 'ACTIVE', 'never finished by the agent');
  assert.equal(c.tasks[0].done, false);
  assert.deepEqual([c.proposedDone.agent, c.proposedDone.taskId], ['dots', 't1']);

  const refused = await (await open('/agent/loops/done', { cookie, method: 'POST', form: { token, loop_id: doc._id, why: 'x' } })).text();
  assert.match(refused, /Couldn&#39;t tell the user/);
});

test("Resume bank on the page: Dots keeps the user's fact, and a wording with a number no fact gives is refused", async (t) => {
  const { open, signIn, cookieFrom, db } = await setup(t);
  const cookie = cookieFrom(await signIn());
  await db.collection('bank_overlay').insertOne({ _id: 'score:AC-002:default', type: 'score', ac_id: 'AC-002', facet: 'default', strength: 7, note: 'How many users did the strategy reach?', createdAt: new Date().toISOString() });
  const page = await (await open('/agent/bank', { cookie })).text();
  assert.match(page, /aria-current="page">Bank/);
  assert.match(page, /Never say it is on their resume/);
  assert.match(page, /AC-002 · score 7/);
  assert.match(page, /Missing: How many users did the strategy reach\?/);
  assert.match(page, /Nothing proposed yet/);
  const token = /name="token" value="([^"]+)"/.exec(page)[1];

  const kept = await open('/agent/bank/fact', { cookie, method: 'POST', form: { token, ac_id: 'AC-002', facet: 'default', user_words: 'About 40 people followed the strategy each week.' } });
  assert.equal(kept.status, 303); assert.equal(kept.headers.get('location'), '/agent/bank#w-AC-002-default');
  assert.match(await (await open('/agent/bank', { cookie })).text(), /The user said: About 40 people followed the strategy each week\./);
  const fact = await db.collection('bank_overlay').findOne({ type: 'fact', ac_id: 'AC-002' });
  assert.deepEqual([fact.source, fact.agent], ['chat', 'dots']);

  const refused = await (await open('/agent/bank/propose', { cookie, method: 'POST', form: { token, ac_id: 'AC-002', facet: 'default', text: 'Processed 200K+ financial records in real time through a Python and Kafka NLP pipeline on AWS, cutting analyst research time 60% across 18 months of S&P 500 trading.', why: 'Leads with time saved', impact: '3', specificity: '2', credibility: '2', clarity: '2', relevance: '1' } })).text();
  assert.match(refused, /Not proposed/);
  assert.match(refused, /60/);
  assert.equal(await db.collection('bank_proposals').countDocuments(), 0);
});
