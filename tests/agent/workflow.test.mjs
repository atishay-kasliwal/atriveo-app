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
import { DRAFT_CAP, decideDraft, fetchPhoto, handleAgentWorkflow, sameText, tickAgentDrafts, workflowBoard } from '../../scripts/agent-workflow.mjs';

// Agent workflow (docs/agent-workflow.md): agents keep the record of conversations and draft messages; nothing is sent
// until the user approves, and only the approved text. End to end over the MCP door and the console routes, against an
// in-memory Mongo. Every person here is invented.
const requireEngine = createRequire(path.join(process.env.PLAYATRIVEO_DIR || path.join(os.homedir(), 'playatriveo'), 'package.json'));
const { MongoMemoryServer } = requireEngine('mongodb-memory-server');

const GENERAL = { 'software-engineer': { title: 'Software Engineer', folder: 'Software Engineer' }, 'data-analytics': { title: 'Data Analyst', folder: 'Data Analyst' } };
const KEYS = { dots: 'dots-test-key', muse: 'muse-test-key' };
const sha = (s) => createHash('sha256').update(s).digest('hex');
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1]);

async function setup(t) {
  const outRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-wf-'));
  fs.mkdirSync(path.join(outRoot, 'general', 'Software Engineer'), { recursive: true });
  fs.writeFileSync(path.join(outRoot, 'general', 'Software Engineer', 'Atishay Kasliwal.pdf'), '%PDF-1.4\n%%EOF\n');
  const mongo = await MongoMemoryServer.create();
  const client = await MongoClient.connect(mongo.getUri());
  const db = client.db('t');
  const fetched = [];
  const deps = {
    keys: parseAgentKeys(Object.entries(KEYS).map(([n, k]) => `${n}:${sha(k)}`).join(',')), outRoot, generalResumes: GENERAL, pastedCollection: 'builder_resumes',
    withDb: (fn) => fn(db), linkSecret: 'x', publicUrl: null, buildCap: 25,
    fetchImpl: async (url, init) => { fetched.push({ url, init }); return new Response(JPEG, { headers: { 'Content-Type': 'image/jpeg' } }); },
  };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (await handleAgentMcp(req, res, url, deps)) return;
    if (await handleAgentWorkflow(req, res, url, deps)) return;
    res.writeHead(404); res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => { await new Promise((r) => server.close(r)); await client.close(); await mongo.stop(); fs.rmSync(outRoot, { recursive: true, force: true }); });
  let n = 0;
  const call = async (name, args, agent = 'dots') => {
    const r = await fetch(base + MCP_PATH, { method: 'POST', headers: { Authorization: `Bearer ${KEYS[agent]}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method: 'tools/call', params: { name, arguments: args } }) });
    const { result } = await r.json();
    return { ok: !result.isError, ...result.structuredContent };
  };
  const decide = async (body) => { const r = await fetch(`${base}/agent-workflow/decide`, { method: 'POST', body: JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };
  const board = async () => (await fetch(`${base}/agent-workflow`)).json();
  return { db, call, decide, board, fetched, outRoot };
}

const PRIYA = { name: 'Priya Raman', role: 'Senior Recruiter', company: 'Northwind Labs', linkedin: 'https://www.linkedin.com/in/priya-raman-test/', photo_url: 'https://media.licdn.com/dms/image/priya.jpg' };
const REPLY = 'Hi! Could you send me your latest resume? And are you free for a quick call this week?';
const DRAFT = 'Hi Priya, thanks for getting back to me! My resume is attached. I am free Tuesday or Thursday afternoon.';

test('the whole flow: add, log, draft, wait for the tap, send only the approved (edited) text', async (t) => {
  const { db, call, decide, board, fetched } = await setup(t);

  const added = await call('add_person', PRIYA);
  assert.equal(added.ok, true);
  assert.equal(added.existed, false);
  assert.equal(added.photo, 'saved');
  assert.equal(fetched.length, 1);
  assert.equal(fetched[0].init.redirect, 'error', 'a picture never follows a redirect');
  const id = added.person_id;
  const again = await call('add_person', { name: 'Priya Raman', linkedin: 'linkedin.com/in/priya-raman-test', email: 'priya@northwind.test' });
  assert.equal(again.person_id, id, 'the same LinkedIn profile is the same person');
  assert.equal(again.existed, true);

  for (const query of ['priya', 'Priya Raman', 'https://linkedin.com/in/priya-raman-test', 'priya@northwind.test', id]) {
    const found = await call('find_person', { query });
    assert.deepEqual(found.people.map((p) => p.person_id), [id], query);
  }
  assert.match((await call('find_person', { query: 'Nobody Here' })).next, /add_person/);

  const at = new Date(Date.now() - 3_600_000).toISOString();
  assert.equal((await call('log_event', { person_id: id, kind: 'reply_received', channel: 'linkedin', text: REPLY, at })).logged, true);
  const dup = await call('log_event', { person_id: id, kind: 'reply_received', channel: 'linkedin', text: `${REPLY}\n`, at });
  assert.equal(dup.duplicate, true, 'the same reply checked twice is kept once');
  assert.equal((await call('log_event', { person_id: id, kind: 'reply_received', channel: 'linkedin' })).error, 'bad_request', 'a reply needs its text');

  const asked = await call('ask_approval', { person_id: id, channel: 'linkedin', text: DRAFT, why: 'Asked for your resume', their_message: REPLY, track: 'software-engineer' });
  assert.equal(asked.status, 'pending');
  assert.match(asked.next, /Do not send/);
  const draft = asked.draft_id;

  const pending = await call('check_approval', { draft_id: draft });
  assert.equal(pending.status, 'pending');
  assert.match(pending.next, /Do not send/);
  assert.equal((await call('mark_sent', { draft_id: draft, sent_text: DRAFT })).error, 'not_approved', 'nothing goes out before the tap');
  assert.equal((await call('check_approval', { draft_id: draft }, 'muse')).error, 'not_found', 'an agent sees only its own drafts');

  // The page: one draft waiting, with the reply as the thread and the resume to attach.
  const b1 = await board();
  assert.equal(b1.drafts.length, 1);
  assert.equal(b1.drafts[0].status, 'pending');
  assert.equal(b1.drafts[0].person.name, 'Priya Raman');
  assert.ok(b1.drafts[0].person.photoId);
  assert.equal(b1.drafts[0].attach.label, 'Software Engineer resume');
  assert.deepEqual(b1.drafts[0].thread.map((m) => [m.from, m.text]), [['them', REPLY]], 'the reply shows once even though the draft carries it too');

  const edited = `${DRAFT} Looking forward to it.`;
  assert.equal((await decide({ id: draft, action: 'approve', text: edited })).status, 'approved');
  assert.equal((await decide({ id: draft, action: 'approve' })).status, 400, 'decided once');
  const ok = await call('check_approval', {});
  assert.equal(ok.approved.length, 1);
  assert.equal(ok.approved[0].text, edited, 'the agent gets the user\'s edit');
  assert.equal(ok.approved[0].edited_by_user, true);
  assert.deepEqual(ok.approved[0].attach, { track: 'software-engineer' });

  assert.equal((await call('mark_sent', { draft_id: draft, sent_text: DRAFT })).error, 'text_mismatch', 'the original text is not what was approved');
  assert.equal((await call('mark_sent', { draft_id: draft, sent_text: edited.replace(/ /g, '  ') })).status, 'sent', 'spacing aside, the approved text');
  assert.equal((await call('mark_sent', { draft_id: draft, sent_text: edited })).already, true);
  assert.equal((await decide({ id: draft, action: 'undo' })).status, 400, 'a sent message cannot be taken back');

  const person = await db.collection('network_people').findOne({ _id: id });
  assert.deepEqual(person.history.filter((h) => h.type !== 'note').map((h) => [h.type, h.text]), [['reply', REPLY], ['message', edited]]);
  assert.ok(person.lastContact);
  assert.equal(person.email, 'priya@northwind.test');

  const b2 = await board();
  assert.equal(b2.waiting.length, 1, 'waiting on Priya after sending');
  assert.equal(b2.waiting[0].hours, 72);
  assert.deepEqual(b2.activity.map((e) => e.kind), ['sent', 'approved', 'drafted', 'reply_received', 'person_added']);
  assert.equal(b2.activity[1].agent, 'you');
  assert.deepEqual(b2.agents.map((a) => a.agent).sort(), ['dots', 'muse']);

  // The call log keeps no message text.
  const logged = JSON.stringify(await db.collection('agent_calls').find({}).toArray());
  assert.ok(!logged.includes('Thursday afternoon') && !logged.includes('quick call'));
});

test('skip, undo, a newer draft replaces an older one, and only gmail has a subject', async (t) => {
  const { db, call, decide } = await setup(t);
  const { person_id: id } = await call('add_person', { name: 'Marcus Hale', email: 'marcus@brightline.test', company: 'Brightline AI' }, 'muse');
  const first = (await call('ask_approval', { person_id: id, channel: 'gmail', subject: 'Following up', text: 'Hi Marcus, following up on my note.', why: 'Follow-up due, 8 days' }, 'muse')).draft_id;
  assert.equal((await decide({ id: first, action: 'skip' })).status, 'skipped');
  assert.equal((await call('check_approval', { draft_id: first }, 'muse')).status, 'skipped');
  assert.equal((await call('mark_sent', { draft_id: first, sent_text: 'Hi Marcus, following up on my note.' }, 'muse')).error, 'not_approved');
  assert.equal((await decide({ id: first, action: 'undo' })).status, 'pending');

  const second = (await call('ask_approval', { person_id: id, channel: 'gmail', text: 'Hi Marcus, a shorter note.', why: 'Follow-up due, 8 days' }, 'muse'));
  assert.deepEqual(second.replaced, [first]);
  assert.equal((await call('check_approval', { draft_id: first }, 'muse')).status, 'replaced');
  assert.match((await decide({ id: first, action: 'approve' })).error, /newer draft/);
  assert.equal((await call('ask_approval', { person_id: id, channel: 'linkedin', subject: 'x', text: 'Hi', why: 'Test it' }, 'muse')).error, 'bad_request');
  assert.equal((await call('ask_approval', { person_id: 'nobody', channel: 'gmail', text: 'Hi', why: 'Test it' }, 'muse')).error, 'not_found');
  assert.equal((await call('ask_approval', { person_id: id, channel: 'gmail', text: 'Hi', why: 'Test it', track: 'data-analytics' }, 'muse')).error, 'missing', 'a missing resume file stops the draft');
  assert.equal((await decide({ id: 'dr_nope', action: 'approve' })).status, 400);
  assert.equal((await decide({ id: second.draft_id, action: 'delete' })).status, 400);

  // The daily cap.
  const now = new Date().toISOString();
  await db.collection('agent_drafts').insertMany(Array.from({ length: DRAFT_CAP }, (_, i) => ({ _id: `dr_cap${String(i).padStart(13, '0')}`, agent: 'muse', personId: id, status: 'skipped', createdAt: now })));
  assert.equal((await call('ask_approval', { person_id: id, channel: 'gmail', text: 'Hi', why: 'Test it' }, 'muse')).error, 'daily_cap');
});

test('follow-ups due: a reply waiting for an answer, and the draft already written for it', async (t) => {
  const { db, call } = await setup(t);
  const { person_id: id } = await call('add_person', { name: 'Lena Ortiz', linkedin: 'https://www.linkedin.com/in/lena-ortiz-test' });
  const threeDaysAgo = new Date(Date.now() - 3 * 86_400_000).toISOString();
  await call('log_event', { person_id: id, kind: 'reply_received', channel: 'linkedin', text: 'Happy to chat next week.', at: threeDaysAgo });
  const due = await call('list_follow_ups_due', {});
  const lena = due.due.find((d) => d.person_id === id);
  assert.ok(lena, 'Lena replied and is waiting');
  assert.match(lena.why, /replied/);
  await call('ask_approval', { person_id: id, channel: 'linkedin', text: 'Great, how about Tuesday?', why: 'She replied' });
  const again = (await call('list_follow_ups_due', {})).due.find((d) => d.person_id === id);
  assert.equal(again.draft.status, 'pending');
  assert.match(again.next, /do not write another/);
  // A future-dated contact is refused by Network's own rule.
  assert.equal((await call('log_event', { person_id: id, kind: 'message_sent', channel: 'linkedin', text: 'Hi', at: new Date(Date.now() + 5 * 86_400_000).toISOString() })).error, 'bad_request');
  assert.ok(await db.collection('agent_events').countDocuments() >= 3);
});

test('photos: only LinkedIn pictures over https, and only real images', async () => {
  const saved = [];
  const db = { collection: () => ({ insertOne: async (d) => saved.push(d) }) };
  let asked = 0;
  const ok = async () => { asked++; return new Response(JPEG, { headers: { 'Content-Type': 'image/jpeg' } }); };
  for (const url of ['http://media.licdn.com/a.jpg', 'https://evil.example/a.jpg', 'https://media.licdn.com.evil.example/a.jpg', 'file:///etc/passwd', 'not a url']) {
    assert.equal((await fetchPhoto(db, url, ok)).saved, false, url);
  }
  assert.equal(asked, 0, 'nothing outside LinkedIn is ever fetched');
  assert.equal((await fetchPhoto(db, 'https://media.licdn.com/a.jpg', ok)).saved, true);
  const html = async () => new Response('<html>', { headers: { 'Content-Type': 'text/html' } });
  assert.equal((await fetchPhoto(db, 'https://media.licdn.com/a.jpg', html)).saved, false);
  const lies = async () => new Response('<html>', { headers: { 'Content-Type': 'image/jpeg' } });
  assert.equal((await fetchPhoto(db, 'https://media.licdn.com/a.jpg', lies)).saved, false, 'checked by its bytes, not its label');
  assert.equal(saved.length, 1);
});

test('phone: each new draft is pushed once, with who drafted it and for whom', async (t) => {
  const { db, call } = await setup(t);
  const { person_id: id } = await call('add_person', { name: 'Dana Kim', linkedin: 'https://www.linkedin.com/in/dana-kim-test' });
  await call('ask_approval', { person_id: id, channel: 'linkedin', text: 'Hi Dana, thanks for connecting!', why: 'Accepted, no message yet' });
  const sent = new Map();
  const deliver = async (key, n) => { if (!sent.has(key)) sent.set(key, n); };
  await tickAgentDrafts(db, { deliver });
  await tickAgentDrafts(db, { deliver });
  assert.equal(sent.size, 1);
  const [n] = sent.values();
  assert.equal(n.title, 'Dots drafted a message to Dana Kim');
  assert.match(n.body, /^Accepted, no message yet: Hi Dana/);
  assert.equal(n.url, '/agent-workflow');
  // Old drafts are not pushed when push is switched on later.
  const old = await workflowBoard(db, { now: new Date(Date.now() + 7 * 3_600_000) });
  assert.equal(old.drafts.length, 1);
  const later = new Map();
  await tickAgentDrafts(db, { now: new Date(Date.now() + 7 * 3_600_000), deliver: async (k, v) => later.set(k, v) });
  assert.equal(later.size, 0);
});

test('sameText ignores only spacing', () => {
  assert.ok(sameText('Hi  there\nPriya ', 'Hi there Priya'));
  assert.ok(!sameText('Hi there Priya', 'Hi there, Priya'));
  assert.ok(!sameText('hi there', 'Hi there'));
});

test('decideDraft: an empty edit is refused', async (t) => {
  const { db, call } = await setup(t);
  const { person_id: id } = await call('add_person', { name: 'Sam Whitaker', email: 'sam@harbor.test' });
  const { draft_id } = await call('ask_approval', { person_id: id, channel: 'gmail', text: 'Thanks Sam!', why: 'Thank-you note' });
  await assert.rejects(decideDraft(db, { id: draft_id, action: 'approve', text: '   ' }), /empty/);
  assert.equal((await decideDraft(db, { id: draft_id, action: 'approve', text: 'Thanks Sam!' })).status, 'approved');
  assert.equal((await db.collection('agent_drafts').findOne({ _id: draft_id })).edited, undefined, 'the same text is not an edit');
});

test('approving in the agent\'s chat: recorded with the user\'s words, shown on the page, undoable until sent', async (t) => {
  const { db, call, decide, board } = await setup(t);
  const { person_id: id } = await call('add_person', { name: 'Ravi Menon', email: 'ravi@lumen.test' });
  const { draft_id } = await call('ask_approval', { person_id: id, channel: 'gmail', subject: 'Re: Technical screen', text: 'Hi Ravi, Wednesday at 11 AM works well for me.', why: 'Sent interview times' });
  assert.equal((await call('record_chat_approval', { draft_id, user_words: 'yes send it' }, 'muse')).error, 'not_found', 'only the agent that wrote it');
  assert.equal((await call('record_chat_approval', { draft_id })).error, 'bad_request', 'the user\'s words are required');

  const ok = await call('record_chat_approval', { draft_id, user_words: 'yes, but say Wednesday 11 AM Eastern', text: 'Hi Ravi, Wednesday at 11 AM Eastern works well for me.' });
  assert.equal(ok.status, 'approved');
  assert.equal(ok.approved_via, 'chat');
  assert.equal(ok.text, 'Hi Ravi, Wednesday at 11 AM Eastern works well for me.');
  assert.match(ok.next, /Send exactly/);
  assert.equal((await call('record_chat_approval', { draft_id, user_words: 'yes' })).already, true);

  const b = await board();
  const card = b.drafts.find((d) => d.id === draft_id);
  assert.deepEqual([card.status, card.approvedVia, card.userWords, card.edited], ['approved', 'chat', 'yes, but say Wednesday 11 AM Eastern', true]);
  assert.match(b.activity[0].text, /recorded your OK from chat for Ravi: "yes, but say/);
  assert.equal(b.activity[0].agent, 'dots');

  // You can still take it back on the page until it is sent; then it waits again, chat approval gone.
  assert.equal((await decide({ id: draft_id, action: 'undo' })).status, 'pending');
  const undone = await db.collection('agent_drafts').findOne({ _id: draft_id });
  assert.equal(undone.approvedVia, undefined);
  assert.equal(undone.finalText, undefined);
  assert.equal((await call('mark_sent', { draft_id, sent_text: 'Hi Ravi, Wednesday at 11 AM Eastern works well for me.' })).error, 'not_approved');

  await call('record_chat_approval', { draft_id, user_words: 'ok go' });
  assert.equal((await call('mark_sent', { draft_id, sent_text: 'Hi Ravi, Wednesday at 11 AM works well for me.' })).status, 'sent');
  assert.equal((await call('record_chat_approval', { draft_id, user_words: 'yes' })).error, 'not_pending', 'a sent draft is not approved again');
  // The call log keeps no words.
  assert.ok(!JSON.stringify(await db.collection('agent_calls').find({}).toArray()).includes('Eastern'));

  // A skipped draft can't be approved from chat.
  const { draft_id: d2 } = await call('ask_approval', { person_id: id, channel: 'gmail', text: 'Hi again', why: 'Test it' });
  await decide({ id: d2, action: 'skip' });
  assert.equal((await call('record_chat_approval', { draft_id: d2, user_words: 'send it' })).error, 'not_pending');
});

