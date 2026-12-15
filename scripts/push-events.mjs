import { ensurePushIndexes, sendPushNotification } from './web-push.mjs';
import { widgetProgress } from './widget-progress.mjs';
import { listAssessments } from './assessments.mjs';
import { pushSchedule, scheduledPushes } from './push-scheduled.mjs';
import { ensureLoopsIndexes, tickReminders as tickLoopReminders } from './loops.mjs';
import { buildMessage, nyParts, reached, readGoal, streakOf } from './phone-summary.mjs';
import { tickSavedNudges } from './saved-nudges.mjs';
import { applicationReminder, readNotificationPreferences, notificationAllowed } from './notification-preferences.mjs';
import { tickNetworkJobAlerts } from './network-job-alerts.mjs';
import { tickJobAlerts } from './job-alerts.mjs';
import { tickLucky } from './lucky-routes.mjs';

export function inboxPush(event) {
  if (!['interview', 'offer'].includes(event.kind) || ['dismissed', 'undone', 'ignored'].includes(event.state)) return null;
  // Like a mail notification: who it is from on top, what it is about underneath.
  const company = String(event.companies?.[0] || event.from?.replace(/<.*>/, '').replace(/"/g, '').trim() || '').slice(0, 80);
  const what = event.kind === 'offer' ? 'Offer' : 'Interview';
  const detail = String(event.titles?.[0] || event.subject || '').replace(/\s+/g, ' ').trim().slice(0, 140);
  return { title: company || `${what} detected`, body: detail ? `${what}: ${detail}` : `${what} detected`, type: event.kind, url: event.applicationId ? `/applied/${encodeURIComponent(event.applicationId)}` : '/applied' };
}
export async function deliverEvent(db, userId, id, notification, { now = new Date(), send = sendPushNotification } = {}) {
  const preferences = await readNotificationPreferences(db, userId);
  if (!notificationAllowed(preferences, notification.type, now)) {
    await db.collection('push_deliveries').updateOne({ _id: `${userId}:${id}` }, { $setOnInsert: { sentAt: now, silent: true, expiresAt: new Date(+now + 90 * 86400000) } }, { upsert: true });
    return;
  }
  const _id = `${userId}:${id}`;
  const deliveries = db.collection('push_deliveries');
  let claim;
  try {
    claim = await deliveries.updateOne({ _id, sentAt: { $exists: false }, $or: [{ leaseUntil: { $exists: false } }, { leaseUntil: { $lte: now } }] }, { $set: { leaseUntil: new Date(+now + 120000), expiresAt: new Date(+now + 90 * 86400000) } }, { upsert: true });
  } catch (e) { if (e.code === 11000) return; throw e; }
  if (!claim.modifiedCount && !claim.upsertedCount) return;
  const result = await send(db, userId, { ...notification, tag: id });
  // Accepted devices are not repeated when another device has a transient failure.
  if (result.sent || !result.failed) await deliveries.updateOne({ _id }, { $set: { sentAt: now } });
}
export async function pollPushEvents(db, userId, { now = new Date(), send = sendPushNotification } = {}) {
  await ensurePushIndexes(db);
  if (!await db.collection('push_subscriptions').findOne({ userId })) return;
  // Start at opt-in, no historical notification flood. Persist across restarts.
  const stateId = `push-events:${userId}`;
  await db.collection('app_settings').updateOne({ _id: stateId }, { $setOnInsert: { since: now.toISOString() } }, { upsert: true });
  const state = await db.collection('app_settings').findOne({ _id: stateId });
  const since = state.since > new Date(+now - 7 * 86400000).toISOString() ? state.since : new Date(+now - 7 * 86400000).toISOString();
  const events = await db.collection('inbox_events').find({ receivedAt: { $gte: since }, kind: { $in: ['interview', 'offer'] } }).toArray();
  for (const event of events) {
    const notification = inboxPush(event);
    if (notification) await deliverEvent(db, userId, `inbox:${event._id}:${event.kind}`, notification, { now, send });
  }
  const replies = await db.collection('outreach').find({ 'reply.at': { $gte: since } }).toArray();
  for (const record of replies) await deliverEvent(db, userId, `reply:${record._id}`, {
    title: String(record.company || 'A recruiter').slice(0, 100), body: 'Replied to your outreach', type: 'recruiter_reply', url: `/outreach?id=${encodeURIComponent(record._id)}`,
  }, { now, send });
  const [progress, goal] = await Promise.all([widgetProgress(db, { now, fullHistory: true }), readGoal(db)]);
  const preferences = await readNotificationPreferences(db, userId);
  const reminderGoal = await db.collection('app_settings').findOne({ _id: `notification-goal:${userId}` });
  const reminder = applicationReminder(preferences, { now, applied: progress.appliedToday, goal: reminderGoal?.goal ?? goal });
  if (reminder) await deliverEvent(db, userId, reminder.id, reminder.notification, { now, send });
  await tickJobAlerts(db, userId, { now, preferences, deliver: (id, notification) => deliverEvent(db, userId, id, notification, { now, send }) });
  await tickNetworkJobAlerts(db, userId, { now, preferences, deliver: (id, notification) => deliverEvent(db, userId, id, notification, { now, send }) });
  // The same milestones as the ntfy messages (first of the day, halfway, goal, twice, four times, personal best, streak), each once a day.
  if (goal > 0) {
    const { hour } = nyParts(now), day = progress.dayKey;
    const history = (progress.days ?? []).map((d) => ({ day: d.day, applied: d.applied }));
    const best = Math.max(0, ...history.filter((d) => d.day !== day).map((d) => d.applied));
    const streak = streakOf(history, day, goal, progress.appliedToday, { includeToday: true });
    const ctx = { day, applied: progress.appliedToday, goal, best, streak };
    // "goal" keeps the id the goal push always had, so a day that already had it is not sent it again.
    const idOf = (k) => `${k === "m1" ? "goal" : k}:${day}`, push = (k) => { const m = buildMessage(k, ctx); return { title: m.title, body: m.message, url: '/job-matching', type: k === "m1" ? 'daily_goal' : `progress_${k}` }; };
    const r = hour >= 7 && hour < 23 ? reached(ctx) : { tiers: [], extra: [] }, extra = r.extra;
    const tiers = hour < 19 ? r.tiers : r.tiers.filter((k) => k.startsWith("m"));
    for (const k of tiers.slice(0, -1)) await db.collection('push_deliveries').updateOne({ _id: `${userId}:${idOf(k)}` }, { $setOnInsert: { sentAt: now, silent: true, expiresAt: new Date(+now + 90 * 86400000) } }, { upsert: true });
    for (const k of [...tiers.slice(-1), ...extra]) await deliverEvent(db, userId, idOf(k), push(k), { now, send });
  }
  const schedule = pushSchedule(now);
  const assessments = schedule.assessmentStage ? await listAssessments(db, { now: +now }) : [];
  for (const { id, notification } of scheduledPushes({ now, assessments })) await deliverEvent(db, userId, id, notification, { now, send });
  // Saved jobs not applied to yet: 3, 6 and 13 hours after saving (scripts/saved-nudges.mjs).
  await tickSavedNudges(db, userId, { now, deliver: (id, notification) => deliverEvent(db, userId, id, notification, { now, send }) }).catch(() => {});
  // Lucky hours: 15 minutes before, the start, 15 minutes left, and the end of today's window (scripts/lucky-routes.mjs).
  await tickLucky(db, { now, deliver: (id, notification) => deliverEvent(db, userId, id, notification, { now, send }) }).catch(() => {});
  // Open source: on Sundays, once, what the weekly check found for you to decide (scripts/open-source.mjs).
  await import('./open-source.mjs').then(({ tickOpenSourceWeek }) => tickOpenSourceWeek(db, { now, deliver: (id, notification) => deliverEvent(db, userId, id, notification, { now, send }) })).catch(() => {});
  // Agent workflow: each new draft from Dots or Muse, once, so you can approve it from the phone (scripts/agent-workflow.mjs).
  await import('./agent-workflow.mjs').then(({ tickAgentDrafts }) => tickAgentDrafts(db, { now, deliver: (id, notification) => deliverEvent(db, userId, id, notification, { now, send }) })).catch(() => {});
  // Loops: reminders for confirmed intentions that are still open (scripts/loops.mjs).
  await ensureLoopsIndexes(db).catch(() => {});
  await tickLoopReminders(db, userId, { now, send }).catch(() => {});
}
export function startPushEvents({ withMongo, log }) {
  const userId = process.env.PUSH_EVENT_USER_ID?.trim().toLowerCase();
  if (!userId || !process.env.VAPID_PRIVATE_KEY || !process.env.VAPID_PUBLIC_KEY || !process.env.VAPID_SUBJECT || !process.env.MONGO_URI) return;
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try { await withMongo(db => pollPushEvents(db, userId)); }
    catch { log('Web Push event delivery failed; will retry next minute.'); }
    finally { running = false; }
  };
  const timer = setInterval(tick, 60000); timer.unref(); void tick();
}
