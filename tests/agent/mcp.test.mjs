import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { MongoClient } from 'mongodb';
import {
  FLOWS, INSTRUCTIONS, MCP_PATH, TOOLS, agentFor, handleAgentMcp, parseAgentKeys, readFileLink, signFileLink, suggestTrack, validateArgs,
} from '../../scripts/agent-mcp.mjs';

// The agents' door (docs/agent-access.md): keys, the MCP protocol, the four tools and the two flows, end to end over
// HTTP against a temp resume folder and an in-memory Mongo. The builder is a stand-in here; tests/agent/real-build
// runs the real pipeline.
const requireEngine = createRequire(path.join(process.env.PLAYATRIVEO_DIR || path.join(os.homedir(), 'playatriveo'), 'package.json'));
const { MongoMemoryServer } = requireEngine('mongodb-memory-server');

const GENERAL = {
  'software-engineer': { title: 'Software Engineer', folder: 'Software Engineer' },
  'ai-engineer': { title: 'AI Engineer', folder: 'AI Engineer' },
  'data-analytics': { title: 'Data Analyst', folder: 'Data Analyst' },
  'data-science': { title: 'Data Scientist', folder: 'Data Scientist' },
  'forward-deployed': { title: 'Forward Deployed Engineer', folder: 'Forward Deployed Engineer' },
};
const KEYS = { dots: 'dots-test-key', chatgpt: 'chatgpt-test-key' };
const sha = (s) => createHash('sha256').update(s).digest('hex');
const AGENT_KEYS = Object.entries(KEYS).map(([n, k]) => `${n}:${sha(k)}`).join(',');
const JD = `Example Co is hiring a Backend Engineer to build payment APIs.\n${'You will design services in Python and Go, own on-call, and work with product. '.repeat(8)}`;
class BuilderError extends Error {}

function pdf(label) { return Buffer.from(`%PDF-1.4\n% ${label}\n%%EOF\n`); }

async function setup(t, overrides = {}) {
  const outRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-mcp-'));
  for (const g of Object.values(GENERAL)) {
    fs.mkdirSync(path.join(outRoot, 'general', g.folder), { recursive: true });
    fs.writeFileSync(path.join(outRoot, 'general', g.folder, 'Atishay Kasliwal.pdf'), pdf(g.title));
  }
  const mongo = await MongoMemoryServer.create();
  const client = await MongoClient.connect(mongo.getUri());
  const db = client.db('t');
  const builds = [];
  // Stand-in for resume-builder's startPasted / listPasted, with the same shapes.
  const startPasted = async (_db, input) => {
    builds.push(input);
    if (input.title === 'Refuse Me') throw new BuilderError('This posting needs US citizenship.');
    if (input.title === 'Crash Me') throw new Error('latex exploded at /secret/path');
    const id = createHash('sha256').update(String(builds.length) + input.jd).digest('hex').slice(0, 10);
    fs.mkdirSync(path.join(outRoot, 'pasted', id), { recursive: true });
    fs.writeFileSync(path.join(outRoot, 'pasted', id, 'Atishay Kasliwal.pdf'), pdf(`custom ${id}`));
    const at = new Date().toISOString();
    await _db.collection('builder_resumes').insertOne({ _id: id, company: input.company, title: input.title, location: input.location || null, jd: input.jd, edited: false, createdAt: at, updatedAt: at });
    return { ok: true, source: { kind: 'pasted', pasted: id, company: input.company, title: input.title, location: input.location || null } };
  };
  const listPasted = async (_db) => ({ ok: true, resumes: (await _db.collection('builder_resumes').find({}, { projection: { jd: 0 } }).sort({ createdAt: -1 }).toArray())
    .map((d) => ({ id: d._id, company: d.company, title: d.title, location: d.location, edited: d.edited, createdAt: d.createdAt, pdfPath: fs.existsSync(path.join(outRoot, 'pasted', d._id, 'Atishay Kasliwal.pdf')) ? 'x' : null })) });
  const deps = {
    keys: parseAgentKeys(AGENT_KEYS), outRoot, generalResumes: GENERAL, pastedCollection: 'builder_resumes', startPasted, listPasted, BuilderError,
    withDb: (fn) => fn(db), linkSecret: 'test-link-secret', publicUrl: null, buildCap: 25, ...overrides,
  };
  const server = http.createServer(async (req, res) => {
    if (await handleAgentMcp(req, res, new URL(req.url, 'http://localhost'), deps)) return;
    res.writeHead(401); res.end('dashboard credential required');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  deps.publicUrl = overrides.publicUrl === undefined ? base : overrides.publicUrl;
  t.after(async () => { await new Promise((r) => server.close(r)); await client.close(); await mongo.stop(); fs.rmSync(outRoot, { recursive: true, force: true }); });
  let n = 0;
  const rpc = async (method, params, agent = 'dots') => {
    const r = await fetch(base + MCP_PATH, { method: 'POST', headers: { Authorization: `Bearer ${KEYS[agent]}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method, params }) });
    assert.equal(r.status, 200);
    return (await r.json()).result;
  };
  const call = (name, args, agent) => rpc('tools/call', { name, arguments: args }, agent);
  return { base, db, outRoot, builds, rpc, call, deps };
}

// ─── Keys and the door ──────────────────────────────────────────────────────

test('keys: each agent is named by its own key; bad entries and bad headers let no one in', () => {
  const keys = parseAgentKeys(`${AGENT_KEYS}, broken, BAD:${sha('x')}, ok:nothex`);
  assert.deepEqual(keys.map((k) => k.name), ['dots', 'chatgpt']);
  assert.equal(agentFor(`Bearer ${KEYS.dots}`, keys), 'dots');
  assert.equal(agentFor(`Bearer ${KEYS.chatgpt}`, keys), 'chatgpt');
  assert.equal(agentFor('Bearer wrong', keys), null);
  assert.equal(agentFor(KEYS.dots, keys), null);
  assert.equal(agentFor(`Bearer ${KEYS.dots}`, []), null, 'no AGENT_KEYS configured: closed');
  assert.equal(agentFor(`Bearer ${'x'.repeat(600)}`, keys), null);
});

test('the door: only its own paths, only with a key, only POST JSON from a server', async (t) => {
  const { base } = await setup(t);
  const post = (headers, body = '{}') => fetch(base + MCP_PATH, { method: 'POST', headers, body });
  const auth = { Authorization: `Bearer ${KEYS.dots}`, 'Content-Type': 'application/json' };
  assert.equal((await post({ 'Content-Type': 'application/json' })).status, 401);
  assert.equal((await post({ ...auth, Authorization: 'Bearer wrong' })).status, 401);
  assert.equal((await post({ ...auth, Origin: 'https://evil.example' })).status, 403);
  assert.equal((await fetch(base + MCP_PATH, { headers: auth })).status, 405);
  assert.equal((await post({ Authorization: auth.Authorization, 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await post(auth, 'not json')).status, 400);
  assert.equal((await post(auth, '[{"jsonrpc":"2.0","id":1,"method":"ping"}]')).status, 400);
  assert.equal((await post(auth, 'x'.repeat(1_000_001))).status, 413);
  // A notification gets 202 and no body.
  assert.equal((await post(auth, JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }))).status, 202);
  // The agent key opens nothing else on the dashboard.
  for (const route of ['/applications/action', '/resume-builder/start', '/serve-pdf', '/integrations/muse/questions', '/health']) {
    assert.equal((await fetch(base + route, { headers: auth })).status, 401, route);
  }
});

test('MCP handshake: protocol version, instructions with both flows, tools and prompts', async (t) => {
  const { rpc } = await setup(t);
  const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  assert.equal(init.protocolVersion, '2025-06-18');
  assert.equal(init.serverInfo.name, 'atriveo');
  assert.deepEqual(Object.keys(init.capabilities).sort(), ['prompts', 'tools']);
  for (const f of Object.values(FLOWS)) assert.ok(init.instructions.includes(f.title));
  assert.equal(init.instructions, INSTRUCTIONS);
  assert.equal((await rpc('initialize', { protocolVersion: '1999-01-01' })).protocolVersion, '2025-11-25', 'unknown version: our latest');
  assert.deepEqual(await rpc('ping'), {});

  const { tools } = await rpc('tools/list');
  assert.deepEqual(tools.map((x) => x.name), ['list_general_resumes', 'list_custom_resumes', 'build_resume_from_jd', 'get_resume_pdf',
    'find_person', 'add_person', 'log_event', 'list_follow_ups_due', 'list_first_messages_due', 'ask_approval', 'check_approval', 'record_chat_approval', 'mark_sent', 'save_conversation', 'find_conversations',
    'list_todays_jobs', 'pick_todays_jobs', 'check_picks', 'record_picks_approval', 'list_loops', 'add_loop', 'update_loop', 'list_bank_gaps', 'propose_bullet', 'record_fact', 'list_jobs_needing_people', 'link_person_to_job']);
  for (const tool of tools) { assert.ok(tool.description.length > 40); assert.equal(tool.inputSchema.type, 'object'); assert.ok(tool.annotations); }
  assert.equal(tools.find((x) => x.name === 'build_resume_from_jd').annotations.readOnlyHint, false);
  const readOnly = ['list_general_resumes', 'list_custom_resumes', 'get_resume_pdf', 'find_person', 'list_follow_ups_due', 'list_first_messages_due', 'check_approval', 'find_conversations', 'list_todays_jobs', 'check_picks', 'list_loops', 'list_bank_gaps', 'list_jobs_needing_people'];
  for (const tool of tools) assert.equal(tool.annotations.readOnlyHint, readOnly.includes(tool.name), tool.name);

  const { prompts } = await rpc('prompts/list');
  assert.deepEqual(prompts.map((p) => p.name), ['reply_with_general_resume', 'reply_with_custom_resume', 'follow_up_conversations', 'first_messages', 'pick_todays_jobs', 'keep_loops', 'improve_resume_bank', 'find_people_for_jobs', 'save_conversations']);
  const guide = await rpc('prompts/get', { name: 'reply_with_custom_resume' });
  assert.match(guide.messages[0].content.text, /do not send any resume \(not a general one either\)/);
});

test('unknown tools and methods are JSON-RPC errors', async (t) => {
  const { base } = await setup(t);
  const send = async (body) => (await fetch(base + MCP_PATH, { method: 'POST', headers: { Authorization: `Bearer ${KEYS.dots}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
  assert.equal((await send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'submit_application' } })).error.code, -32602);
  assert.equal((await send({ jsonrpc: '2.0', id: 2, method: 'resources/delete' })).error.code, -32601);
  assert.equal((await send({ id: 3, method: 'ping' })).error.code, -32600);
});

// ─── Picking a general resume ───────────────────────────────────────────────

test('suggestTrack: each role family, and Software Engineer when unsure', () => {
  const cases = {
    'Senior Backend Engineer, Payments': 'software-engineer',
    'Full Stack Developer': 'software-engineer',
    'Machine Learning Engineer': 'ai-engineer',
    'AI Engineer - LLM Agents': 'ai-engineer',
    'Data Scientist II': 'data-science',
    'Applied Scientist, Search': 'data-science',
    'Data Analyst, Marketing': 'data-analytics',
    'Business Intelligence Analyst': 'data-analytics',
    'Forward Deployed Engineer': 'forward-deployed',
    'Solutions Engineer': 'forward-deployed',
  };
  for (const [role, track] of Object.entries(cases)) assert.deepEqual(suggestTrack(role), { track, sure: true }, role);
  for (const role of ['', 'Associate', 'Product Manager', 'Rotational Program']) assert.deepEqual(suggestTrack(role), { track: 'software-engineer', sure: false }, role);
});

// ─── Flow 1: reply with a general resume ────────────────────────────────────

test('Flow 1: list with the role → suggested track → its PDF, as a file and as a 15-minute link', async (t) => {
  const { call, outRoot } = await setup(t);
  const list = (await call('list_general_resumes', { role: 'ML Engineer, Recommendations' })).structuredContent;
  assert.equal(list.resumes.length, 5);
  assert.ok(list.resumes.every((r) => r.available));
  assert.equal(list.suggested.track, 'ai-engineer');
  const unsure = (await call('list_general_resumes', { role: 'Associate, Rotational Program' })).structuredContent.suggested;
  assert.equal(unsure.track, 'software-engineer');
  assert.match(unsure.why, /default/);

  const got = await call('get_resume_pdf', { track: list.suggested.track });
  assert.equal(got.isError, undefined);
  const file = fs.readFileSync(path.join(outRoot, 'general', 'AI Engineer', 'Atishay Kasliwal.pdf'));
  assert.equal(got.structuredContent.filename, 'Atishay Kasliwal.pdf');
  assert.equal(got.structuredContent.sha256, sha(file));
  const res = got.content.find((c) => c.type === 'resource').resource;
  assert.equal(res.mimeType, 'application/pdf');
  assert.deepEqual(Buffer.from(res.blob, 'base64'), file);
  const dl = await fetch(got.structuredContent.url);
  assert.equal(dl.status, 200);
  assert.equal(dl.headers.get('content-type'), 'application/pdf');
  assert.deepEqual(Buffer.from(await dl.arrayBuffer()), file);
  const linkOnly = await call('get_resume_pdf', { track: 'ai-engineer', include_file: false });
  assert.equal(linkOnly.content.length, 1);
  assert.ok(linkOnly.structuredContent.url);
});

test('Flow 1: a missing general resume is an error that says stop, never another file', async (t) => {
  const { call, outRoot } = await setup(t);
  fs.rmSync(path.join(outRoot, 'general', 'Data Scientist', 'Atishay Kasliwal.pdf'));
  const list = (await call('list_general_resumes', {})).structuredContent;
  assert.equal(list.resumes.find((r) => r.track === 'data-science').available, false);
  assert.equal(list.suggested, undefined);
  const got = await call('get_resume_pdf', { track: 'data-science' });
  assert.equal(got.isError, true);
  assert.equal(got.structuredContent.error, 'missing');
  assert.match(got.structuredContent.next, /Do not send a resume/);
  assert.equal(got.content.some((c) => c.type === 'resource'), false);
});

test('download links: expire, refuse a changed file, refuse a forged or escaping token', async (t) => {
  const { call, base, outRoot } = await setup(t);
  const { url } = (await call('get_resume_pdf', { track: 'software-engineer' })).structuredContent;
  fs.appendFileSync(path.join(outRoot, 'general', 'Software Engineer', 'Atishay Kasliwal.pdf'), 'edited');
  assert.equal((await fetch(url)).status, 409, 'file changed after the link was made');
  const old = signFileLink({ secret: 'test-link-secret', rel: 'general/Software Engineer/Atishay Kasliwal.pdf', sha256: 'x', agent: 'dots', now: Date.now() - 16 * 60 * 1000 });
  assert.equal(readFileLink({ secret: 'test-link-secret', token: old.token }), null);
  assert.equal((await fetch(`${base}/integrations/agent/file/${old.token}/x.pdf`)).status, 404, 'expired');
  const forged = signFileLink({ secret: 'not-the-secret', rel: 'general/AI Engineer/Atishay Kasliwal.pdf', sha256: 'x', agent: 'dots' });
  assert.equal((await fetch(`${base}/integrations/agent/file/${forged.token}/x.pdf`)).status, 404, 'forged');
  const escape = signFileLink({ secret: 'test-link-secret', rel: '../../etc/passwd.pdf', sha256: 'x', agent: 'dots' });
  assert.equal((await fetch(`${base}/integrations/agent/file/${escape.token}/x.pdf`)).status, 404, 'outside the resume folder');
});

test('no link secret or public URL configured: the file still comes back, without a link', async (t) => {
  const { call } = await setup(t, { linkSecret: null });
  const got = await call('get_resume_pdf', { track: 'software-engineer' });
  assert.equal(got.structuredContent.url, null);
  assert.ok(got.content.find((c) => c.type === 'resource'));
});

// ─── Flow 2: reply with a resume built for a job description ───────────────

test('Flow 2: check existing → build → PDF; the same description again reuses it', async (t) => {
  const { call, builds, outRoot, db } = await setup(t);
  assert.deepEqual((await call('list_custom_resumes', { company: 'Example' })).structuredContent.resumes, []);
  const built = await call('build_resume_from_jd', { jd: JD, company: 'Example Co', title: 'Backend Engineer', location: 'Austin, TX' });
  assert.equal(built.isError, undefined);
  const { custom_id, reused } = built.structuredContent;
  assert.match(custom_id, /^[a-f0-9]{10}$/);
  assert.equal(reused, false);
  assert.equal(builds.length, 1);
  assert.equal(builds[0].email, undefined, 'the agent never sets the email on the resume');

  const listed = (await call('list_custom_resumes', { company: 'example co', title: 'backend' })).structuredContent.resumes;
  assert.deepEqual(listed.map((r) => [r.custom_id, r.available]), [[custom_id, true]]);
  assert.deepEqual((await call('list_custom_resumes', { company: 'Other' })).structuredContent.resumes, []);

  const got = await call('get_resume_pdf', { custom_id });
  assert.deepEqual(Buffer.from(got.content.find((c) => c.type === 'resource').resource.blob, 'base64'), fs.readFileSync(path.join(outRoot, 'pasted', custom_id, 'Atishay Kasliwal.pdf')));

  const again = await call('build_resume_from_jd', { jd: `${JD}\r\n`, company: 'Example Co', title: 'Backend Engineer' });
  assert.deepEqual([again.structuredContent.custom_id, again.structuredContent.reused], [custom_id, true]);
  assert.equal(builds.length, 1, 'not built twice');

  // The call log: who, which tool, ok; never the job description text.
  const log = await db.collection('agent_calls').find({ tool: 'build_resume_from_jd' }).toArray();
  assert.equal(log.length, 2);
  assert.ok(log.every((e) => e.agent === 'dots' && e.ok && !('jd' in e.args) && e.args.jdChars > 300));
  assert.equal(log[1].reused, true);
});

test('Flow 2: refusals say why and say stop; nothing is sent', async (t) => {
  const { call, builds } = await setup(t);
  const short = await call('build_resume_from_jd', { jd: 'Backend engineer. Python.', company: 'Example Co', title: 'Backend Engineer' });
  assert.equal(short.isError, true);
  assert.match(short.structuredContent.message, /whole job description/);
  const noTitle = await call('build_resume_from_jd', { jd: JD, company: 'Example Co' });
  assert.match(noTitle.structuredContent.message, /"title" is required/);
  assert.equal(builds.length, 0, 'bad input never reaches the builder');

  const refused = await call('build_resume_from_jd', { jd: JD, company: 'Example Co', title: 'Refuse Me' });
  assert.deepEqual([refused.isError, refused.structuredContent.error, refused.structuredContent.message], [true, 'build_refused', 'This posting needs US citizenship.']);
  assert.match(refused.structuredContent.next, /Do not send a resume/);
  const crashed = await call('build_resume_from_jd', { jd: JD, company: 'Example Co', title: 'Crash Me' });
  assert.equal(crashed.structuredContent.error, 'build_failed');
  assert.doesNotMatch(JSON.stringify(crashed), /secret|latex/, 'server details stay on the server');

  for (const [args, re] of [[{}, /exactly one/], [{ track: 'software-engineer', custom_id: 'abcdef0123' }, /exactly one/], [{ custom_id: '../../etc' }, /valid value/], [{ track: 'chef' }, /one of/], [{ custom_id: 'abcdef0123' }, /missing/], [{ track: 'software-engineer', extra: 1 }, /unknown argument/]]) {
    const r = await call('get_resume_pdf', args);
    assert.equal(r.isError, true, JSON.stringify(args));
    assert.match(r.structuredContent.message, re, JSON.stringify(args));
  }
});

test('Flow 2: a daily build cap per agent', async (t) => {
  const { call } = await setup(t, { buildCap: 2 });
  for (let i = 0; i < 2; i++) assert.equal((await call('build_resume_from_jd', { jd: `${JD} ${i}`, company: 'Example Co', title: 'Backend Engineer' })).isError, undefined);
  const capped = await call('build_resume_from_jd', { jd: `${JD} 3`, company: 'Example Co', title: 'Backend Engineer' });
  assert.equal(capped.structuredContent.error, 'daily_cap');
  assert.equal((await call('build_resume_from_jd', { jd: `${JD} 3`, company: 'Example Co', title: 'Backend Engineer' }, 'chatgpt')).isError, undefined, 'another agent has its own cap');
});

test('validateArgs follows each tool\'s own inputSchema', () => {
  const schema = TOOLS.find((x) => x.name === 'build_resume_from_jd').inputSchema;
  assert.equal(validateArgs(schema, { jd: JD, company: 'A', title: 'B' }), null);
  assert.match(validateArgs(schema, { jd: JD, company: 'A', title: 'B'.repeat(91) }), /longer than 90/);
  assert.match(validateArgs(schema, { jd: JD, company: '  ', title: 'B' }), /"company" is required|too short/);
  assert.match(validateArgs(schema, [1]), /object/);
});
