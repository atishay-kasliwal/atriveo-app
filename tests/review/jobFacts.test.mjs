import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { MongoClient } from 'mongodb';
import { dismissJob, linkJobToApplication, markJobApplied, reviewQueue, saveLinkedinDirect } from '../../scripts/applications-analytics.mjs';

// The review queue carries job-pipeline's facts for Today: best match score and earliest posting/found dates
// across the jobs documents for the application's job_urls. Real in-memory Mongo.
const requireEngine = createRequire(path.join(process.env.PLAYATRIVEO_DIR || path.join(os.homedir(), 'playatriveo'), 'package.json'));
const { MongoMemoryServer } = requireEngine('mongodb-memory-server');

test('fillable rows carry score, postedAt and foundAt from jobs, and no job_urls', async () => {
  const mongo = await MongoMemoryServer.create();
  const client = await MongoClient.connect(mongo.getUri());
  try {
    const db = client.db('t');
    const url = 'https://jobs.ashbyhq.com/acme/1';
    await db.collection('applications').insertOne({ _id: 'a1', company: 'Acme', title: 'Engineer', location: 'Raleigh, NC', status: 'NEEDS_REVIEW', jobUrls: [url], priority: 1, createdAt: '2026-10-01T00:00:00.000Z', updatedAt: '2026-10-02T00:00:00.000Z',
      submission: { attemptedAt: null }, review: { reason: 'QUESTIONS', pending: [{ fingerprint: 'f', label: 'Why?', type: 'text', answerProposal: { state: 'ready_for_review', answer: 'Because' } }] } });
    await db.collection('jobs').insertMany([
      { job_url: url, score_pct: 40, date_posted: '2026-09-30', run_at: '2026-10-01T02:00:00Z' },
      { job_url: url, score_pct: 65, date_posted: 'null', run_at: '2026-09-30T05:00:00Z' },
    ]);
    const { fillable } = await reviewQueue(db, { view: 'fillable' });
    assert.equal(fillable.length, 1);
    const r = fillable[0];
    assert.equal(r.score, 65);
    assert.equal(r.postedAt, '2026-09-30T00:00:00.000Z');
    assert.equal(r.foundAt, '2026-09-30T05:00:00.000Z');
    assert.equal(r.location, 'Raleigh, NC');
    assert.equal(r.jobUrls, undefined);
    assert.equal(r.track, 'software-engineer', 'its title (Engineer) puts it on the software engineer track');
  } finally { await client.close(); await mongo.stop(); }
});

test('LinkedIn postings with a resume and no application are listed until dismissed', async () => {
  const mongo = await MongoMemoryServer.create();
  const client = await MongoClient.connect(mongo.getUri());
  try {
    const db = client.db('t');
    const now = new Date('2026-10-05T12:00:00.000Z');
    const li = (n, extra = {}) => ({ job_url: `https://www.linkedin.com/jobs/view/${n}`, company: `Co ${n}`, title: 'AI Engineer', location: 'Raleigh, NC', score_pct: 60, run_at: new Date('2026-10-05T08:00:00Z'), resume: { status: 'success', pdf_path: `/r/${n}/A.pdf` }, ...extra });
    await db.collection('jobs').insertMany([li(1), li(2), li(3, { resume: { status: 'queued' } }), li(4, { run_at: new Date('2026-09-20T08:00:00Z') }), { ...li(5), job_url: 'https://jobs.ashbyhq.com/x/5' }]);
    await db.collection('applications').insertOne({ _id: 'a2', jobUrls: ['https://www.linkedin.com/jobs/view/2'] });
    let { linkedin } = await reviewQueue(db, { view: 'linkedin', now });
    assert.deepEqual(linkedin.map((j) => j.company), ['Co 1'], 'only #1: #2 has an application, #3 no resume yet, #4 is old, #5 is not LinkedIn');
    assert.equal(linkedin[0].track, 'ai-engineer');
    await dismissJob(db, 'https://www.linkedin.com/jobs/view/1', now);
    ({ linkedin } = await reviewQueue(db, { view: 'linkedin', now }));
    assert.equal(linkedin.length, 0, 'dismissed: gone');
  } finally { await client.close(); await mongo.stop(); }
});

test('Mark applied and an application linked to the posting both take a LinkedIn card off Today', async () => {
  const mongo = await MongoMemoryServer.create();
  const client = await MongoClient.connect(mongo.getUri());
  try {
    const db = client.db('t');
    const now = new Date('2026-10-05T12:00:00.000Z');
    const li = (n) => ({ job_url: `https://www.linkedin.com/jobs/view/${n}`, company: `Co ${n}`, title: 'AI Engineer', location: 'Raleigh, NC', score_pct: 60, run_at: new Date('2026-10-05T08:00:00Z'), resume: { status: 'success', pdf_path: `/r/${n}/A.pdf` } });
    await db.collection('jobs').insertMany([li(1), li(2), li(3)]);
    await db.collection('applications').insertOne({ _id: 'gh-7', jobUrls: ['https://job-boards.greenhouse.io/co2/jobs/7'] });
    await markJobApplied(db, 'https://www.linkedin.com/jobs/view/1', now);
    assert.deepEqual(await linkJobToApplication(db, 'gh-7', 'https://www.linkedin.com/jobs/view/2'), { ok: true, linked: true });
    await assert.rejects(linkJobToApplication(db, 'gh-7', 'https://evil.example/x'), /LinkedIn/);
    await assert.rejects(linkJobToApplication(db, 'nope', 'https://www.linkedin.com/jobs/view/3'), /not found/);
    const { linkedin } = await reviewQueue(db, { view: 'linkedin', now });
    assert.deepEqual(linkedin.map((j) => j.company), ['Co 3'], '#1 marked applied, #2 linked to its application');
    assert.equal((await db.collection('job_swipes').findOne({ job_url: 'https://www.linkedin.com/jobs/view/1' })).direction, 'applied');
  } finally { await client.close(); await mongo.stop(); }
});

test('the company Apply link seen in your browser is saved on the LinkedIn job, once, and never a LinkedIn or plain-http link', async () => {
  const mongo = await MongoMemoryServer.create();
  const client = await MongoClient.connect(mongo.getUri());
  try {
    const db = client.db('t');
    const url = 'https://www.linkedin.com/jobs/view/software-engineer-77/?trk=search';
    await db.collection('jobs').insertMany([
      { job_url: url, run_at: new Date() },
      { job_url: url, run_at: new Date(), job_url_direct: url },
      { job_url: url, run_at: new Date(), apply_type: 'easy_apply' },
    ]);
    assert.deepEqual(await saveLinkedinDirect(db, url, 'https://job-boards.greenhouse.io/acme/jobs/1'), { ok: true, saved: 2 });
    assert.deepEqual(await saveLinkedinDirect(db, url, 'https://job-boards.greenhouse.io/acme/jobs/2'), { ok: true, saved: 0 }, 'an existing link is kept');
    await assert.rejects(saveLinkedinDirect(db, url, 'https://www.linkedin.com/jobs/view/externalApply/77'), /Not a company URL/);
    await assert.rejects(saveLinkedinDirect(db, url, 'http://acme.example/apply'), /Not a company URL/);
    await assert.rejects(saveLinkedinDirect(db, url, 'https://someone:password@acme.example/apply'), /Not a company URL/);
    assert.equal((await db.collection('jobs').findOne({ job_url: url, apply_type: 'easy_apply' })).job_url_direct, undefined);
    assert.equal((await db.collection('jobs').findOne({ job_url: url })).job_url_direct, 'https://job-boards.greenhouse.io/acme/jobs/1');
  } finally { await client.close(); await mongo.stop(); }
});
