import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { MongoClient } from 'mongodb';

// Matching's "Apply" on "Better fit for this job" (applyJobSwaps / undoJobSwaps): only a swap suggested for the resume
// as it is now is made, with the bank's wording; the result is rendered, checked and saved as an edit; Undo points the
// job back at the resume it had.
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-swaps-'));
process.env.TAILOR_OUT_ROOT = out;
const { applyJobSwaps, undoJobSwaps } = await import('../../scripts/resume-builder.mjs');
const { loadBank } = await import('../../scripts/ac-bank.mjs');
const { swapsFor } = await import('../../scripts/swap-store.mjs');
const requireEngine = createRequire(path.join(process.env.PLAYATRIVEO_DIR || path.join(os.homedir(), 'playatriveo'), 'package.json'));
const { MongoMemoryServer } = requireEngine('mongodb-memory-server');
const FIX = path.join(import.meta.dirname, 'fixtures', 'builder-run');
const PDF = 'Atishay Kasliwal.pdf';

test('bad input is refused before anything is read', async () => {
  const db = { collection() { throw new Error('the database must not be touched'); } };
  await assert.rejects(() => applyJobSwaps(db, { jobUrl: 'javascript:alert(1)', swaps: [{ role: 'a', drop: 'AC-1', add: 'AC-2' }] }), /Open a job first/);
  await assert.rejects(() => applyJobSwaps(db, { jobUrl: 'https://jobs.example.test/1', swaps: [{ role: '../x', drop: 'AC-1', add: 'AC-2' }] }), /No swaps to make/);
  await assert.rejects(() => applyJobSwaps(db, { jobUrl: 'https://jobs.example.test/1', swaps: [] }), /No swaps to make/);
  await assert.rejects(() => undoJobSwaps(db, { to: '/x' }), /Open a job first/);
});

test('apply makes the suggested swap, saves it as an edit, and Undo puts the old resume back', { timeout: 240_000 }, async () => {
  const run = path.join(out, '2026-10-06', 'Example (6thOctober)');
  fs.mkdirSync(run, { recursive: true });
  // The fixture run in today's bank wording (it was built from an older bank; a real run's wording is checked against
  // the bank's current and earlier texts, so an old fixture would be refused for the wording, not the swap).
  const bank = loadBank();
  const textOf = (id, facet) => { const ac = bank.acs.find((a) => a.id === id); const v = ac?.variants.find((x) => (x.facet ?? null) === (facet ?? null)) ?? ac?.variants[0]; return String(v.text).replace(/\s+/g, ' ').trim(); };
  const fixture = JSON.parse(fs.readFileSync(path.join(FIX, 'composition.json'), 'utf8'));
  for (const s of [...fixture.composition.experience, ...fixture.composition.projects]) for (const b of s.bullets) b.text = textOf(b.ac_id, b.facet);
  fs.writeFileSync(path.join(run, 'composition.json'), JSON.stringify(fixture));
  const generated = path.join(run, PDF);
  fs.writeFileSync(generated, '%PDF-1.4 generated');
  const mongo = await MongoMemoryServer.create();
  const client = await MongoClient.connect(mongo.getUri());
  try {
    const db = client.db('t');
    const jobUrl = 'https://www.linkedin.com/jobs/view/1';
    await db.collection('jobs').insertOne({ job_url: jobUrl, company: 'Example', title: 'Software Engineer', location: 'Charlotte, NC', resume: { status: 'success', pdf_path: generated } });
    await db.collection('descriptions').insertOne({ job_url: jobUrl, description: fs.readFileSync(path.join(FIX, 'jd.txt'), 'utf8') });
    await db.collection('applications').insertOne({ _id: 'a1', jobUrls: [jobUrl], status: 'NEEDS_REVIEW', resume: { path: generated, sha256: 'x', fileName: PDF } });
    // The swap Matching suggests for this page (whichever the bank gives today), as the page sends it.
    const jd = fs.readFileSync(path.join(FIX, 'jd.txt'), 'utf8');
    const suggested = swapsFor(run, { jd, title: 'Software Engineer' });
    assert.ok(suggested?.length >= 1, 'the fixture page gets a suggestion');
    const s0 = suggested[0];
    const swap = { role: s0.role, drop: s0.drop.ac_id, add: s0.add.ac_id, facet: s0.add.facet };
    const other = bank.acs.find((a) => a.role === s0.role && a.id !== s0.add.ac_id && a.id !== s0.drop.ac_id);

    // A swap Matching doesn't suggest for this page is refused, and nothing changes.
    await assert.rejects(() => applyJobSwaps(db, { jobUrl, swaps: [{ ...swap, add: other.id, facet: other.variants[0].facet ?? null }] }), /changed since these swaps were suggested/);
    assert.equal((await db.collection('jobs').findOne({ job_url: jobUrl })).resume.pdf_path, generated);

    const r = await applyJobSwaps(db, { jobUrl, swaps: [swap] });
    assert.equal(r.applied, 1);
    assert.equal(r.previous, generated);
    assert.equal(r.pdfPath, path.join(run, 'edits', '1', PDF));
    const job = (await db.collection('jobs').findOne({ job_url: jobUrl })).resume;
    assert.equal(job.pdf_path, r.pdfPath);
    assert.equal(job.generated_pdf_path, generated);
    assert.equal((await db.collection('applications').findOne({ _id: 'a1' })).resume.path, r.pdfPath);
    const edit = JSON.parse(fs.readFileSync(path.join(run, 'edits', '1', 'builder.json'), 'utf8'));
    const sec = edit.sections.find((s) => s.role === s0.role).bullets;
    assert.ok(sec.some((b) => b.ac_id === s0.add.ac_id) && !sec.some((b) => b.ac_id === s0.drop.ac_id));
    assert.equal(sec.find((b) => b.ac_id === s0.add.ac_id).text, textOf(s0.add.ac_id, s0.add.facet), 'the wording is the bank\'s');
    // In the dropped bullet's place; every other section is as it was.
    const was = [...fixture.composition.experience, ...fixture.composition.projects];
    assert.equal(sec.findIndex((b) => b.ac_id === s0.add.ac_id), was.find((x) => x.role === s0.role).bullets.findIndex((b) => b.ac_id === s0.drop.ac_id));
    for (const s of was.filter((x) => x.role !== s0.role)) assert.deepEqual(edit.sections.find((x) => x.role === s.role).bullets.map((b) => b.ac_id), s.bullets.map((b) => b.ac_id));

    // The same click again: the page has changed, so nothing more is made.
    await assert.rejects(() => applyJobSwaps(db, { jobUrl, swaps: [swap] }), /changed since/);

    // Undo goes only to this job's own resumes.
    await assert.rejects(() => undoJobSwaps(db, { jobUrl, to: '/etc/passwd' }), /can't be put back/);
    await assert.rejects(() => undoJobSwaps(db, { jobUrl, to: path.join(run, 'edits', '9', PDF) }), /can't be put back/);
    const u = await undoJobSwaps(db, { jobUrl, to: r.previous });
    assert.equal(u.pdfPath, generated);
    const back = (await db.collection('jobs').findOne({ job_url: jobUrl })).resume;
    assert.equal(back.pdf_path, generated);
    assert.equal(back.generated_pdf_path, null);
    assert.equal((await db.collection('applications').findOne({ _id: 'a1' })).resume.path, generated);
  } finally {
    await client.close();
    await mongo.stop();
  }
});
