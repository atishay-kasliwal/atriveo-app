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

// People for your jobs (docs/agent-workflow.md#people-for-your-jobs): agents link the people behind the user's recent picks
// and applications, over the MCP door; the Agents page shows them and the user can take someone off a job. Invented people.
const requireEngine = createRequire(path.join(process.env.PLAYATRIVEO_DIR || path.join(os.homedir(), 'playatriveo'), 'package.json'));
const { MongoMemoryServer } = requireEngine('mongodb-memory-server');

const KEYS = { dots: 'dots-test-key', muse: 'muse-test-key' };
const sha = (s) => createHash('sha256').update(s).digest('hex');
const LI = (n) => `https://www.linkedin.com/jobs/view/${n}`;

async function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-job-people-'));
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
  const rpc = async (method, params, agent = 'dots') => {
    const r = await fetch(base + MCP_PATH, { method: 'POST', headers: { Authorization: `Bearer ${KEYS[agent]}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method, params }) });
    return (await r.json()).result;
  };
  const call = async (name, args, agent = 'dots') => { const result = await rpc('tools/call', { name, arguments: args }, agent); return { ok: !result.isError, ...result.structuredContent }; };
  const get = async (p) => { const r = await fetch(base + p); return { status: r.status, ...(await r.json()) }; };
  const post = async (p, body) => { const r = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { code: r.status, ...(await r.json()) }; };

  const now = Date.now(), hoursAgo = (h) => new Date(now - h * 3_600_000).toISOString();
  const job = (id, company, title) => ({ job_url: LI(id), company, title, location: 'New York, NY', run_at: new Date(now - 3_600_000) });
  await db.collection('jobs').insertMany([job(1, 'Northwind Labs', 'Backend Engineer'), job(2, 'Globex', 'Machine Learning Engineer'), job(3, 'Initech', 'Platform Engineer'), job(5, 'Hooli', 'Software Engineer'), job(9, 'Old Co', 'Old Job')]);
  const pick = (id, company, title) => ({ id: LI(id), kind: 'approve', company, title, url: LI(id), why: 'Strong fit' });
  // Today: Muse's approved batch (Northwind, Globex, Hooli; Initech removed by the user), a batch still waiting, and an
  // approved batch from 5 days ago (too old). Hooli is also applied to: one job, picked and applied.
  await db.collection('agent_picks').insertMany([
    { _id: 'pk_aaaaaaaaaaaaaaaa', day: nyDay(), agent: 'muse', status: 'approved', picks: [pick(1, 'Northwind Labs', 'Backend Engineer'), pick(2, 'Globex', 'Machine Learning Engineer'), pick(3, 'Initech', 'Platform Engineer'), pick(5, 'Hooli', 'Software Engineer')], skips: [], dropped: [LI(3)], createdAt: hoursAgo(3), decidedAt: hoursAgo(2) },
    { _id: 'pk_bbbbbbbbbbbbbbbb', day: nyDay(), agent: 'dots', status: 'pending', picks: [pick(9, 'Old Co', 'Old Job')], skips: [], createdAt: hoursAgo(1) },
    { _id: 'pk_cccccccccccccccc', day: nyDay(new Date(now - 5 * 86_400_000)), agent: 'muse', status: 'approved', picks: [pick(9, 'Old Co', 'Old Job')], skips: [], createdAt: hoursAgo(120), decidedAt: hoursAgo(119) },
  ]);
  await markJobApplied(db, LI(5));
  // An application from yesterday that was never a pick.
  await db.collection('applications').insertOne({ _id: 'app1', company: 'Acme', title: 'Data Engineer', status: 'APPLIED', ats: 'greenhouse', applyUrl: 'https://job-boards.greenhouse.io/acme/jobs/1', jobUrls: ['https://job-boards.greenhouse.io/acme/jobs/1'], lifecycle: { appliedAt: hoursAgo(26) } });
  // The Network: Dana works at Northwind already; Sam has no LinkedIn link or email.
  await db.collection('network_people').insertMany([
    { _id: 'p_dana', name: 'Dana Whit', role: 'Staff Engineer', company: 'Northwind Labs', linkedin: 'https://www.linkedin.com/in/dana-whit', history: [], createdAt: hoursAgo(400) },
    { _id: 'p_sam', name: 'Sam Nolink', role: 'Recruiter', company: 'Globex', history: [], createdAt: hoursAgo(400) },
  ]);
  return { db, rpc, call, get, post };
}

test('people for your jobs: list picks and applications, link people, the rules, the page, remove and undo', async (t) => {
  const { db, rpc, call, get, post } = await setup(t);

  const names = (await rpc('tools/list', {})).tools.map((x) => x.name);
  assert.ok(names.includes('list_jobs_needing_people') && names.includes('link_person_to_job'), 'both tools are on the MCP door');

  // The jobs: today's approved picks (not the one the user removed, not the waiting batch, not 5 days ago) and this week's applications.
  const list = await call('list_jobs_needing_people', {});
  assert.ok(list.ok, JSON.stringify(list));
  const byCo = Object.fromEntries(list.jobs.map((j) => [j.company, j]));
  assert.deepEqual(Object.keys(byCo).sort(), ['Acme', 'Globex', 'Hooli', 'Northwind Labs']);
  assert.equal(list.jobs_total, 4);
  assert.equal(list.jobs_with_nobody, 4);
  assert.equal(byCo.Hooli.picked.by, 'Muse');
  assert.ok(byCo.Hooli.applied_at, 'a pick the user applied to is one job, picked and applied');
  assert.equal(byCo.Acme.picked, null);
  assert.ok(byCo.Acme.applied_at);
  assert.deepEqual(byCo['Northwind Labs'].people_you_know_there.map((p) => p.person_id), ['p_dana'], 'people already at that company');
  assert.equal(byCo['Northwind Labs'].slots_left, 5);

  // Link: a new recruiter added from LinkedIn, and Dana.
  const priya = await call('add_person', { name: 'Priya Raman', role: 'Technical Recruiter', company: 'Northwind Labs', linkedin: 'https://www.linkedin.com/in/priya-raman-test' });
  const nw = byCo['Northwind Labs'].job_id;
  const linked = await call('link_person_to_job', { job_id: nw, person_id: priya.person_id, why: 'Recruiter named on the posting' });
  assert.ok(linked.ok && linked.linked, JSON.stringify(linked));
  assert.equal(linked.people_on_job, 1);
  assert.equal(linked.job_url, LI(1), 'the link to use with ask_approval');
  assert.match(linked.next, /Nothing was sent/);
  assert.equal((await call('link_person_to_job', { job_id: nw, person_id: 'p_dana', why: 'Staff engineer on the team; can refer' }, 'muse')).people_on_job, 2);
  const again = await call('link_person_to_job', { job_id: nw, person_id: priya.person_id, why: 'Recruiter' });
  assert.ok(again.ok && again.already_linked, 'linking twice changes nothing');
  assert.equal(await db.collection('job_people').countDocuments({}), 2);

  // It goes into the person's Network history and Activity.
  const p = await db.collection('network_people').findOne({ _id: priya.person_id });
  assert.ok(p.history.some((h) => h.type === 'note' && h.text === 'Linked to Backend Engineer · Northwind Labs by Dots: Recruiter named on the posting'));
  assert.ok(await db.collection('agent_events').findOne({ kind: 'job_person_linked', personId: priya.person_id, agent: 'dots' }));

  // Missing (the default) no longer shows Northwind; all shows who is linked.
  assert.ok(!(await call('list_jobs_needing_people', {})).jobs.some((j) => j.company === 'Northwind Labs'));
  const all = await call('list_jobs_needing_people', { show: 'all' });
  assert.equal(all.jobs.at(-1).company, 'Northwind Labs', 'jobs with nobody come first');
  assert.deepEqual(all.jobs.at(-1).linked.map((x) => [x.name, x.linked_by]), [['Priya Raman', 'Dots'], ['Dana Whit', 'Muse']]);
  assert.deepEqual(all.jobs.at(-1).people_you_know_there, [], 'linked people are not offered again');
  assert.deepEqual((await call('list_jobs_needing_people', { show: 'all', query: 'globex machine' })).jobs.map((j) => j.company), ['Globex']);

  // The rules.
  const noContact = await call('link_person_to_job', { job_id: byCo.Globex.job_id, person_id: 'p_sam', why: 'Recruiter' });
  assert.equal(noContact.error, 'bad_request');
  assert.equal((await call('link_person_to_job', { job_id: LI(9), person_id: 'p_dana', why: 'Someone' })).error, 'not_found', 'only recent picks and applications');
  assert.equal((await call('link_person_to_job', { job_id: nw, person_id: 'p_nobody', why: 'Someone' })).error, 'not_found');
  assert.equal((await call('link_person_to_job', { job_id: LI(3), person_id: 'p_dana', why: 'Someone' })).error, 'not_found', 'a pick the user removed is not a job here');
  for (let i = 0; i < 5; i++) {
    const x = await call('add_person', { name: `Globex Person ${i}`, company: 'Globex', linkedin: `https://www.linkedin.com/in/globex-person-${i}` });
    assert.ok((await call('link_person_to_job', { job_id: byCo.Globex.job_id, person_id: x.person_id, why: 'On the ML team' })).ok);
  }
  const sixth = await call('add_person', { name: 'Globex Person 6', company: 'Globex', linkedin: 'https://www.linkedin.com/in/globex-person-6' });
  assert.equal((await call('link_person_to_job', { job_id: byCo.Globex.job_id, person_id: sixth.person_id, why: 'On the ML team' })).error, 'full', 'at most 5 a job');
  // The posting link works as a job_id too.
  assert.ok((await call('link_person_to_job', { job_id: 'https://job-boards.greenhouse.io/acme/jobs/1', person_id: 'p_dana', why: 'Knows the Acme data team' })).ok);

  // The Agents page.
  const board = await get('/agent-workflow');
  assert.equal(board.status, 200);
  const jp = board.jobPeople;
  assert.equal(jp.jobs.length, 4);
  assert.equal(jp.withPeople, 3);
  assert.equal(jp.people, 8);
  const nwCard = jp.jobs.find((j) => j.company === 'Northwind Labs');
  assert.deepEqual(nwCard.people.map((x) => [x.person.name, x.linkedin, x.agent, x.removed]), [['Priya Raman', 'https://www.linkedin.com/in/priya-raman-test/', 'dots', false], ['Dana Whit', 'https://www.linkedin.com/in/dana-whit', 'muse', false]]);
  assert.equal(nwCard.picked.agent, 'muse');
  assert.equal(jp.jobs.find((j) => j.company === 'Hooli').people.length, 0);

  // Remove: the agent never links them to that job again; Undo puts them back.
  const linkId = nwCard.people[1].linkId;
  assert.equal((await post('/agent-workflow/job-people', { id: linkId, action: 'remove' })).removed, true);
  const after = (await get('/agent-workflow')).jobPeople.jobs.find((j) => j.company === 'Northwind Labs');
  assert.equal(after.people.find((x) => x.linkId === linkId).removed, true, 'shown as removed, so Undo works');
  const relink = await call('link_person_to_job', { job_id: nw, person_id: 'p_dana', why: 'Can refer' }, 'muse');
  assert.equal(relink.error, 'removed_by_user');
  assert.deepEqual((await call('list_jobs_needing_people', { show: 'all', query: 'northwind' })).jobs[0].removed_by_user, ['Dana Whit']);
  assert.ok(await db.collection('agent_events').findOne({ kind: 'job_person_removed', agent: 'you' }));
  assert.equal((await post('/agent-workflow/job-people', { id: linkId, action: 'undo' })).removed, false);
  assert.equal((await call('list_jobs_needing_people', { show: 'all', query: 'northwind' })).jobs[0].linked.length, 2);
  assert.equal((await post('/agent-workflow/job-people', { id: 'jp_nope', action: 'remove' })).code, 400);
  assert.equal((await post('/agent-workflow/job-people', { id: linkId, action: 'explode' })).error, 'Unknown action');
});

test('people for your jobs: a draft to a linked person shows on their row', async (t) => {
  const { db, call, get } = await setup(t);
  const nw = (await call('list_jobs_needing_people', {})).jobs.find((j) => j.company === 'Northwind Labs').job_id;
  assert.ok((await call('link_person_to_job', { job_id: nw, person_id: 'p_dana', why: 'Can refer' })).ok);
  await db.collection('agent_drafts').insertOne({ _id: 'dr_0123456789abcdef', personId: 'p_dana', agent: 'dots', status: 'pending', channel: 'linkedin', form: 'message', kind: 'first', why: 'Referral', text: 'Hi Dana', createdAt: new Date().toISOString() });
  const row = (await get('/agent-workflow')).jobPeople.jobs.find((j) => j.company === 'Northwind Labs').people[0];
  assert.deepEqual([row.draft.id, row.draft.status], ['dr_0123456789abcdef', 'pending']);
});
