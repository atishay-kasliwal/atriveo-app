export const CATEGORY_LABELS = {
  interviews: 'Interviews', offers: 'Offers', recruiterReplies: 'Recruiter replies', assessments: 'Assessments',
  progress: 'Progress milestones', savedJobs: 'Saved-job follow-ups', luckyHours: 'Lucky Hour',
  agentDrafts: 'Agent drafts', openSource: 'Open source updates', loops: 'Personal reminders',
};
export function defaultNotificationPreferences() {
  return { enabled: true, categories: Object.fromEntries(Object.keys(CATEGORY_LABELS).map(k => [k, true])),
    quiet: { enabled: false, start: 21, end: 9, timeZone: 'America/New_York' },
    reminders: { enabled: true, everyHours: 3, start: 9, end: 21, belowGoalOnly: true },
    networkJobs: { enabled: false, minimum: 1 },
    jobs: { enabled: false, companies: [], roles: [], match: 'any', minimum: 30 } };
}
const object = v => v && typeof v === 'object' && !Array.isArray(v);
export function parseNotificationPreferences(input) {
  if (!object(input)) throw Error('Notification settings must be an object');
  const out = defaultNotificationPreferences();
  for (const key of Object.keys(input)) if (!Object.hasOwn(out, key)) throw Error('Unknown notification setting');
  const bool = (value, fallback) => { if (value === undefined) return fallback; if (typeof value !== 'boolean') throw Error('Expected an on/off setting'); return value; };
  const integer = (v, fallback, min, max) => { if (v === undefined) return fallback; if (!Number.isInteger(v) || v < min || v > max) throw Error(`Choose a number from ${min} to ${max}`); return v; };
  out.enabled = bool(input.enabled, out.enabled);
  for (const name of ['categories', 'quiet', 'reminders', 'jobs', 'networkJobs']) {
    if (input[name] === undefined) continue;
    if (!object(input[name])) throw Error(`Invalid ${name} settings`);
    for (const key of Object.keys(input[name])) if (!Object.hasOwn(out[name], key)) throw Error(`Unknown ${name} setting`);
  }
  for (const key of Object.keys(out.categories)) out.categories[key] = bool(input.categories?.[key], true);
  const q = input.quiet || {}, r = input.reminders || {}, j = input.jobs || {};
  out.quiet.enabled = bool(q.enabled, false);
  out.quiet.start = integer(q.start, 21, 0, 23); out.quiet.end = integer(q.end, 9, 0, 23);
  out.quiet.timeZone = q.timeZone ?? out.quiet.timeZone;
  if (typeof out.quiet.timeZone !== 'string' || out.quiet.timeZone.length > 80) throw Error('Invalid time zone');
  try { new Intl.DateTimeFormat('en', { timeZone: out.quiet.timeZone }); } catch { throw Error('Invalid time zone'); }
  if (out.quiet.enabled && out.quiet.start === out.quiet.end) throw Error('Quiet hours must have different start and end times');
  out.reminders.enabled = bool(r.enabled, true); out.reminders.belowGoalOnly = bool(r.belowGoalOnly, true);
  out.reminders.everyHours = integer(r.everyHours, 3, 1, 12);
  out.reminders.start = integer(r.start, 9, 0, 23); out.reminders.end = integer(r.end, 21, 1, 24);
  if (out.reminders.start >= out.reminders.end) throw Error('Reminder end must be after its start');
  out.networkJobs.enabled = bool(input.networkJobs?.enabled, false);
  out.networkJobs.minimum = integer(input.networkJobs?.minimum, 1, 1, 1000);
  out.jobs.enabled = bool(j.enabled, false); out.jobs.minimum = integer(j.minimum, 30, 1, 1000);
  out.jobs.match = j.match ?? 'any';
  if (!['any', 'all'].includes(out.jobs.match)) throw Error('Choose how company and role filters combine');
  for (const key of ['companies', 'roles']) {
    const list = j[key] ?? [];
    if (!Array.isArray(list) || list.length > 30 || list.some(v => typeof v !== 'string' || !v.trim() || v.trim().length > 80)) throw Error(`Add up to 30 ${key}, each under 80 characters`);
    const seen = new Set();
    out.jobs[key] = list.map(v => v.trim()).filter(v => { const key = v.toLowerCase(); if (seen.has(key)) return false; seen.add(key); return true; });
  }
  return out;
}
export async function readNotificationPreferences(db, userId) {
  const row = await db.collection('app_settings').findOne({ _id: `notification-preferences:${userId}` });
  try { return parseNotificationPreferences(row?.preferences ?? {}); } catch { return defaultNotificationPreferences(); }
}
export function localClock(now, timeZone) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now).map(x => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, hour: +p.hour, minute: +p.minute };
}
export function isQuiet(preferences, now = new Date()) {
  const q = preferences.quiet;
  if (!q.enabled) return false;
  const { hour } = localClock(now, q.timeZone);
  return q.start < q.end ? hour >= q.start && hour < q.end : hour >= q.start || hour < q.end;
}
export function notificationCategory(type = '') {
  if (type === 'interview') return 'interviews';
  if (type === 'offer') return 'offers';
  if (type === 'recruiter_reply') return 'recruiterReplies';
  if (type.startsWith('assessment')) return 'assessments';
  if (type === 'daily_goal' || type.startsWith('progress_')) return 'progress';
  if (type === 'saved_nudge') return 'savedJobs';
  if (type.startsWith('lucky')) return 'luckyHours';
  if (type.startsWith('agent')) return 'agentDrafts';
  if (type === 'oss_week' || type.startsWith('open_source')) return 'openSource';
  if (type.startsWith('loop')) return 'loops';
  return null;
}
export function notificationAllowed(p, type, now = new Date()) {
  if (type === 'test') return true;
  if (!p.enabled || isQuiet(p, now)) return false;
  if (type === 'application_reminder') return p.reminders.enabled;
  if (type === 'network_jobs') return p.networkJobs.enabled;
  if (type === 'new_jobs') return p.jobs.enabled;
  const category = notificationCategory(type);
  return !category || p.categories[category];
}
export function applicationReminder(preferences, { now = new Date(), applied = 0, goal = 15 } = {}) {
  if (!notificationAllowed(preferences, 'application_reminder', now)) return null;
  const r = preferences.reminders, { day, hour, minute } = localClock(now, preferences.quiet.timeZone);
  if (hour < r.start || hour >= r.end || (hour - r.start) % r.everyHours !== 0 || minute >= 30) return null;
  if (r.belowGoalOnly && (goal <= 0 || applied >= goal)) return null;
  return { id: `apply-reminder:${day}:${hour}`, notification: { title: 'A little progress goes a long way',
    body: applied < goal ? `${applied} of ${goal} applications today. Ready to find your next opportunity?` : 'Ready for your next application? Your next opportunity could be waiting.',
    url: '/job-matching', type: 'application_reminder' } };
}
