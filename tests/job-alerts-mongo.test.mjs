import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import os from 'node:os';
import { MongoClient, ObjectId } from 'mongodb';
import { defaultNotificationPreferences } from '../scripts/notification-preferences.mjs';
import { tickJobAlerts } from '../scripts/job-alerts.mjs';
import { deliverEvent } from '../scripts/push-events.mjs';
import { handlePushRoute } from '../scripts/web-push.mjs';
import { Readable } from 'node:stream';
const { MongoMemoryServer } = createRequire(path.join(process.env.PLAYATRIVEO_DIR || path.join(os.homedir(), 'playatriveo'), 'package.json'))('mongodb-memory-server');

test('job alerts start at opt-in, deduplicate re-scrapes, persist retry batches and scope results by account', async t => {
  const server = await MongoMemoryServer.create(), client = new MongoClient(server.getUri()); await client.connect();
  t.after(async () => { await client.close(); await server.stop(); });
  const db = client.db('job_alerts'), user = 'owner@example.test', now = new Date();
  const preferences = defaultNotificationPreferences(); preferences.jobs = { ...preferences.jobs, enabled: true, roles: ['FDE'], minimum: 2 };
  await db.collection('app_settings').insertOne({ _id: `notification-preferences:${user}`, preferences });
  const insert = (id, url, title = 'FDE') => db.collection('jobs').insertOne({ _id: new ObjectId(id.padStart(24, '0')), job_url: `https://jobs.test/${url}`, title, company: 'Acme' });
  await insert('1', 'old');
  const sent = []; let fail = true;
  const send = async (_db, _user, n) => { if (fail) return { sent: 0, failed: 1 }; sent.push(n); return { sent: 1, failed: 0 }; };
  const tick = async (at = now) => tickJobAlerts(db, user, { now: at, preferences, deliver: (id, n) => deliverEvent(db, user, id, n, { now: at, send }) });
  await tick(); assert.equal(sent.length, 0);
  await insert('2', 'old'); await insert('3', 'new1'); await insert('4', 'new1'); await insert('5', 'unrelated', 'Solutions Engineer');
  await tick(); assert.equal(await db.collection('push_job_batches').countDocuments(), 0);
  await insert('6', 'new2'); await tick();
  assert.equal(await db.collection('push_job_batches').countDocuments(), 1);
  assert.equal(sent.length, 0);
  fail = false;
  await tick(new Date(+now + 121000)); assert.equal(sent.length, 1);
  assert.equal(sent[0].title, '2 new FDE jobs');
  await tick(new Date(+now + 122000)); assert.equal(sent.length, 1);
  const batch = await db.collection('push_job_batches').findOne({ userId: user });
  assert.deepEqual(batch.jobs.map(j => j.job_url), ['https://jobs.test/new1', 'https://jobs.test/new2']);
  const oldToken = process.env.TAILOR_TOKEN; process.env.TAILOR_TOKEN = 'test-backend';
  t.after(() => { if (oldToken === undefined) delete process.env.TAILOR_TOKEN; else process.env.TAILOR_TOKEN = oldToken; });
  async function route(userId, path, method = 'GET', body) {
    const req = Readable.from(body ? [JSON.stringify(body)] : []); req.method = method; req.url = path;
    req.headers = { 'x-tailor-token': 'test-backend', 'x-atriveo-push-user': userId };
    let status, json;
    await handlePushRoute(req, { writeHead(s) { status = s; }, end(value) { json = JSON.parse(value); } }, path.split('?')[0], fn => fn(db));
    return { status, json };
  }
  assert.equal((await route(user, `/push/batch?id=${batch._id}`)).json.jobs.length, 2);
  assert.equal((await route('other@example.test', `/push/batch?id=${batch._id}`)).status, 404);
  assert.equal((await route(user, '/push/preferences', 'POST', { reminders: { everyHours: 0 } })).status, 400);
  assert.equal((await route(user, '/push/preferences')).json.jobs.minimum, 2);
});

test('the poll uses the saved account goal, sends each three-hour reminder once, and honors opt-out', async t => {
  const server=await MongoMemoryServer.create(), client=new MongoClient(server.getUri());await client.connect();
  t.after(async()=>{await client.close();await server.stop();});
  const db=client.db('apply_reminders'), user='reminders@example.test';
  const {pollPushEvents}=await import('../scripts/push-events.mjs');
  await db.collection('push_subscriptions').insertOne({userId:user});
  await db.collection('app_settings').insertMany([{_id:'daily_goal',goal:1},{_id:`notification-goal:${user}`,goal:15}]);
  const prefs=defaultNotificationPreferences();
  await db.collection('app_settings').insertOne({_id:`notification-preferences:${user}`,preferences:prefs});
  await db.collection('job_swipes').insertOne({job_url:'https://jobs.test/applied',direction:'applied',applied_at:'2026-12-14T13:00:00Z'});
  const sent=[], send=async(_db,_user,n)=>{sent.push(n);return {sent:1,failed:0};};
  await pollPushEvents(db,user,{now:new Date('2026-12-14T14:00:00Z'),send});
  await pollPushEvents(db,user,{now:new Date('2026-12-14T14:01:00Z'),send});
  const reminders=sent.filter(n=>n.type==='application_reminder');
  assert.equal(reminders.length,1);assert.match(reminders[0].body,/1 of 15/);
  prefs.reminders.enabled=false;
  await db.collection('app_settings').updateOne({_id:`notification-preferences:${user}`},{$set:{preferences:prefs}});
  await pollPushEvents(db,user,{now:new Date('2026-12-14T17:00:00Z'),send});
  assert.equal(sent.filter(n=>n.type==='application_reminder').length,1);
});

test('network alerts follow active employers, keep their own switch, and update when people change', async t => {
  const server = await MongoMemoryServer.create(), client = new MongoClient(server.getUri()); await client.connect();
  t.after(async () => { await client.close(); await server.stop(); });
  const db = client.db('network_alerts'), user = 'network@example.test', now = new Date();
  const { networkAlertCompanies, tickNetworkJobAlerts } = await import('../scripts/network-job-alerts.mjs');
  await db.collection('network_sources').insertMany([
    { _id: 'employer', type: 'company', name: 'Acme' }, { _id: 'event', type: 'event', name: 'Conference' },
    { _id: 'private-map', type: 'company', name: 'Hidden Corp', mapOnly: 'separate-map' },
  ]);
  await db.collection('network_people').insertMany([
    { _id: 'a', company: 'Stripe' }, { _id: 'b', company: 'stripe' },
    { _id: 'c', sourceId: 'employer' }, { _id: 'd', company: 'Archived Corp', archived: true },
    { _id: 'e', company: 'Cold Corp', mapOnly: 'event-map' }, { _id: 'f', sourceId: 'event' },
    { _id: 'g', sourceId: 'private-map' },
  ]);
  assert.deepEqual(await networkAlertCompanies(db), [{ name: 'Acme', connections: 1 }, { name: 'Stripe', connections: 2 }]);
  const preferences = defaultNotificationPreferences(); preferences.networkJobs.enabled = true;
  assert.equal(preferences.jobs.enabled, false, 'network alerts do not require manual job alerts');
  await db.collection('app_settings').insertOne({ _id: `notification-preferences:${user}`, preferences });
  let fail = false;
  const sent = [], send = async (_db, _user, n) => { if (fail) return { sent: 0, failed: 1 }; sent.push(n); return { sent: 1, failed: 0 }; };
  const tick = async () => tickNetworkJobAlerts(db, user, { now, preferences, deliver: (id, n) => deliverEvent(db, user, id, n, { now, send }) });
  const job = (id, company) => db.collection('jobs').insertOne({ _id: new ObjectId(id.padStart(24, '0')), company, title: 'Engineer', job_url: `https://jobs.test/${id}` });
  await job('1', 'Stripe'); await tick(); assert.equal(sent.length, 0, 'no historical job flood');
  await job('2', 'Stripe'); await job('3', 'Acme'); await job('4', 'Unrelated'); await job('5', 'Archived Corp'); await tick();
  assert.equal(sent.length, 1); assert.equal(sent[0].type, 'network_jobs'); assert.equal(sent[0].title, '2 new jobs in your network');
  const batch = await db.collection('push_job_batches').findOne({ userId: user }); assert.equal(batch.source, 'network_jobs');
  assert.deepEqual(batch.jobs.map(j => j.company), ['Stripe', 'Acme']);
  await db.collection('network_people').updateOne({ _id: 'a' }, { $set: { company: 'New Corp' } });
  await db.collection('network_people').updateOne({ _id: 'b' }, { $set: { archived: true } });
  await job('6', 'Stripe'); await job('7', 'New Corp'); await tick();
  assert.equal(sent.length, 2);
  const second = await db.collection('push_job_batches').findOne({ _id: { $ne: batch._id } });
  assert.deepEqual(second.jobs.map(j => j.company), ['New Corp']);
  fail = true; await job('8', 'New Corp'); await tick(); assert.equal(sent.length, 2);
  await db.collection('network_people').updateOne({ _id: 'a' }, { $set: { archived: true } });
  await tick();
  const state = await db.collection('app_settings').findOne({ kind: 'job-alert-state', channel: 'network_jobs' });
  assert.deepEqual(state.pending, [], 'pending jobs are removed when their last connection is archived');
  assert.equal(state.batchId, undefined);
  preferences.networkJobs.enabled = false;
  await job('9', 'Acme'); await tick(); assert.equal(sent.length, 2);
});
