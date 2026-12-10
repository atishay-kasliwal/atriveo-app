import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { MongoClient } from 'mongodb';
import { MCP_PATH, handleAgentMcp, parseAgentKeys } from '../../scripts/agent-mcp.mjs';
import { handleLoops } from '../../scripts/loops-routes.mjs';
import { captureText, completeCapture, claimCapture } from '../../scripts/loops.mjs';

// Loops for agents (docs/agent-workflow.md#loops): Dots and Muse list the user's loops, add one from the user's own words (it waits
// for the user to confirm), note progress, and suggest a loop is done. Only the user's Done finishes it; Not yet clears the
// suggestion. Over the MCP door and the user's Loops API, against an in-memory Mongo.
const requireEngine = createRequire(path.join(process.env.PLAYATRIVEO_DIR || path.join(os.homedir(), 'playatriveo'), 'package.json'));
const { MongoMemoryServer } = requireEngine('mongodb-memory-server');

const KEYS = { dots: 'dots-test-key', muse: 'muse-test-key' };
const U = 'user@example.com';
const sha = (s) => createHash('sha256').update(s).digest('hex');

async function setup(t, { loopsUser = U } = {}) {
  const mongo = await MongoMemoryServer.create();
  const client = await MongoClient.connect(mongo.getUri());
  const db = client.db('t');
  const deps = { keys: parseAgentKeys(Object.entries(KEYS).map(([n, k]) => `${n}:${sha(k)}`).join(',')), outRoot: os.tmpdir(), generalResumes: {}, pastedCollection: 'builder_resumes', withDb: (fn) => fn(db), linkSecret: 'x', publicUrl: null, buildCap: 25, loopsUser };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (await handleAgentMcp(req, res, url, deps)) return;
    if (await handleLoops(req, res, url, deps)) return;
    res.writeHead(404); res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => { await new Promise((r) => server.close(r)); await client.close(); await mongo.stop(); });
  let n = 0;
  const call = async (name, args, agent = 'dots') => {
    const r = await fetch(base + MCP_PATH, { method: 'POST', headers: { Authorization: `Bearer ${KEYS[agent]}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method: 'tools/call', params: { name, arguments: args } }) });
    const { result } = await r.json();
    return { ok: !result.isError, ...result.structuredContent };
  };
  const api = async (method, p, body) => { const r = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', 'X-Atriveo-User': U }, body: body === undefined ? undefined : JSON.stringify(body) }); return { code: r.status, ...(await r.json()) }; };
  // One thought the user captured and confirmed on Atriveo (read by the Mac worker, as in production).
  const confirmed = async (id, text, reading) => {
    await captureText(db, U, { id, text });
    const { capture } = await claimCapture(db, 'mac');
    await completeCapture(db, { id: capture.id, token: capture.token, result: { summary: reading.summary, company: reading.company ?? null, position: null, person: reading.person ?? null, intent: null, action_type: 'outreach', tasks: reading.tasks.map((title) => ({ title, description: null, priority: 'medium' })), context: [], deadline: null, suggested_reminder_hours: null } });
    assert.equal((await api('POST', `/loops/${id}/confirm`, { reminderHours: 6 })).ok, true);
  };
  return { db, call, api, confirmed };
}

test('agents list the open loops, longest waiting first, and never the dismissed ones', async (t) => {
  const { call, api, confirmed } = await setup(t);
  await confirmed('loop-sarah-1', 'message Sarah at NVIDIA about the applied scientist role', { summary: 'Message Sarah at NVIDIA', company: 'NVIDIA', person: 'Sarah', tasks: ['Message Sarah about the role'] });
  await confirmed('loop-resume-2', 'update my data resume with the airflow project', { summary: 'Add Airflow to the data resume', tasks: ['Add the Airflow project', 'Rebuild the data resume'] });
  await confirmed('loop-drop-3', 'look at stripe again', { summary: 'Look at Stripe again', company: 'Stripe', tasks: ['Look at Stripe'] });
  await api('POST', '/loops/loop-drop-3/dismiss', {});

  const r = await call('list_loops', {});
  assert.equal(r.ok, true);
  assert.equal(r.show, 'open');
  assert.deepEqual(r.loops.map((l) => l.loop_id), ['loop-sarah-1', 'loop-resume-2']);
  const sarah = r.loops[0];
  assert.equal(sarah.status, 'open');
  assert.equal(sarah.company, 'NVIDIA');
  assert.deepEqual(sarah.tasks, [{ task_id: 't1', title: 'Message Sarah about the role', priority: 'medium', done: false }]);
  assert.ok(sarah.next_reminder_at, 'the user is reminded');
  assert.equal(sarah.proposed_done, null);

  const found = await call('list_loops', { query: 'airflow' });
  assert.deepEqual(found.loops.map((l) => l.loop_id), ['loop-resume-2']);
  assert.equal((await call('list_loops', { limit: 1 })).more, '1 more; raise limit or use query.');
  assert.equal((await call('list_loops', { show: 'all' })).loops.some((l) => l.loop_id === 'loop-drop-3'), false, 'dismissed never shows');
});

test('add_loop: the user\'s words wait for the user to confirm, once, and nothing reminds before that', async (t) => {
  const { db, call, api } = await setup(t);
  const words = 'remind me to ask Priya at Northwind for a referral to the backend role';
  const r = await call('add_loop', { user_words: words, summary: 'Ask Priya at Northwind for a referral', company: 'Northwind Labs', person: 'Priya', position: 'Backend Engineer', action_type: 'referral', tasks: [{ title: 'Ask Priya for a referral', priority: 'high' }] });
  assert.equal(r.ok, true, r.message);
  assert.equal(r.status, 'to_confirm');
  assert.equal(r.added_by, 'Dots');
  assert.equal(r.next_reminder_at, null, 'no reminder before the user confirms');
  assert.match(r.next, /confirm on Atriveo/);

  const again = await call('add_loop', { user_words: `  ${words} `, summary: 'Ask Priya for a referral', tasks: [{ title: 'Ask Priya' }] });
  assert.equal(again.already_added, true, 'the same words are the same loop');
  assert.equal(again.loop_id, r.loop_id);
  assert.equal(await db.collection('captures').countDocuments(), 1);

  // The user sees it on Loops, exactly as said, and confirms it; then it reminds.
  const mine = await api('GET', `/loops/${r.loop_id}`);
  assert.equal(mine.capture.status, 'NEEDS_REVIEW');
  assert.equal(mine.capture.inputType, 'AGENT');
  assert.equal(mine.capture.text, words);
  assert.equal(mine.capture.addedBy, 'dots');
  assert.equal(mine.events[0].type, 'captured');
  assert.equal(mine.events[0].data.agent, 'dots');
  assert.equal((await call('list_loops', { show: 'to_confirm' })).loops.length, 1);
  assert.equal((await api('POST', `/loops/${r.loop_id}/confirm`, { reminderHours: 12 })).capture.status, 'ACTIVE');
  assert.equal((await call('list_loops', {})).loops[0].status, 'open');

  // Activity on the Agents page, without the user's words.
  const ev = await db.collection('agent_events').findOne({ kind: 'loop_added' });
  assert.equal(ev.agent, 'dots');
  assert.equal(ev.loopId, r.loop_id);
  assert.doesNotMatch(ev.text, /remind me/);
  // The call log keeps lengths, never the words.
  const logged = await db.collection('agent_calls').findOne({ tool: 'add_loop' });
  assert.ok(logged, 'the call is logged');
  assert.equal(JSON.stringify(logged).includes('referral to the backend'), false);
});

test('add_loop refuses what isn\'t a loop', async (t) => {
  const { call } = await setup(t);
  const noTasks = await call('add_loop', { user_words: 'remind me', summary: 'Something', tasks: [] });
  assert.equal(noTasks.ok, false);
  assert.equal(noTasks.error, 'bad_request');
  const tooMany = await call('add_loop', { user_words: 'a lot to do', summary: 'Many things', tasks: Array.from({ length: 9 }, (_, i) => ({ title: `Task number ${i}` })) });
  assert.equal(tooMany.ok, false);
});

test('update_loop: notes, a suggested done the user answers with Not yet, then Done', async (t) => {
  const { db, call, api, confirmed } = await setup(t);
  await confirmed('loop-sarah-1', 'message Sarah and then follow up next week', { summary: 'Message Sarah at NVIDIA', company: 'NVIDIA', person: 'Sarah', tasks: ['Message Sarah', 'Follow up next week'] });

  const noted = await call('update_loop', { loop_id: 'loop-sarah-1', note: 'Sent Sarah the message on LinkedIn, Thu Dec 10' });
  assert.equal(noted.ok, true, noted.message);
  assert.equal(noted.last_note.by, 'Dots');
  assert.equal(noted.last_note.text, 'Sent Sarah the message on LinkedIn, Thu Dec 10');
  assert.equal(noted.status, 'open', 'a note changes nothing else');

  // One task looks done.
  const one = await call('update_loop', { loop_id: 'loop-sarah-1', propose_done: true, task_id: 't1', why: 'The message to Sarah was sent on Dec 10' }, 'muse');
  assert.equal(one.ok, true, one.message);
  assert.deepEqual({ by: one.proposed_done.by, task: one.proposed_done.task_id }, { by: 'Muse', task: 't1' });
  assert.equal(one.status, 'open', 'never finished by the agent');
  assert.match(one.next, /Done or Not yet/);

  // The user says not yet: the suggestion goes, the loop stays.
  const no = await api('POST', '/loops/loop-sarah-1/not-done', {});
  assert.equal(no.capture.proposedDone, null);
  assert.equal(no.capture.status, 'ACTIVE');
  // Suggested again; the user ticks that task: the suggestion is answered, the loop goes on with the other task.
  await call('update_loop', { loop_id: 'loop-sarah-1', propose_done: true, task_id: 't1', why: 'Sent on Dec 10' }, 'muse');
  const ticked = await api('POST', '/loops/loop-sarah-1/done', { taskId: 't1' });
  assert.equal(ticked.capture.status, 'ACTIVE');
  assert.equal(ticked.capture.proposedDone, null);

  // The whole loop looks done; the user taps Done.
  await call('update_loop', { loop_id: 'loop-sarah-1', propose_done: true, why: 'Sarah replied on Dec 12' });
  const summary = await api('GET', '/loops/summary');
  assert.equal(summary.open[0].proposedDone.agent, 'dots', 'the Agents page sees the suggestion');
  const done = await api('POST', '/loops/loop-sarah-1/done', {});
  assert.equal(done.capture.status, 'COMPLETED');
  assert.equal(done.capture.proposedDone, null);

  const story = (await api('GET', '/loops/loop-sarah-1')).events.map((e) => e.type);
  assert.deepEqual(story.filter((x) => ['agent_note', 'done_proposed', 'done_declined', 'task_done', 'completed'].includes(x)),
    ['agent_note', 'done_proposed', 'done_declined', 'done_proposed', 'task_done', 'done_proposed', 'completed']);
  const done2 = (await api('GET', '/loops/loop-sarah-1')).events.find((e) => e.type === 'completed');
  assert.equal(done2.data.suggestedBy, 'dots');

  // A finished loop takes no more.
  const late = await call('update_loop', { loop_id: 'loop-sarah-1', note: 'one more thing' });
  assert.equal(late.ok, false);
  assert.equal(late.error, 'not_open');
  assert.deepEqual((await db.collection('agent_events').find({}).toArray()).map((e) => e.kind), ['loop_note', 'loop_done_proposed', 'loop_done_proposed', 'loop_done_proposed']);
});

test('update_loop refuses the wrong things', async (t) => {
  const { call, confirmed } = await setup(t);
  await confirmed('loop-sarah-1', 'message Sarah', { summary: 'Message Sarah', tasks: ['Message Sarah'] });
  assert.equal((await call('update_loop', { loop_id: 'loop-sarah-1' })).error, 'bad_request', 'nothing to do');
  assert.equal((await call('update_loop', { loop_id: 'loop-sarah-1', propose_done: true })).error, 'bad_request', 'no why');
  assert.equal((await call('update_loop', { loop_id: 'loop-sarah-1', task_id: 't1', note: 'hello there' })).error, 'bad_request', 'task_id without done');
  assert.equal((await call('update_loop', { loop_id: 'loop-nobody-9', note: 'hello there' })).error, 'not_found');
  assert.equal((await call('update_loop', { loop_id: 'loop-sarah-1', propose_done: true, task_id: 't9', why: 'it is done' })).error, 'not_found');
});

test('with no user set, agents use whoever captured; with nobody at all, they are told to wait', async (t) => {
  const { call } = await setup(t, { loopsUser: '' });
  const saved = { LOOPS_AGENT_USER: process.env.LOOPS_AGENT_USER, PUSH_EVENT_USER_ID: process.env.PUSH_EVENT_USER_ID };
  delete process.env.LOOPS_AGENT_USER; delete process.env.PUSH_EVENT_USER_ID;
  t.after(() => { for (const [k, v] of Object.entries(saved)) if (v !== undefined) process.env[k] = v; });
  const none = await call('list_loops', {});
  assert.equal(none.ok, false);
  assert.equal(none.error, 'unavailable');
  assert.match(none.next, /capture one thought/);
});
