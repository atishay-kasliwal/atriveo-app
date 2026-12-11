import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { MongoClient } from 'mongodb';
import { MCP_PATH, handleAgentMcp, parseAgentKeys } from '../../scripts/agent-mcp.mjs';
import { handleAgentWorkflow } from '../../scripts/agent-workflow.mjs';
import { markJobApplied } from '../../scripts/applications-analytics.mjs';
import { nyDay } from '../../scripts/agent-picks.mjs';

// Today's picks (docs/agent-workflow.md#todays-picks): an agent reads Today's jobs, proposes picks and skips, and nothing
// changes on Today until the user approves, on the Agents page or in the agent's chat. Over the MCP door and the console
// routes, against an in-memory Mongo seeded with Today's lists.
const requireEngine = createRequire(path.join(process.env.PLAYATRIVEO_DIR || path.join(os.homedir(), 'playatriveo'), 'package.json'));
const { MongoMemoryServer } = requireEngine('mongodb-memory-server');

const KEYS = { dots: 'dots-test-key', muse: 'muse-test-key' };
const sha = (s) => createHash('sha256').update(s).digest('hex');
const LI = (n) => `https://www.linkedin.com/jobs/view/${n}`;

async function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-picks-'));
  const mongo = await MongoMemoryServer.create();
  const client = await MongoClient.connect(mongo.getUri());
  const db = client.db('t');
  const deps = { keys: parseAgentKeys(Object.entries(KEYS).map(([n, k]) => `${n}:${sha(k)}`).join(',')), outRoot: dir, generalResumes: {}, pastedCollection: 'builder_resumes', withDb: (fn) => fn(db), linkSecret: 'x', publicUrl: null, buildCap: 25 };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (await handleAgentMcp(req, res, url, deps)) return;
    if (await handleAgentWorkflow(req, res, url, deps)) return;
    res.writeHead(404); res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => { await new Promise((r) => server.close(r)); await client.close(); await mongo.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  let n = 0;
  const call = async (name, args, agent = 'dots') => {
    const r = await fetch(base + MCP_PATH, { method: 'POST', headers: { Authorization: `Bearer ${KEYS[agent]}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method: 'tools/call', params: { name, arguments: args } }) });
    const { result } = await r.json();
    return { ok: !result.isError, ...result.structuredContent };
  };
  const get = async (p) => { const r = await fetch(base + p); return { status: r.status, ...(await r.json()) }; };
  const post = async (p, body) => { const r = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { code: r.status, ...(await r.json()) }; };

  // Today: three LinkedIn postings with their resume built (one with a Job Match), one Easy Apply, one already applied,
  // and an application whose resume isn't built yet (Open & Fill, last on Today).
  const pdf = (name, match) => {
    fs.mkdirSync(path.join(dir, name), { recursive: true });
    const file = path.join(dir, name, 'Atishay Kasliwal.pdf');
    fs.writeFileSync(file, '%PDF-1.4\n%%EOF\n');
    if (match) fs.writeFileSync(path.join(dir, name, 'ats-score.json'), JSON.stringify({ job_match: { score: match } }));
    return file;
  };
  const now = Date.now(), hoursAgo = (h) => new Date(now - h * 3_600_000);
  const li = (id, company, title, extra = {}) => ({ job_url: LI(id), company, title, location: 'New York, NY', score_pct: 70, run_at: hoursAgo(2), date_posted: hoursAgo(5).toISOString(), resume: { status: 'success', pdf_path: pdf(`li${id}`, extra.match) }, ...extra.job });
  await db.collection('jobs').insertMany([
    li(1, 'Northwind Labs', 'Backend Engineer', { match: 84, job: { score_pct: 88 } }),
    li(2, 'Globex', 'Machine Learning Engineer', { job: { run_at: hoursAgo(1) } }),
    li(3, 'Initech', 'Senior Staff Engineer'),
    li(4, 'Umbrella AI', 'AI Engineer', { job: { apply_type: 'easy_apply' } }),
    li(5, 'Hooli', 'Software Engineer'),
    { job_url: 'https://job-boards.greenhouse.io/acme/jobs/1', score_pct: 50, resume: { status: 'queued', owner: 'w', priority: 0 } },
  ]);
  await markJobApplied(db, LI(5));
  await db.collection('applications').insertOne({ _id: 'app1', company: 'Acme', title: 'Data Engineer', location: 'Remote', ats: 'greenhouse', applyUrl: 'https://job-boards.greenhouse.io/acme/jobs/1',
    status: 'NEEDS_REVIEW', jobUrls: ['https://job-boards.greenhouse.io/acme/jobs/1'], createdAt: hoursAgo(30).toISOString(), updatedAt: hoursAgo(20).toISOString(), submission: { attemptedAt: null },
    resume: { path: path.join(dir, 'missing', 'A.pdf') }, review: { reason: 'QUESTIONS', pending: [{ fingerprint: 'c', label: 'Company name', type: 'text', required: true }] } });
  return { db, call, get, post };
}

test("today's picks: list Today's jobs, pick with reasons, approve in chat or on the page, Today's order, undo", async (t) => {
  const { db, call, get, post } = await setup(t);

  const today = await call('list_todays_jobs', {});
  assert.equal(today.goal, 15, 'the default goal');
  assert.equal(today.day, nyDay());
  assert.deepEqual(today.jobs.map((j) => j.company), ['Northwind Labs', 'Globex', 'Initech', 'Umbrella AI', 'Acme'],
    "Today's order: resume ready first, Easy Apply after the company forms, newest posting, best fit; Hooli is applied, so not on Today");
  const nw = today.jobs.find((j) => j.company === 'Northwind Labs');
  // Its saved Job Match is for another version of the PDF: stale, so no number (Today shows none either).
  assert.deepEqual([nw.stage, nw.fit, nw.resume_ready, nw.resume_match, nw.resume_match_stale, nw.posting_url], ['On LinkedIn', 88, true, null, true, LI(1)]);
  const acme = today.jobs.at(-1);
  assert.deepEqual([acme.job_id, acme.stage, acme.resume_ready], ['app1', 'Answers drafted', false]);
  assert.equal(today.jobs.find((j) => j.company === 'Umbrella AI').easy_apply, true);
  assert.deepEqual((await call('list_todays_jobs', { query: 'engineer machine' })).jobs.map((j) => j.company), ['Globex']);
  await db.collection('app_settings').updateOne({ _id: 'agent_workflow' }, { $set: { dailyPicks: 3 } }, { upsert: true });
  assert.match((await call('list_todays_jobs', { limit: 2 })).more, /3 more match/);

  // Bad lists are refused and say how to fix them.
  assert.equal((await call('pick_todays_jobs', { picks: [{ job_id: LI(99), why: 'Great fit' }] })).error, 'bad_request');
  assert.match((await call('pick_todays_jobs', { picks: [{ job_id: LI(1), why: 'Great fit' }], skips: [{ job_id: LI(1), why: 'Too senior' }] })).message, /twice/);
  assert.equal((await call('pick_todays_jobs', { picks: [] })).error, 'bad_request');

  const dots = await call('pick_todays_jobs', { picks: [{ job_id: LI(1), why: 'Backend, 88 fit, resume match 84' }, { job_id: LI(2), why: 'ML role posted today' }], skips: [{ job_id: LI(3), why: 'Senior Staff: too senior' }], note: 'Strong backend day.' });
  assert.deepEqual([dots.status, dots.picks, dots.skips], ['pending', 2, 1]);
  assert.match(dots.next, /Show the user the whole list in your chat/);
  const waitingList = await call('list_todays_jobs', {});
  assert.equal(waitingList.jobs.find((j) => j.company === 'Initech').already, 'suggested to skip in a waiting batch (Dots)');
  // Batches: 10 every 3 hours. One was just made, so the next is due 3 hours after it.
  assert.deepEqual([waitingList.batch.size, waitingList.batch.every_hours, waitingList.batch.due], [10, 3, false]);
  assert.equal(Date.parse(waitingList.batch.next_due_at) - Date.parse(waitingList.batch.last_at), 3 * 3_600_000);
  assert.match(waitingList.next, /next batch is due/);
  assert.deepEqual((await get('/agent-workflow/picks')).picks, [], 'nothing on Today before the user approves');

  // Muse's newer list replaces Dots's waiting one.
  const muse = await call('pick_todays_jobs', { picks: [{ job_id: LI(1), why: 'Backend, top fit' }, { job_id: LI(4), why: 'AI Engineer, Easy Apply' }, { job_id: 'app1', why: 'Data, answers drafted' }], skips: [{ job_id: LI(3), why: 'Too senior' }] }, 'muse');
  assert.deepEqual(muse.replaced, [dots.pick_list_id]);
  assert.equal((await call('check_picks', {})).status, 'replaced');
  assert.equal((await call('record_picks_approval', { pick_list_id: dots.pick_list_id, user_words: 'yes' })).error, 'not_pending');
  assert.equal((await call('record_picks_approval', { pick_list_id: muse.pick_list_id, user_words: 'yes' })).error, 'not_found', "only the agent's own list");

  let board = await get('/agent-workflow');
  assert.equal(board.picks.pending.id, muse.pick_list_id);
  assert.equal(board.picks.goal, 3);
  assert.deepEqual(board.picks.pending.picks.map((p) => [p.company, p.stage, p.why]), [['Northwind Labs', 'On LinkedIn', 'Backend, top fit'], ['Umbrella AI', 'On LinkedIn', 'AI Engineer, Easy Apply'], ['Acme', 'Answers drafted', 'Data, answers drafted']]);
  assert.ok(board.activity.some((e) => e.agent === 'muse' && e.text === 'picked 3 jobs for today and suggested 1 skip'));

  // Approved in Muse's chat, without Acme.
  assert.equal((await call('record_picks_approval', { pick_list_id: muse.pick_list_id, user_words: 'go, but not Acme', drop: ['nope'] }, 'muse')).error, 'bad_request');
  const chat = await call('record_picks_approval', { pick_list_id: muse.pick_list_id, user_words: 'go, but not Acme', drop: ['app1'] }, 'muse');
  assert.deepEqual([chat.status, chat.approved_via], ['approved', 'chat']);
  assert.equal(chat.picks.find((p) => p.job_id === 'app1').removed_by_user, true);
  let order = await get('/agent-workflow/picks');
  assert.deepEqual(order.picks.map((p) => [p.id, p.agent, p.why]), [[LI(1), 'muse', 'Backend, top fit'], [LI(4), 'muse', 'AI Engineer, Easy Apply']]);
  assert.deepEqual(order.skips.map((s) => s.id), [LI(3)]);
  assert.ok(order.picks.every((p) => typeof p.url === 'string' && p.url.startsWith('https://')), 'each pick carries its posting, so Matching can show who picked it');
  // An approved batch's jobs leave the list, so the next batch is new jobs.
  const after = await call('list_todays_jobs', {});
  assert.equal(after.jobs.some((j) => j.company === 'Northwind Labs'), false);
  assert.ok(after.left_out_already_decided >= 2);

  // The page: applied picks show as applied; undo puts the list back, approve with a job unticked, skip a decided list: refused.
  await markJobApplied(db, LI(1));
  board = await get('/agent-workflow');
  assert.equal(board.picks.pending, null);
  assert.deepEqual(board.picks.today.map((p) => [p.company, p.applied]), [['Northwind Labs', true], ['Umbrella AI', false]]);
  // When you applied rides along (the row says "Applied · Thu, Dec 10 · 4:05 PM"), on the list itself too.
  assert.match(board.picks.today[0].appliedAt, /^\d{4}-\d\d-\d\dT/);
  assert.equal(board.picks.today[1].appliedAt, null);
  assert.deepEqual(board.picks.approved[0].picks.filter((p) => p.applied).map((p) => p.company), ['Northwind Labs']);
  assert.equal(board.picks.approved[0].userWords, 'go, but not Acme');
  assert.equal((await post('/agent-workflow/picks', { id: muse.pick_list_id, action: 'undo' })).status, 'pending');
  assert.equal((await get('/agent-workflow')).picks.pending.picks.find((p) => p.id === LI(1)).applied, true, 'a waiting list shows what you already applied to');
  assert.equal((await get('/agent-workflow/picks')).picks.length, 0);
  const again = await post('/agent-workflow/picks', { id: muse.pick_list_id, action: 'approve', drop: [LI(4), LI(3)] });
  assert.deepEqual([again.code, again.status], [200, 'approved']);
  order = await get('/agent-workflow/picks');
  assert.deepEqual(order.picks.map((p) => p.id), [LI(1), 'app1']);
  assert.deepEqual(order.skips, [], 'the skip was unticked');
  const refused = await post('/agent-workflow/picks', { id: muse.pick_list_id, action: 'skip' });
  assert.equal(refused.code, 400); assert.match(refused.error, /already approved/);
  assert.equal((await post('/agent-workflow/picks', { id: 'pk_0000000000000000', action: 'approve' })).code, 400);
  assert.equal((await call('check_picks', {}, 'muse')).approved_via, 'page');

  // A list the user says no to never reaches Today; the call log keeps counts, not reasons.
  const third = await call('pick_todays_jobs', { picks: [{ job_id: LI(2), why: 'ML role posted today' }] });
  assert.equal((await post('/agent-workflow/picks', { id: third.pick_list_id, action: 'skip' })).status, 'skipped');
  assert.deepEqual((await get('/agent-workflow/picks')).picks.map((p) => p.id), [LI(1), 'app1']);
  assert.equal((await call('check_picks', { pick_list_id: third.pick_list_id })).status, 'skipped');
  const logged = await db.collection('agent_calls').findOne({ tool: 'pick_todays_jobs', ok: true });
  assert.equal(logged.args.picksCount, 2); assert.equal('picks' in logged.args, false); assert.equal('note' in logged.args, false);

  // History: today's batches newest first (the approved one and the one said no to; never a replaced one), each job
  // marked applied, and the day's totals; an older day comes after it.
  await db.collection('agent_picks').insertOne({ _id: 'pk_00000000000000aa', day: '2026-12-01', agent: 'dots', status: 'approved', picks: [{ id: 'old1', kind: 'linkedin', company: 'Old Co', title: 'Engineer', location: null, track: null, score: 70, url: null, why: 'Fit 70' }], skips: [], note: null, createdAt: '2026-12-01T15:00:00.000Z' });
  const h = await get('/agent-workflow/picks/history');
  assert.equal(h.ok, true);
  const day0 = h.history[0];
  assert.deepEqual(day0.lists.map((l) => l.status), ['skipped', 'approved']);
  assert.deepEqual([day0.picked, day0.applied], [2, 1]);
  assert.equal(day0.lists[1].picks.find((p) => p.id === LI(1)).applied, true);
  assert.equal(h.history.some((d) => d.day === '2026-12-01'), new Date() - Date.parse('2026-12-01') < 14 * 86_400_000);
});
