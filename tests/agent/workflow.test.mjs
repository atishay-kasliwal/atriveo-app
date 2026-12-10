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
import { COMPANY_WEEK_LIMIT, UNDO_SECONDS, decideDraft, fetchPhoto, handleAgentWorkflow, personHistory, sameText, sendApprovedEmails, tickAgentDrafts, workflowBoard } from '../../scripts/agent-workflow.mjs';

// Agent workflow (docs/agent-workflow.md): agents keep the record of conversations and draft messages; nothing is sent
// until the user approves, and only the approved text. End to end over the MCP door and the console routes, against an
// in-memory Mongo. Every person here is invented.
const requireEngine = createRequire(path.join(process.env.PLAYATRIVEO_DIR || path.join(os.homedir(), 'playatriveo'), 'package.json'));
const { MongoMemoryServer } = requireEngine('mongodb-memory-server');

const GENERAL = { 'software-engineer': { title: 'Software Engineer', folder: 'Software Engineer' }, 'data-analytics': { title: 'Data Analyst', folder: 'Data Analyst' } };
const KEYS = { dots: 'dots-test-key', muse: 'muse-test-key' };
const sha = (s) => createHash('sha256').update(s).digest('hex');
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1]);

async function setup(t, extra = {}) {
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
    ...extra,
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
  const history = async (id) => (await fetch(`${base}/agent-workflow/person?id=${encodeURIComponent(id)}`)).json();
  return { db, call, decide, board, history, fetched, outRoot, deps };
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

  const second = (await call('ask_approval', { person_id: id, channel: 'gmail', subject: 'Following up', text: 'Hi Marcus, a shorter note.', why: 'Follow-up due, 8 days' }, 'muse'));
  assert.deepEqual(second.replaced, [first]);
  assert.equal((await call('check_approval', { draft_id: first }, 'muse')).status, 'replaced');
  assert.match((await decide({ id: first, action: 'approve' })).error, /newer draft/);
  assert.equal((await call('ask_approval', { person_id: id, channel: 'linkedin', subject: 'x', text: 'Hi', why: 'Test it' }, 'muse')).error, 'bad_request');
  assert.equal((await call('ask_approval', { person_id: 'nobody', channel: 'gmail', text: 'Hi', why: 'Test it' }, 'muse')).error, 'not_found');
  assert.equal((await call('ask_approval', { person_id: id, channel: 'gmail', subject: 'Hi', text: 'Hi', why: 'Test it', track: 'data-analytics' }, 'muse')).error, 'missing', 'a missing resume file stops the draft');
  assert.equal((await call('ask_approval', { person_id: id, channel: 'gmail', text: 'Hi Marcus', why: 'Test it' }, 'muse')).error, 'bad_request', 'a first email needs a subject');
  assert.equal((await decide({ id: 'dr_nope', action: 'approve' })).status, 400);
  assert.equal((await decide({ id: second.draft_id, action: 'delete' })).status, 400);

  // No daily limit (the user's choice): 60 drafts in a day, and the next one still goes through.
  const now = new Date().toISOString();
  await db.collection('agent_drafts').insertMany(Array.from({ length: 60 }, (_, i) => ({ _id: `dr_cap${String(i).padStart(13, '0')}`, agent: 'muse', personId: id, status: 'skipped', createdAt: now })));
  const again = await call('ask_approval', { person_id: id, channel: 'gmail', subject: 'Hi', text: 'Hi Marcus', why: 'Test it' }, 'muse');
  assert.equal(again.status, 'pending');
  // The same draft asked for again (an agent retrying) is the one already waiting, not a new one.
  const retry = await call('ask_approval', { person_id: id, channel: 'gmail', subject: 'Hi', text: 'Hi  Marcus', why: 'Test it' }, 'muse');
  assert.equal(retry.draft_id, again.draft_id); assert.equal(retry.already, true);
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
  assert.equal(n.title, 'Dots drafted a first message to Dana Kim', 'nobody wrote to Dana before');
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
  const { draft_id } = await call('ask_approval', { person_id: id, channel: 'gmail', subject: 'Thank you', text: 'Thanks Sam!', why: 'Thank-you note' });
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


// ─── First messages (send messages flow) ─────────────────────────────────────

const PDF_BYTES = Buffer.from('%PDF-1.4\njob resume\n%%EOF\n');
const JOB = 'https://jobs.test/northwind/backend-engineer';
/** A fake Gmail: connected unless told otherwise; records what it sends; answers with `state`. */
function fakeMail({ connected = true, state = 'sent' } = {}) {
  const sent = [];
  return { sent, status: async () => ({ connected, from: 'me@example.test', fromName: 'Test User' }), send: async (email) => { sent.push(email); return state === 'sent' ? { state, messageId: `m${sent.length}` } : { state, error: state === 'failed' ? 'Gmail refused it (400: bad)' : 'No answer from Gmail' }; } };
}
async function seedApplied(db, { url = JOB, title = 'Backend Engineer', company = 'Northwind Labs', daysAgo = 1, built = true } = {}) {
  const at = new Date(Date.now() - daysAgo * 86_400_000).toISOString();
  await db.collection('jobs').insertOne({ job_url: url, title, company, run_at: new Date(at), ...(built ? { resume: { status: 'success', pdf_path: '/x.pdf' } } : {}) });
  await db.collection('applications').insertOne({ status: 'APPLIED', title, company, jobUrls: [url], lifecycle: { appliedAt: at } });
}

test('first messages: who to write to, then a first email with the job\'s resume that Atriveo sends after the undo window', async (t) => {
  const mail = fakeMail();
  const { db, call, decide, board, deps } = await setup(t, { mail, jobResume: async () => PDF_BYTES });
  await seedApplied(db);
  const { person_id: priya } = await call('add_person', { ...PRIYA, email: 'priya@northwind.test' });

  const due = await call('list_first_messages_due', {});
  assert.equal(due.jobs.length, 1);
  const [job] = due.jobs;
  assert.equal(job.title, 'Backend Engineer'); assert.equal(job.company, 'Northwind Labs'); assert.equal(job.job_url, JOB);
  assert.match(job.job_resume, /^built/); assert.equal(job.people_written_this_week, 0); assert.equal(job.limit, COMPANY_WEEK_LIMIT);
  assert.deepEqual(job.people_you_know_there.map((p) => [p.name, p.in_touch]), [['Priya Raman', false]]);
  assert.ok(due.new_people.some((p) => p.person_id === priya), 'Priya was just added and nobody wrote to her');

  const text = 'Hi Priya, I applied for the Backend Engineer role at Northwind Labs yesterday. My resume for it is attached. Would you be open to a short call?';
  assert.equal((await call('ask_approval', { person_id: priya, channel: 'gmail', subject: 'Backend Engineer', text: `${text} (sent via Atriveo)`, why: 'Recruiter on the posting', first_message: true, job_url: JOB })).error, 'mentions_atriveo');
  assert.equal((await call('ask_approval', { person_id: priya, channel: 'gmail', subject: 'Backend Engineer', text, why: 'Recruiter on the posting', first_message: true, job_url: JOB, job_resume: true, send_by: 'agent' })).error, 'bad_request', 'only Atriveo sends a job resume');
  const asked = await call('ask_approval', { person_id: priya, channel: 'gmail', subject: 'Backend Engineer application', text, why: 'Recruiter on the posting', first_message: true, job_url: JOB, job_resume: true });
  assert.equal(asked.status, 'pending'); assert.equal(asked.kind, 'first'); assert.equal(asked.form, 'email'); assert.equal(asked.send_by, 'atriveo');
  assert.deepEqual(asked.company_week, { used: 1, limit: COMPANY_WEEK_LIMIT });
  assert.match(asked.next, /never send it yourself/);

  // The page: a first message, the job strip, Atriveo sends it.
  let card = (await board()).drafts.find((d) => d.id === asked.draft_id);
  assert.equal(card.kind, 'first'); assert.equal(card.form, 'email'); assert.equal(card.sendBy, 'atriveo'); assert.equal(card.charLimit, null);
  assert.equal(card.job.title, 'Backend Engineer'); assert.equal(card.job.company, 'Northwind Labs'); assert.ok(card.job.appliedAt);
  assert.deepEqual(card.job.companyWeek, { used: 1, limit: COMPANY_WEEK_LIMIT });
  assert.equal(card.attach.label, 'Resume for Backend Engineer · Northwind Labs');
  assert.deepEqual((await board()).gmail, { connected: true, from: 'me@example.test' });

  // Approve on the page: nothing goes before the undo window; Undo works inside it.
  const t0 = Date.now();
  assert.equal((await decide({ id: asked.draft_id, action: 'approve', sendBy: 'atriveo' })).status, 'approved');
  card = (await board()).drafts.find((d) => d.id === asked.draft_id);
  assert.ok(Date.parse(card.sendingUntil) >= t0 + (UNDO_SECONDS - 2) * 1000, 'sends a minute after the tap');
  assert.deepEqual((await call('check_approval', {})).approved, [], 'the agent is never told to send an email Atriveo sends');
  assert.match((await call('check_approval', { draft_id: asked.draft_id })).next, /do NOT send it yourself/);
  assert.equal((await call('mark_sent', { draft_id: asked.draft_id, sent_text: text })).error, 'atriveo_sends');
  await sendApprovedEmails(db, { now: new Date(), deps });
  assert.equal(mail.sent.length, 0, 'still inside the undo window');
  assert.equal((await decide({ id: asked.draft_id, action: 'undo' })).status, 'pending');
  assert.equal((await decide({ id: asked.draft_id, action: 'approve', sendBy: 'atriveo' })).status, 'approved');

  // After the window: sent once, even with two senders at the same moment.
  const later = new Date(Date.now() + (UNDO_SECONDS + 5) * 1000);
  await Promise.all([sendApprovedEmails(db, { now: later, deps }), sendApprovedEmails(db, { now: later, deps })]);
  assert.equal(mail.sent.length, 1, 'never twice');
  const [email] = mail.sent;
  assert.equal(email.to, 'priya@northwind.test'); assert.equal(email.from, 'me@example.test'); assert.equal(email.subject, 'Backend Engineer application');
  assert.equal(email.body, text); assert.equal(email.attachment.fileName, 'Atishay Kasliwal.pdf'); assert.ok(email.attachment.bytes.equals(PDF_BYTES));
  const d = await db.collection('agent_drafts').findOne({ _id: asked.draft_id });
  assert.equal(d.status, 'sent'); assert.equal(d.sentBy, 'atriveo'); assert.equal(d.messageId, 'm1');
  const p = await db.collection('network_people').findOne({ _id: priya });
  assert.equal(p.history.at(-1).type, 'email'); assert.equal(p.history.at(-1).text, text);
  assert.match((await decide({ id: asked.draft_id, action: 'undo' })).error, /already sent/);
  const b = await board();
  assert.ok(b.waiting.some((w) => w.person.id === priya && w.channel === 'gmail'), 'Priya now waits for a reply');
  assert.ok(b.activity.some((e) => e.agent === 'atriveo' && /sent your approved email to Priya from your Gmail/.test(e.text)));

  // Now in touch: another "first" message is refused and pointed at follow-ups.
  assert.equal((await call('ask_approval', { person_id: priya, channel: 'gmail', subject: 'Hi', text: 'Hi again', why: 'Test it', first_message: true })).error, 'already_in_touch');
});

test('first messages: LinkedIn invite notes (200 characters), and the first message can still follow an invite', async (t) => {
  const { db, call, decide, board } = await setup(t);
  await seedApplied(db, { url: 'https://jobs.test/cobalt/platform', title: 'Software Engineer, Platform', company: 'Cobalt Health' });
  const { person_id: lena } = await call('add_person', { name: 'Lena Ortiz', role: 'Staff Engineer', company: 'Cobalt Health', linkedin: 'https://www.linkedin.com/in/lena-ortiz-test/' });
  const long = 'x'.repeat(201);
  assert.equal((await call('ask_approval', { person_id: lena, channel: 'linkedin', form: 'invite', text: long, why: 'On the team', first_message: true })).error, 'too_long');
  assert.equal((await call('ask_approval', { person_id: lena, channel: 'gmail', form: 'invite', text: 'Hi', why: 'On the team' })).error, 'bad_request', 'an invite is LinkedIn');
  assert.equal((await call('ask_approval', { person_id: lena, channel: 'linkedin', text: 'Hi', why: 'On the team', job_url: 'https://jobs.test/unknown' })).error, 'not_found');
  assert.equal((await call('ask_approval', { person_id: lena, channel: 'linkedin', text: 'Hi', why: 'On the team', job_url: 'https://jobs.test/cobalt/platform', job_resume: true })).error, 'bad_request', 'no resume on LinkedIn');
  const note = 'Hi Lena, I just applied for the Platform SWE role on your team at Cobalt Health and would love to connect.';
  const asked = await call('ask_approval', { person_id: lena, channel: 'linkedin', form: 'invite', text: note, why: 'On the team you applied to', first_message: true, job_url: 'https://jobs.test/cobalt/platform' });
  assert.equal(asked.form, 'invite'); assert.equal(asked.send_by, 'agent');
  const card = (await board()).drafts.find((d) => d.id === asked.draft_id);
  assert.equal(card.charLimit, 200); assert.equal(card.form, 'invite');
  assert.match((await decide({ id: asked.draft_id, action: 'approve', text: `${note} ${'y'.repeat(120)}` })).error, /Too long/);
  assert.match((await decide({ id: asked.draft_id, action: 'approve', text: `${note} Atriveo` })).error, /mentions Atriveo/);
  assert.equal((await decide({ id: asked.draft_id, action: 'approve', sendBy: 'atriveo' })).status, 'approved', 'sendBy means nothing on LinkedIn');
  assert.equal((await call('check_approval', {})).approved.length, 1, 'the agent sends LinkedIn itself');
  assert.equal((await call('mark_sent', { draft_id: asked.draft_id, sent_text: note })).status, 'sent');
  const p = await db.collection('network_people').findOne({ _id: lena });
  assert.equal(p.history.at(-1).text, `LinkedIn invite note: ${note}`);
  // She accepts; the first real message is still a first message.
  await call('log_event', { person_id: lena, kind: 'connection_accepted', channel: 'linkedin' });
  const next = await call('ask_approval', { person_id: lena, channel: 'linkedin', text: 'Thanks for connecting, Lena!', why: 'Accepted, no message yet', first_message: true, job_url: 'https://jobs.test/cobalt/platform' });
  assert.equal(next.kind, 'first');
  // An invite sent with no note is logged, not a message.
  assert.equal((await call('log_event', { person_id: lena, kind: 'invite_sent', channel: 'linkedin' })).logged, true);
});

test('first messages: at most 20 people per company in 7 days; an email needs their address', async (t) => {
  const { db, call } = await setup(t);
  const now = Date.now();
  await db.collection('agent_drafts').insertMany(Array.from({ length: COMPANY_WEEK_LIMIT }, (_, i) => ({ _id: `dr_cmp${String(i).padStart(13, '0')}`, agent: 'dots', personId: `p${i}`, kind: 'first', company: 'Brightline AI', status: i % 2 ? 'sent' : 'pending', createdAt: new Date(now - i * 3_600_000).toISOString() })));
  const { person_id: marcus } = await call('add_person', { name: 'Marcus Hale', role: 'Engineering Manager', company: 'Brightline AI', linkedin: 'https://www.linkedin.com/in/marcus-hale-test/' });
  const capped = await call('ask_approval', { person_id: marcus, channel: 'linkedin', text: 'Hi Marcus', why: 'Hiring manager', first_message: true });
  assert.equal(capped.error, 'company_limit'); assert.match(capped.message, /20 people at Brightline AI/);
  // One of them was 8 days ago: then there is room again.
  await db.collection('agent_drafts').updateOne({ _id: 'dr_cmp0000000000000' }, { $set: { createdAt: new Date(now - 8 * 86_400_000).toISOString() } });
  assert.equal((await call('ask_approval', { person_id: marcus, channel: 'linkedin', text: 'Hi Marcus', why: 'Hiring manager', first_message: true })).status, 'pending');
  // "Brightline" and "Brightline AI, Inc." are the same company.
  const { person_id: other } = await call('add_person', { name: 'Ari Stone', company: 'Brightline AI, Inc.', linkedin: 'https://www.linkedin.com/in/ari-stone-test/' });
  assert.equal((await call('ask_approval', { person_id: other, channel: 'linkedin', text: 'Hi Ari', why: 'Team member', first_message: true })).error, 'company_limit');
  const { person_id: noEmail } = await call('add_person', { name: 'Kai Doe', company: 'Elsewhere Co' });
  assert.equal((await call('ask_approval', { person_id: noEmail, channel: 'gmail', subject: 'Hi', text: 'Hi Kai', why: 'Referral ask', first_message: true })).error, 'no_email');
});

test('Atriveo sending: Gmail not connected, refused (the agent sends it instead) and unconfirmed (never sent again)', async (t) => {
  const off = await setup(t, { mail: fakeMail({ connected: false }), jobResume: async () => PDF_BYTES });
  await seedApplied(off.db);
  const { person_id: sam } = await off.call('add_person', { name: 'Sam Whitaker', company: 'Northwind Labs', email: 'sam@northwind.test' });
  assert.equal((await off.call('ask_approval', { person_id: sam, channel: 'gmail', subject: 'Hi', text: 'Hi Sam', why: 'Recruiter', first_message: true, job_url: JOB, job_resume: true })).error, 'gmail_not_connected');
  const plain = await off.call('ask_approval', { person_id: sam, channel: 'gmail', subject: 'Hi', text: 'Hi Sam', why: 'Recruiter', first_message: true });
  assert.equal(plain.send_by, 'agent', 'Gmail is off: the agent sends it');
  assert.match((await off.decide({ id: plain.draft_id, action: 'approve', sendBy: 'atriveo' })).error, /Gmail isn't connected/);
  assert.equal((await off.decide({ id: plain.draft_id, action: 'approve', sendBy: 'agent' })).status, 'approved');

  const refused = fakeMail({ state: 'failed' });
  const r = await setup(t, { mail: refused });
  const { person_id: theo } = await r.call('add_person', { name: 'Theo Brandt', email: 'theo@meridian.test' });
  // Gmail is connected, but the agent sends approved emails unless Atriveo is asked to (Dec 10).
  assert.equal((await r.call('ask_approval', { person_id: theo, channel: 'gmail', subject: 'Hello', text: 'Hi Theo', why: 'Recruiter', first_message: true })).send_by, 'agent', 'the agent sends by default');
  const a = await r.call('ask_approval', { person_id: theo, channel: 'gmail', subject: 'Hello', text: 'Hi Theo!', why: 'Recruiter', first_message: true, send_by: 'atriveo' });
  assert.equal(a.send_by, 'atriveo');
  await r.decide({ id: a.draft_id, action: 'approve' });
  await sendApprovedEmails(r.db, { now: new Date(Date.now() + 120_000), deps: r.deps });
  let card = (await r.board()).drafts.find((d) => d.id === a.draft_id);
  assert.equal(card.status, 'approved'); assert.equal(card.sendBy, 'agent'); assert.match(card.sendNote, /couldn't send it.*Dots sends it instead/);
  assert.equal((await r.call('check_approval', {})).approved[0].draft_id, a.draft_id, 'now the agent sends it');

  const unsure = fakeMail({ state: 'uncertain' });
  const u = await setup(t, { mail: unsure });
  const { person_id: omar } = await u.call('add_person', { name: 'Omar Feld', email: 'omar@tidewater.test' });
  const b = await u.call('ask_approval', { person_id: omar, channel: 'gmail', subject: 'Hello', text: 'Hi Omar', why: 'Hiring manager', first_message: true });
  // Approved in the agent's chat, with Atriveo sending.
  const chat = await u.call('record_chat_approval', { draft_id: b.draft_id, user_words: 'yes send it', send_by: 'atriveo' });
  assert.equal(chat.send_by, 'atriveo'); assert.match(chat.next, /do NOT send it yourself/);
  for (let i = 0; i < 2; i++) await sendApprovedEmails(u.db, { now: new Date(Date.now() + 120_000 + i), deps: u.deps });
  assert.equal(unsure.sent.length, 1, 'an unconfirmed email is never sent again');
  card = (await u.board()).drafts.find((d) => d.id === b.draft_id);
  assert.equal(card.status, 'sent'); assert.match(card.sendNote, /Check your Sent folder/);
  // A send interrupted by a restart: never sent again, marked as unconfirmed.
  const c = await u.call('ask_approval', { person_id: (await u.call('add_person', { name: 'Ivy Chen', email: 'ivy@x.test' })).person_id, channel: 'gmail', subject: 'Hi', text: 'Hi Ivy', why: 'Referral ask', first_message: true });
  await u.decide({ id: c.draft_id, action: 'approve', sendBy: 'atriveo' });
  await u.db.collection('agent_drafts').updateOne({ _id: c.draft_id }, { $set: { sendClaim: new Date(Date.now() - 10 * 60_000).toISOString() } });
  assert.match((await u.decide({ id: c.draft_id, action: 'undo' })).error, /sending it right now/);
  await sendApprovedEmails(u.db, { now: new Date(Date.now() + 120_000), deps: u.deps });
  assert.equal(unsure.sent.length, 1);
  const ivy = await u.db.collection('agent_drafts').findOne({ _id: c.draft_id });
  assert.equal(ivy.status, 'sent'); assert.equal(ivy.uncertain, true);
});

test('history pop-up: every message both ways, notes, drafts that were not sent, and what each agent did, oldest first', async (t) => {
  const { db, call, decide, history } = await setup(t);
  const { person_id: id } = await call('add_person', PRIYA);
  await call('log_event', { person_id: id, kind: 'message_sent', channel: 'linkedin', text: 'Hi Priya, I applied to the Backend role.', at: '2026-12-01T10:00:00-05:00' });
  await call('log_event', { person_id: id, kind: 'reply_received', channel: 'linkedin', text: REPLY, at: '2026-12-03T09:00:00-05:00' });
  const skipped = (await call('ask_approval', { person_id: id, channel: 'linkedin', text: 'An earlier try', why: 'Asked for your resume' })).draft_id;
  await decide({ id: skipped, action: 'skip' });
  const waiting = (await call('ask_approval', { person_id: id, channel: 'linkedin', text: DRAFT, why: 'Asked for your resume' }, 'muse')).draft_id;
  const h = await history(id);
  assert.equal(h.ok, true);
  assert.equal(h.person.name, 'Priya Raman'); assert.equal(h.person.linkedin, PRIYA.linkedin);
  assert.deepEqual([h.counts.sent, h.counts.replies, h.counts.drafts], [1, 1, 2]);
  const kinds = h.items.map((i) => i.type);
  assert.ok(kinds.includes('you') && kinds.includes('them') && kinds.includes('note') && kinds.includes('draft') && kinds.includes('event'));
  assert.deepEqual(h.items.filter((i) => i.type === 'draft').map((i) => [i.draftId, i.status]), [[skipped, 'skipped'], [waiting, 'pending']]);
  assert.ok(h.items.some((i) => i.type === 'event' && i.agent === 'you' && /skipped/.test(i.text)));
  const times = h.items.map((i) => i.at);
  assert.deepEqual(times, [...times].sort(), 'oldest first');
  assert.equal(h.items.find((i) => i.type === 'them').text, REPLY);
  await assert.rejects(personHistory(db, 'nobody'), /no longer in your Network/);
});
