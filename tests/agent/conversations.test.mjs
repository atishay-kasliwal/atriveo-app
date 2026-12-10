import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { MongoClient } from 'mongodb';
import { FLOWS, INSTRUCTIONS, MCP_PATH, handleAgentMcp, parseAgentKeys } from '../../scripts/agent-mcp.mjs';
import { CONVERSATIONS } from '../../scripts/agent-conversations.mjs';
import { handleAgentWorkflow } from '../../scripts/agent-workflow.mjs';

// Agent conversations (docs/agent-conversations.md): every conversation Dots and Muse have is kept word for word with a
// summary and linked to what it is about. End to end over the MCP door against an in-memory Mongo. Every person is invented.
const requireEngine = createRequire(path.join(process.env.PLAYATRIVEO_DIR || path.join(os.homedir(), 'playatriveo'), 'package.json'));
const { MongoMemoryServer } = requireEngine('mongodb-memory-server');

const GENERAL = { 'software-engineer': { title: 'Software Engineer', folder: 'Software Engineer' } };
const KEYS = { dots: 'dots-test-key', muse: 'muse-test-key' };
const sha = (s) => createHash('sha256').update(s).digest('hex');
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1]);
const JOB = 'https://jobs.northwind.test/backend-engineer';
const THREAD = 'https://www.linkedin.com/messaging/thread/2-test-priya/';

async function setup(t) {
  const outRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-cv-'));
  fs.mkdirSync(path.join(outRoot, 'general', 'Software Engineer'), { recursive: true });
  fs.writeFileSync(path.join(outRoot, 'general', 'Software Engineer', 'Atishay Kasliwal.pdf'), '%PDF-1.4\n%%EOF\n');
  const mongo = await MongoMemoryServer.create();
  const client = await MongoClient.connect(mongo.getUri());
  const db = client.db('t');
  const deps = {
    keys: parseAgentKeys(Object.entries(KEYS).map(([n, k]) => `${n}:${sha(k)}`).join(',')), outRoot, generalResumes: GENERAL, pastedCollection: 'builder_resumes',
    withDb: (fn) => fn(db), linkSecret: 'x', publicUrl: null, buildCap: 25,
    fetchImpl: async () => new Response(JPEG, { headers: { 'Content-Type': 'image/jpeg' } }),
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
  await db.collection('jobs').insertOne({ job_url: JOB, title: 'Backend Engineer', company: 'Northwind Labs' });
  const priya = (await call('add_person', { name: 'Priya Raman', role: 'Senior Recruiter', company: 'Northwind Labs', linkedin: 'https://www.linkedin.com/in/priya-raman-test/' })).person_id;
  const sam = (await call('add_person', { name: 'Sam Ortiz', role: 'Engineering Manager', company: 'Globex' })).person_id;
  const get = async (p) => { const r = await fetch(base + p); return { status: r.status, ...(await r.json()) }; };
  return { db, call, get, priya, sam };
}

const CHAT = [
  { from: 'user', text: 'Can you reply to Priya Raman with my SWE resume?', at: '2026-12-10T09:00:00-05:00' },
  { from: 'dots', text: 'Drafted it. Approve on Atriveo or tell me here.', at: '2026-12-10T09:01:00-05:00' },
];

test('a chat with the user: saved word for word, saved again only adds what is new, and the call log keeps no words', async (t) => {
  const { db, call, priya } = await setup(t);

  const first = await call('save_conversation', { with: 'user', channel: 'chat', title: 'Reply to Priya with the SWE resume', summary: 'User asked to send Priya the SWE resume; draft written.', messages: CHAT, tracks: ['software-engineer'] });
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.created, true);
  assert.equal(first.added_messages, 2);
  assert.match(first.conversation_id, /^cv_[a-f0-9]{16}$/);
  assert.deepEqual(first.links.people.map((p) => [p.person_id, p.name, p.how]), [[priya, 'Priya Raman', 'named']], 'a Network person named in full is linked');
  assert.deepEqual(first.links.companies, ['Northwind Labs'], 'and their company');
  assert.deepEqual(first.links.resumes, [{ track: 'software-engineer' }]);

  // The whole chat again plus one new message, and a newer summary.
  const more = [...CHAT, { from: 'user', text: 'yes send it', at: '2026-12-10T09:03:00-05:00' }];
  const again = await call('save_conversation', { with: 'user', channel: 'chat', conversation_id: first.conversation_id, summary: 'User approved the reply to Priya in chat.', messages: more });
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.equal(again.created, false);
  assert.equal(again.added_messages, 1);
  assert.equal(again.skipped_messages, 2);
  assert.equal(again.message_count, 3);

  const doc = await db.collection(CONVERSATIONS).findOne({ _id: first.conversation_id });
  assert.deepEqual(doc.messages.map((m) => [m.role, m.text]), [['user', CHAT[0].text], ['agent', CHAT[1].text], ['user', 'yes send it']]);
  assert.equal(doc.summary, 'User approved the reply to Priya in chat.', 'the newest summary replaces the old one');
  assert.equal(doc.title, 'Reply to Priya with the SWE resume', 'the title stays when none is sent');
  assert.equal(doc.startedAt, '2026-12-10T14:00:00.000Z');
  assert.equal(doc.lastAt, '2026-12-10T14:03:00.000Z');

  // The same chat without times is still the same messages.
  const noTimes = await call('save_conversation', { with: 'user', channel: 'chat', conversation_id: first.conversation_id, summary: 'Same.', messages: more.map(({ from, text }) => ({ from, text })) });
  assert.equal(noTimes.added_messages, 0);

  const logged = await db.collection('agent_calls').find({ tool: 'save_conversation' }).toArray();
  assert.equal(logged.length, 3);
  const raw = JSON.stringify(logged);
  for (const words of ['Priya Raman with my SWE', 'yes send it', 'User approved']) assert.ok(!raw.includes(words), `the call log never keeps "${words}"`);
  assert.equal(logged[1].args.messageCount, 3);
  assert.ok(logged[1].args.messageChars > 50);
});

test('a thread with someone else: one record when both agents save it, linked to the sender, the draft, its job and company', async (t) => {
  const { db, call, priya } = await setup(t);
  await db.collection('agent_drafts').insertOne({ _id: 'dr_0123456789abcdef', agent: 'dots', personId: priya, channel: 'linkedin', text: 'x', status: 'sent', company: 'Northwind Labs', job: { url: JOB, title: 'Backend Engineer', company: 'Northwind Labs' }, createdAt: '2026-12-10T14:00:00.000Z' });

  const thread = [
    { from: 'Priya Raman', text: 'Hi! Could you send me your latest resume?', at: '2026-12-10T08:00:00-05:00' },
    { from: 'user', text: 'Hi Priya, attached. Free Tuesday afternoon.', at: '2026-12-10T10:00:00-05:00' },
  ];
  const dots = await call('save_conversation', { with: 'others', channel: 'linkedin', conversation_key: THREAD, title: 'Priya Raman (Northwind Labs) asks for a resume', summary: 'Priya asked for a resume; sent the SWE one.', messages: thread, draft_ids: ['dr_0123456789abcdef'], person_ids: ['nobody-here'] });
  assert.equal(dots.ok, true, JSON.stringify(dots));
  assert.deepEqual(dots.links.people.map((p) => [p.person_id, p.how]), [[priya, 'draft']]);
  assert.deepEqual(dots.links.jobs, [{ job_url: JOB, title: 'Backend Engineer', company: 'Northwind Labs' }]);
  assert.deepEqual(dots.links.companies, ['Northwind Labs']);
  assert.deepEqual(dots.links.draft_ids, ['dr_0123456789abcdef']);
  assert.deepEqual(dots.ignored, [{ person_id: 'nobody-here', why: 'no such person in the Network' }], 'an unknown link is reported, the conversation is still saved');

  // Muse reads the same thread later, with her reply, and saves it under the same key.
  const muse = await call('save_conversation', { with: 'others', channel: 'linkedin', conversation_key: THREAD, summary: 'Priya offered Tuesday 2 PM.', messages: [...thread, { from: 'Priya Raman', text: 'Tuesday 2 PM works!', at: '2026-12-10T11:00:00-05:00' }] }, 'muse');
  assert.equal(muse.ok, true, JSON.stringify(muse));
  assert.equal(muse.conversation_id, dots.conversation_id, 'one thread, one record');
  assert.equal(muse.added_messages, 1);
  const doc = await db.collection(CONVERSATIONS).findOne({ _id: dots.conversation_id });
  assert.deepEqual(doc.agents, ['dots', 'muse']);
  assert.deepEqual(doc.messages.map((m) => m.role), ['them', 'user', 'them']);
  assert.equal(await db.collection(CONVERSATIONS).countDocuments(), 1);

  // A thread's sender is linked by name even without a draft.
  const other = await call('save_conversation', { with: 'others', channel: 'gmail', conversation_key: 'gmail:thread-sam', title: 'Sam about the Globex team', summary: 'Sam wrote first.', messages: [{ from: 'Sam Ortiz', text: 'Saw your application, want to chat?' }] });
  assert.equal(other.links.people[0].how, 'from');
  assert.deepEqual(other.links.companies, ['Globex']);
});

test('finding conversations: by person, job, company, words, kind and agent; one conversation word for word', async (t) => {
  const { call, priya, sam } = await setup(t);
  const chat = await call('save_conversation', { with: 'user', channel: 'chat', title: 'Reply to Priya', summary: 'Sent Priya the resume.', messages: CHAT, person_ids: [priya], job_urls: [JOB] });
  const thread = await call('save_conversation', { with: 'others', channel: 'gmail', conversation_key: 'gmail:sam-1', title: 'Sam at Globex', summary: 'Sam wants a call about the platform team.', messages: [{ from: 'Sam Ortiz', text: 'Can we talk about the platform team?' }], person_ids: [sam] }, 'muse');

  const ids = (r) => r.conversations.map((c) => c.conversation_id).sort();
  assert.deepEqual(ids(await call('find_conversations', { person_id: priya })), [chat.conversation_id]);
  assert.deepEqual(ids(await call('find_conversations', { job_url: JOB })), [chat.conversation_id]);
  assert.deepEqual(ids(await call('find_conversations', { company: 'globex' })), [thread.conversation_id], 'company names match loosely');
  assert.deepEqual(ids(await call('find_conversations', { query: 'PLATFORM team' })), [thread.conversation_id], 'words in a message, case ignored');
  assert.deepEqual(ids(await call('find_conversations', { with: 'user' })), [chat.conversation_id]);
  assert.deepEqual(ids(await call('find_conversations', { agent: 'muse' })), [thread.conversation_id]);
  assert.deepEqual(ids(await call('find_conversations', {})), [chat.conversation_id, thread.conversation_id].sort());
  const none = await call('find_conversations', { query: 'nothing like this' });
  assert.deepEqual(none.conversations, []);
  assert.match(none.next, /Nothing saved/);

  // Muse reads Dots's chat (shared memory), word for word ...
  const one = await call('find_conversations', { conversation_id: chat.conversation_id }, 'muse');
  assert.equal(one.ok, true);
  assert.deepEqual(one.messages.map((m) => m.text), CHAT.map((m) => m.text));
  assert.equal(one.earlier_messages, 0);
  assert.equal(one.links.people[0].name, 'Priya Raman');
  // ... but can't add to it: a chat with the user belongs to the agent it was with.
  const add = await call('save_conversation', { with: 'user', channel: 'chat', conversation_id: chat.conversation_id, summary: 'x', messages: [] }, 'muse');
  assert.equal(add.ok, false);
  assert.equal(add.error, 'not_found');
});

test('mistakes: wrong kind for the channel, not a list, a message without text, no title the first time, a bad time', async (t) => {
  const { call, db } = await setup(t);
  const base = { with: 'user', channel: 'chat', title: 'T', summary: 'S', messages: CHAT };
  const cases = [
    [{ ...base, channel: 'gmail' }, /channel chat/],
    [{ ...base, with: 'others' }, /not chat/],
    [{ ...base, messages: 'hello' }, /"messages" must be a list/],
    [{ ...base, messages: [{ from: 'user' }] }, /messages\[0\]: "text" is required/],
    [{ ...base, messages: [{ from: 'user', text: 'hi', mood: 'x' }] }, /messages\[0\]: unknown argument "mood"/],
    [{ ...base, tracks: ['astronaut'] }, /tracks\[0\]/],
    [{ ...base, title: undefined }, /needs a title/],
    [{ ...base, summary: '' }, /"summary" is required/],
  ];
  for (const [args, re] of cases) {
    const r = await call('save_conversation', args);
    assert.equal(r.ok, false, JSON.stringify(args));
    assert.equal(r.error, 'bad_request');
    assert.match(r.message, re);
  }
  assert.equal(await db.collection(CONVERSATIONS).countDocuments(), 0, 'nothing half-saved');

  const r = await call('save_conversation', { ...base, messages: [{ from: 'user', text: 'hi', at: 'yesterday-ish' }] });
  assert.equal(r.ok, true);
  assert.match(r.warnings[0], /not a date and time/);
  assert.equal((await db.collection(CONVERSATIONS).findOne({ _id: r.conversation_id })).messages[0].at, null);
});

test('reminders: an agent at work that has not saved a conversation lately is told to, in the tool result', async (t) => {
  const { call, priya } = await setup(t);
  const draft = await call('ask_approval', { person_id: priya, channel: 'linkedin', text: 'Hi Priya, resume attached.', why: 'Asked for your resume' });
  assert.equal(draft.ok, true, JSON.stringify(draft));
  assert.match(draft.save_conversation, /save_conversation/);
  assert.equal((await call('find_person', { query: 'priya' })).save_conversation, undefined, 'only tools that change something remind');

  await call('save_conversation', { with: 'user', channel: 'chat', title: 'Reply to Priya', summary: 'Drafted.', messages: CHAT });
  const later = await call('ask_approval', { person_id: priya, channel: 'linkedin', text: 'Hi Priya, my resume is attached.', why: 'Asked for your resume' });
  assert.equal(later.save_conversation, undefined, 'saved within the last 2 hours: no reminder');
  const museDraft = await call('log_event', { person_id: priya, channel: 'linkedin', kind: 'note', text: 'Muse checked in.' }, 'muse');
  assert.match(museDraft.save_conversation, /save_conversation/, 'each agent is reminded about its own saves');
});

test('every flow tells agents to save the conversation, and so do the instructions', () => {
  assert.match(INSTRUCTIONS, /save_conversation/);
  for (const [name, f] of Object.entries(FLOWS)) {
    if (name === 'save_conversations') continue;
    assert.match(f.steps.at(-1), /^Last: save_conversation/, name);
  }
  assert.ok(FLOWS.save_conversations.steps.some((s) => /find_conversations/.test(s)));
});

test('the Agents page: latest conversations, people this week, saving per agent, the list, one conversation and a person\'s conversations', async (t) => {
  const { db, call, get, priya, sam } = await setup(t);
  await db.collection('agent_drafts').insertOne({ _id: 'dr_00000000000000aa', agent: 'dots', personId: priya, channel: 'linkedin', text: 'Perfect, Tuesday 2 PM it is.', why: 'Offered a call time', status: 'pending', createdAt: new Date().toISOString() });
  const thread = await call('save_conversation', { with: 'others', channel: 'linkedin', conversation_key: THREAD, title: 'Priya Raman (Northwind Labs) asks for a resume', summary: 'Sent the SWE resume; she offered Tuesday 2 PM.', messages: [{ from: 'Priya Raman', text: 'Tuesday 2 PM works!' }], draft_ids: ['dr_00000000000000aa'], job_urls: [JOB], tracks: ['software-engineer'] });
  const chat = await call('save_conversation', { with: 'user', channel: 'chat', title: 'Reply to Priya', summary: 'You approved the reply in chat.', messages: CHAT });
  await call('find_person', { query: 'sam' }, 'muse'); // Muse works but saves nothing

  const board = await get('/agent-workflow');
  assert.equal(board.ok, true, JSON.stringify(board));
  assert.equal(board.conversations.week, 2);
  assert.deepEqual(board.conversations.recent.map((c) => c.id).sort(), [thread.conversation_id, chat.conversation_id].sort());
  const row = board.conversations.recent.find((c) => c.id === thread.conversation_id);
  assert.deepEqual(row.people.map((p) => [p.name, p.initials]), [['Priya Raman', 'PR']]);
  assert.deepEqual(row.companies, ['Northwind Labs']);
  assert.equal(row.messageCount, 1);
  assert.equal(board.peopleWeek[0].person.name, 'Priya Raman');
  assert.equal(board.peopleWeek[0].conversations, 2, 'the thread and the chat that names her');
  assert.equal(board.peopleWeek[0].drafts, 1);
  const dots = board.saving.find((s) => s.agent === 'dots'), muse = board.saving.find((s) => s.agent === 'muse');
  assert.equal(dots.savedToday, 2);
  assert.ok(dots.callsToday >= 2);
  assert.equal(dots.reminded, false);
  assert.equal(muse.savedToday, 0);
  assert.equal(muse.reminded, true, 'working for the last 2 hours without saving');

  const ids = (r) => r.conversations.map((c) => c.id).sort();
  assert.deepEqual(ids(await get('/agent-workflow/conversations?with=user')), [chat.conversation_id]);
  assert.deepEqual(ids(await get('/agent-workflow/conversations?q=northwind')), [thread.conversation_id, chat.conversation_id].sort(), 'a linked company counts as words (the chat names Priya, of Northwind)');
  assert.deepEqual(ids(await get('/agent-workflow/conversations?q=tuesday%202')), [thread.conversation_id], 'words in a message');
  assert.deepEqual(ids(await get(`/agent-workflow/conversations?person=${priya}`)), [thread.conversation_id, chat.conversation_id].sort());
  assert.deepEqual(ids(await get(`/agent-workflow/conversations?person=${sam}`)), []);

  const one = await get(`/agent-workflow/conversation?id=${thread.conversation_id}`);
  assert.equal(one.ok, true);
  const c = one.conversation;
  assert.deepEqual(c.messages.map((m) => [m.from, m.role, m.text]), [['Priya Raman', 'them', 'Tuesday 2 PM works!']]);
  assert.deepEqual(c.links.people.map((p) => p.name), ['Priya Raman']);
  assert.deepEqual(c.links.jobs, [{ url: JOB, title: 'Backend Engineer', company: 'Northwind Labs' }]);
  assert.deepEqual(c.links.resumes, [{ label: 'Software Engineer resume' }]);
  assert.deepEqual(c.links.drafts.map((d) => [d.id, d.status, d.text]), [['dr_00000000000000aa', 'pending', 'Perfect, Tuesday 2 PM it is.']]);
  assert.deepEqual(c.also.map((x) => x.id), [chat.conversation_id], 'other conversations about the same people');

  const gone = await get('/agent-workflow/conversation?id=cv_0000000000000000');
  assert.equal(gone.status, 400);
  assert.match(gone.error, /gone/);

  const hist = await get(`/agent-workflow/person?id=${priya}`);
  assert.deepEqual(hist.conversations.map((x) => x.id).sort(), [thread.conversation_id, chat.conversation_id].sort());
});
