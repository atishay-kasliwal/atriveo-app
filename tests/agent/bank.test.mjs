import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { MongoClient } from 'mongodb';

// The resume bank for agents (docs/agent-workflow.md#resume-bank): an agent lists weak wordings and skill gaps, keeps the
// user's facts word for word, proposes a wording that must pass the builder's rules and the number check, and nothing
// changes until the user uses it (the Bank page's own save). The real bank files, a temp overlay file, in-memory Mongo.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-bank-'));
process.env.AC_BANK_OVERLAY = path.join(tmp, 'overlay.json');
const { MCP_PATH, handleAgentMcp, parseAgentKeys } = await import('../../scripts/agent-mcp.mjs');
const { handleAgentWorkflow } = await import('../../scripts/agent-workflow.mjs');
const { bankView } = await import('../../scripts/bank-page.mjs');
const { loadBank } = await import('../../scripts/ac-bank.mjs');
const { freeVerbs } = await import('../../scripts/resume-builder.mjs');
const { syncOverlay } = await import('../../scripts/ac-bank-overlay.mjs');
const requireEngine = createRequire(path.join(process.env.PLAYATRIVEO_DIR || path.join(os.homedir(), 'playatriveo'), 'package.json'));
const { MongoMemoryServer } = requireEngine('mongodb-memory-server');

const KEYS = { dots: 'dots-test-key', muse: 'muse-test-key' };
const sha = (s) => createHash('sha256').update(s).digest('hex');
const AC = 'AC-010', FACET = 'reliability';
const FACT = 'The gateway blocked about 2,000 abusive requests a day.';
const TEN = { impact: 3, specificity: 2, credibility: 2, clarity: 2, relevance: 1 };

async function setup(t) {
  const mongo = await MongoMemoryServer.create();
  const client = await MongoClient.connect(mongo.getUri());
  const db = client.db('t');
  const deps = { keys: parseAgentKeys(Object.entries(KEYS).map(([n, k]) => `${n}:${sha(k)}`).join(',')), outRoot: tmp, generalResumes: {}, pastedCollection: 'builder_resumes', withDb: (fn) => fn(db), linkSecret: 'x', publicUrl: null, buildCap: 25 };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (await handleAgentMcp(req, res, url, deps)) return;
    if (await handleAgentWorkflow(req, res, url, deps)) return;
    res.writeHead(404); res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  // Each test starts from the bank in git: the overlay file is rewritten from this test's (empty) Mongo.
  await syncOverlay(db);
  t.after(async () => { await new Promise((r) => server.close(r)); await client.close(); await mongo.stop(); });
  let n = 0;
  const call = async (name, args, agent = 'dots') => {
    const r = await fetch(base + MCP_PATH, { method: 'POST', headers: { Authorization: `Bearer ${KEYS[agent]}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method: 'tools/call', params: { name, arguments: args } }) });
    const { result } = await r.json();
    return { ok: !result.isError, ...result.structuredContent };
  };
  const get = async (p) => { const r = await fetch(base + p); return { code: r.status, ...(await r.json()) }; };
  const post = async (p, body) => { const r = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { code: r.status, ...(await r.json()) }; };
  const verb = freeVerbs(loadBank())[0];
  const good = `${verb} British Telecom microservices behind a JWT and OAuth 2.0 API gateway, blocking 2,000+ abusive requests a day across 10K+ daily transactions.`;
  return { db, call, get, post, good, verb };
}
const wording = () => bankView().entries.find((e) => e.id === AC).variants.find((v) => v.facet === FACET);

test('list_bank_gaps: weak wordings with what they lack, and skills postings ask for that no bullet names', async (t) => {
  const { db, call } = await setup(t);
  // One wording scored 7 (an overlay score, as the Bank page writes), and what postings for SWE ask for.
  await db.collection('bank_overlay').insertOne({ _id: `score:${AC}:${FACET}`, type: 'score', ac_id: AC, facet: FACET, strength: 7, note: 'How many abusive requests did the gateway block?', createdAt: new Date().toISOString() });
  await db.collection('oss_state').insertOne({ _id: 'demand', at: new Date().toISOString(), postings: 40, roles: { SWE: { n: 40, skills: [['Python', 90], ['Terraform', 40], ['Swiftly', 10]] } } });
  // Two more at 7: AC-002 (picked automatically), and AC-015, hidden from automatic picks but printed by the approved DS set.
  // AC-010 is hidden too and no approved set prints it, so no resume would change: it is left out.
  for (const [ac, facet] of [['AC-002', 'default'], ['AC-015', 'cloud-serverless']]) await db.collection('bank_overlay').insertOne({ _id: `score:${ac}:${facet}`, type: 'score', ac_id: ac, facet, strength: 7, note: 'What did it change?', createdAt: new Date().toISOString() });
  const r = await call('list_bank_gaps', {});
  assert.equal(r.ok, true, r.message);
  assert.equal(r.weak.some((w) => w.ac_id === AC), false, 'hidden and printed by no resume');
  const weak = r.weak.find((w) => w.ac_id === 'AC-002');
  assert.ok(weak, JSON.stringify(r.weak.slice(0, 2)));
  assert.deepEqual([weak.facet, weak.score, weak.missing], ['default', 7, 'What did it change?']);
  assert.deepEqual(r.weak.find((w) => w.ac_id === 'AC-015')?.printed_on, ['data-science · general']);
  assert.equal(r.weak[0].score <= r.weak.at(-1).score, true, 'lowest first');
  const ds = await call('list_bank_gaps', { track: 'data-science' }), swe = await call('list_bank_gaps', { track: 'software-engineer' });
  assert.deepEqual([ds.weak.some((w) => w.ac_id === 'AC-015'), swe.weak.some((w) => w.ac_id === 'AC-015')], [true, false], 'a pinned hidden entry counts only where it is printed');
  const rust = r.skill_gaps.find((g) => g.skill === 'Terraform');
  assert.deepEqual({ track: rust.track, pct: rust.asked_by_pct, n: rust.postings }, { track: 'software-engineer', pct: 40, n: 40 });
  assert.equal(r.skill_gaps.some((g) => g.skill === 'Python'), false, 'a skill the bullets name is no gap');
  assert.ok(r.free_verbs.length > 5);
  assert.match(r.next, /Never invent/);
  assert.equal((await call('list_bank_gaps', { track: 'data-analytics' })).skill_gaps.length, 0, 'no postings counted for that track');
});

test('record_fact keeps the user\'s words once, shown on the Bank page', async (t) => {
  const { db, call } = await setup(t);
  const r = await call('record_fact', { ac_id: AC, facet: FACET, user_words: FACT });
  assert.equal(r.ok, true, r.message);
  assert.deepEqual(r.your_facts, [FACT]);
  const again = await call('record_fact', { ac_id: AC, user_words: `  ${FACT}` });
  assert.equal(again.already_kept, true);
  assert.deepEqual(bankView().entries.find((e) => e.id === AC).yourFacts.map((f) => f.text), [FACT]);
  const doc = await db.collection('bank_overlay').findOne({ type: 'fact', ac_id: AC });
  assert.deepEqual([doc.source, doc.agent, doc.facet], ['chat', 'dots', FACET]);
  assert.equal(await db.collection('agent_events').countDocuments({ kind: 'bank_fact' }), 1);
  const logged = await db.collection('agent_calls').findOne({ tool: 'record_fact' });
  assert.equal(JSON.stringify(logged).includes('abusive'), false, 'the words stay out of the call log');
  assert.equal((await call('record_fact', { ac_id: 'AC-999999', user_words: 'something true' })).error, 'not_found');
});

test('propose_bullet: the rules and the number check refuse, a skill must be in the facts, and nothing changes until the user uses it', async (t) => {
  const { db, call, get, post, good, verb } = await setup(t);
  const before = wording().text;
  const invented = await call('propose_bullet', { ac_id: AC, facet: FACET, text: good, why: 'Leads with the blocked traffic', score: TEN });
  assert.equal(invented.ok, false);
  assert.equal(invented.error, 'rules');
  assert.match(invented.message, /2000/, 'the 2,000 needs the user\'s fact first');
  const rust = await call('propose_bullet', { ac_id: AC, facet: FACET, text: good, why: 'Names Terraform', score: TEN, skill: 'Terraform' });
  assert.equal(rust.error, 'not_in_facts');
  assert.match(rust.next, /Ask the user/);
  const puffy = await call('propose_bullet', { ac_id: AC, facet: FACET, text: `Built robust cutting-edge British Telecom microservices behind a JWT and OAuth 2.0 API gateway across 10K+ daily transactions for the team.`, why: 'x y z', score: TEN });
  assert.equal(puffy.error, 'rules');

  await call('record_fact', { ac_id: AC, facet: FACET, user_words: FACT });
  const first = await call('propose_bullet', { ac_id: AC, facet: FACET, text: good.replace('a day', 'daily'), why: 'Leads with the blocked traffic', score: { ...TEN, impact: 2 } });
  assert.equal(first.ok, true, first.message);
  const p = await call('propose_bullet', { ac_id: AC, facet: FACET, text: good, why: 'Leads with the blocked traffic', score: TEN });
  assert.equal(p.ok, true, p.message);
  assert.deepEqual([p.status, p.score, p.replaced], ['pending', 10, [first.proposal_id]]);
  // AC-010 is hidden from automatic picks and no approved set prints it: the agent may still propose (the user asked), told that.
  assert.equal(p.used_by_resumes, false);
  assert.match(p.next, /no resume prints AC-010 today/);
  assert.equal(wording().text, before, 'nothing changes before the user decides');

  // The Agents page sees it waiting, with the old wording beside it.
  const board = await get('/agent-workflow');
  assert.equal(board.bank.pending.length, 1);
  assert.deepEqual([board.bank.pending[0].id, board.bank.pending[0].oldText, board.bank.pending[0].agent], [p.proposal_id, before, 'dots']);

  // The user uses it: the wording and its score change; a second tap is refused.
  const used = await post('/agent-workflow/bank', { id: p.proposal_id, action: 'use' });
  assert.equal(used.ok, true, used.error);
  assert.equal(wording().text, good);
  assert.equal(wording().strength, 10);
  assert.equal(wording().note, null);
  assert.equal((await post('/agent-workflow/bank', { id: p.proposal_id, action: 'use' })).code, 400);
  assert.equal((await post('/agent-workflow/bank', { id: first.proposal_id, action: 'use' })).error, 'Dots proposed a newer wording. Reload the page.');
  const mine = await call('list_bank_gaps', {});
  assert.deepEqual(mine.your_proposals.map((x) => x.status), ['used', 'replaced']);
  assert.deepEqual((await db.collection('agent_events').find({ kind: { $in: ['bank_proposed', 'bank_used'] } }).toArray()).map((e) => [e.agent, e.kind]), [['dots', 'bank_proposed'], ['dots', 'bank_proposed'], ['you', 'bank_used']]);

  // A proposal made from a wording that has changed since can't be used; one the user passes on is skipped.
  const stale = await call('propose_bullet', { ac_id: AC, facet: FACET, text: good.replace(verb, freeVerbs(loadBank())[1]), why: 'Another opening verb', score: TEN }, 'muse');
  assert.equal(stale.ok, true, stale.message);
  await db.collection('bank_proposals').updateOne({ _id: stale.proposal_id }, { $set: { oldText: 'something older' } });
  assert.equal((await post('/agent-workflow/bank', { id: stale.proposal_id, action: 'use' })).error, 'That wording changed since the proposal. Ask the agent to propose again.');
  assert.equal((await post('/agent-workflow/bank', { id: stale.proposal_id, action: 'skip' })).status, 'skipped');
  assert.equal(wording().text, good, 'unchanged');
  assert.equal((await post('/agent-workflow/bank', { id: 'bp_nope', action: 'use' })).error, 'Unknown proposal');
});
