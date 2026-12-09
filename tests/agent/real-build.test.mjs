import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { MongoClient } from 'mongodb';

// Flow 2 through the agents' door with the real pipeline (resume-builder's startPasted → tailorOneAc), the same build
// the Resumes page runs: a one-page resume, a real PDF, saved under Your resumes, never a job or an application.
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-real-build-'));
process.env.TAILOR_OUT_ROOT = out;
const { BuilderError, GENERAL_RESUMES, PASTED_COLLECTION, listPasted, loadResume, startPasted } = await import('../../scripts/resume-builder.mjs');
const { MCP_PATH, handleAgentMcp, parseAgentKeys } = await import('../../scripts/agent-mcp.mjs');
const requireEngine = createRequire(path.join(process.env.PLAYATRIVEO_DIR || path.join(os.homedir(), 'playatriveo'), 'package.json'));
const { MongoMemoryServer } = requireEngine('mongodb-memory-server');
const JD = fs.readFileSync(path.join(import.meta.dirname, '..', 'review', 'fixtures', 'builder-run', 'jd.txt'), 'utf8');
const SNAPSHOTS = path.join(import.meta.dirname, '..', '..', 'data', 'snapshots', 'index.jsonl');
const KEY = 'personal-test-key';

test('Flow 2 end to end with the real builder: build → list → PDF (one page) → same JD reused', { timeout: 300_000 }, async () => {
  const snapshots = fs.existsSync(SNAPSHOTS) ? fs.readFileSync(SNAPSHOTS) : null;
  const mongo = await MongoMemoryServer.create();
  const client = await MongoClient.connect(mongo.getUri());
  const db = client.db('t');
  const server = http.createServer(async (req, res) => {
    if (await handleAgentMcp(req, res, new URL(req.url, 'http://localhost'), {
      keys: parseAgentKeys(`personal:${createHash('sha256').update(KEY).digest('hex')}`), outRoot: out, generalResumes: GENERAL_RESUMES,
      pastedCollection: PASTED_COLLECTION, startPasted, listPasted, BuilderError, withDb: (fn) => fn(db), linkSecret: null, publicUrl: null,
    })) return;
    res.writeHead(401); res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  let n = 0;
  const call = async (name, args) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}${MCP_PATH}`, { method: 'POST', headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method: 'tools/call', params: { name, arguments: args } }) });
    return (await r.json()).result;
  };
  try {
    const built = await call('build_resume_from_jd', { jd: JD, company: 'Example Co', title: 'Software Engineer', location: 'Austin, TX' });
    assert.equal(built.isError, undefined, JSON.stringify(built));
    const id = built.structuredContent.custom_id;
    assert.equal((await loadResume(db, { pasted: id })).current.pages, 1, 'one page');
    assert.equal(await db.collection('jobs').countDocuments(), 0);
    assert.equal(await db.collection('applications').countDocuments(), 0);

    const listed = (await call('list_custom_resumes', { company: 'Example' })).structuredContent.resumes;
    assert.deepEqual(listed.map((r) => [r.custom_id, r.title, r.available]), [[id, 'Software Engineer', true]]);

    const got = await call('get_resume_pdf', { custom_id: id });
    const bytes = Buffer.from(got.content.find((c) => c.type === 'resource').resource.blob, 'base64');
    assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
    assert.deepEqual(bytes, fs.readFileSync(path.join(out, 'pasted', id, 'Atishay Kasliwal.pdf')));

    const again = await call('build_resume_from_jd', { jd: JD, company: 'Example Co', title: 'Software Engineer' });
    assert.deepEqual([again.structuredContent.custom_id, again.structuredContent.reused], [id, true]);
    assert.equal(await db.collection(PASTED_COLLECTION).countDocuments(), 1);
  } finally {
    await new Promise((r) => server.close(r));
    await client.close();
    await mongo.stop();
    if (snapshots) fs.writeFileSync(SNAPSHOTS, snapshots);
    fs.rmSync(out, { recursive: true, force: true });
  }
});
