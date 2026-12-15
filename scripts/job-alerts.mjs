import { createHash } from 'node:crypto';
import { ObjectId } from 'mongodb';
import { notificationAllowed } from './notification-preferences.mjs';

const normalized = value => String(value || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
export function matchesJobAlert(job, rule) {
  const company = normalized(job.company), title = normalized(job.title);
  const companies = rule.companies.map(normalized), roles = rule.roles.map(normalized);
  const c = companies.some(name => company === name);
  const r = roles.some(role => role === 'fde' ? /\bfde\b|\bforward deployed\b/.test(title) : ` ${title} `.includes(` ${role} `));
  if (!companies.length && !roles.length) return true;
  if (rule.match === 'all') return (!companies.length || c) && (!roles.length || r);
  return c || r;
}
export function uniqueMatchingJobs(jobs, rule) {
  const seen = new Set();
  return jobs.filter(job => {
    if (typeof job.job_url !== 'string' || !/^https?:\/\//.test(job.job_url) || seen.has(job.job_url) || !matchesJobAlert(job, rule)) return false;
    seen.add(job.job_url); return true;
  }).map(job => ({ job_url: job.job_url, company: String(job.company || 'Company').slice(0, 120), title: String(job.title || 'Role').slice(0, 160) }));
}
/** Insert cursor (not mutable scrape timestamps), persisted batches, and a lease prevent historical floods and duplicate delivery. */
export async function tickJobAlerts(db, userId, { now = new Date(), preferences, deliver, channel = 'new_jobs', rule = preferences.jobs } = {}) {
  if (!rule.enabled) return;
  const signature = createHash('sha256').update(JSON.stringify(channel === 'network_jobs' ? preferences.networkJobs : rule)).digest('hex').slice(0, 20);
  const stateId = channel === 'new_jobs' ? `job-alerts:${userId}:${signature}` : `job-alerts:${userId}:${channel}:${signature}`, states = db.collection('app_settings');
  let state = await states.findOne({ _id: stateId });
  if (!state) {
    const latest = await db.collection('jobs').find({ _id: { $type: 'objectId' } }, { projection: { _id: 1 } }).sort({ _id: -1 }).limit(1).toArray();
    await states.updateOne({ _id: stateId }, { $setOnInsert: { kind: 'job-alert-state', userId, channel, cursor: latest[0]?._id || ObjectId.createFromTime(Math.floor(+now / 1000)), pending: [] } }, { upsert: true });
    return; // Monitoring begins here; enabling an alert never announces the historical database.
  }
  if (!notificationAllowed(preferences, channel, now)) return;
  const claim = await states.updateOne({ _id: stateId, $or: [{ leaseUntil: { $exists: false } }, { leaseUntil: { $lte: now } }] }, { $set: { leaseUntil: new Date(+now + 120000) } });
  if (!claim.modifiedCount) return;
  try {
    state = await states.findOne({ _id: stateId });
    // Network employers change independently of alert preferences. Keep the cursor, but remove jobs for employers no longer followed.
    if (channel === 'network_jobs') {
      const filtered = rule.companies.length ? uniqueMatchingJobs(state.pending, rule) : [];
      if (filtered.length !== state.pending.length) {
        await states.updateOne({ _id: stateId }, { $set: { pending: filtered }, $unset: { batchId: '' } });
        state = { ...state, pending: filtered, batchId: undefined };
      }
    }
    if (!state.batchId) {
      const docs = await db.collection('jobs').find({ _id: { $gt: state.cursor, $type: 'objectId' } }, { projection: { job_url: 1, title: 1, company: 1 } }).sort({ _id: 1 }).limit(1000).toArray();
      const matching = channel === 'network_jobs' && !rule.companies.length ? [] : uniqueMatchingJobs(docs, rule);
      // A later scrape of an already-stored URL is not a newly discovered job.
      const old = matching.length ? await db.collection('jobs').find({ job_url: { $in: matching.map(j => j.job_url) }, _id: { $lte: state.cursor } }, { projection: { job_url: 1 } }).toArray() : [];
      const known = new Set(old.map(j => j.job_url));
      const pending = uniqueMatchingJobs([...state.pending, ...matching.filter(j => !known.has(j.job_url))], rule);
      const cursor = docs.at(-1)?._id || state.cursor;
      const next = { cursor, pending };
      if (pending.length >= rule.minimum) {
        next.batchId = createHash('sha256').update(`${stateId}:${pending.map(j => j.job_url).sort().join('\n')}`).digest('hex').slice(0, 32);
        await db.collection('push_job_batches').createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
        await db.collection('push_job_batches').updateOne({ _id: next.batchId, userId }, { $setOnInsert: { source: channel, jobs: pending, createdAt: now, expiresAt: new Date(+now + 90 * 86400000) } }, { upsert: true });
      }
      await states.updateOne({ _id: stateId }, { $set: next });
      state = { ...state, ...next };
    }
    if (state.batchId) {
      const jobs = state.pending, companies = [...new Set(jobs.map(j => j.company))];
      const label = rule.roles.length === 1 && (!rule.companies.length || rule.match === 'all') ? ` ${rule.roles[0]}` : '';
      await deliver(`new-jobs:${state.batchId}`, { title: channel === 'network_jobs' ? `${jobs.length} new jobs in your network` : `${jobs.length} new${label} jobs`,
        body: `${channel === 'network_jobs' ? 'You have connections at these companies. ' : ''}Across ${companies.length} ${companies.length === 1 ? 'company' : 'companies'}: ${companies.slice(0, 3).join(', ')}${companies.length > 3 ? ' and more' : ''}.`,
        type: channel, url: `/job-alerts?batch=${state.batchId}` });
      const sent = await db.collection('push_deliveries').findOne({ _id: `${userId}:new-jobs:${state.batchId}`, sentAt: { $exists: true } });
      if (sent) await states.updateOne({ _id: stateId }, { $set: { pending: [] }, $unset: { batchId: '' } });
    }
  } finally { await states.updateOne({ _id: stateId }, { $unset: { leaseUntil: '' } }); }
}
