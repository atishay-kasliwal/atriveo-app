import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultNotificationPreferences, parseNotificationPreferences, applicationReminder, notificationAllowed } from '../scripts/notification-preferences.mjs';
import { matchesJobAlert, uniqueMatchingJobs } from '../scripts/job-alerts.mjs';

test('settings validate bounds, booleans, time zones and normalized follow lists', () => {
  const defaults = defaultNotificationPreferences();
  assert.deepEqual(defaults.reminders, { enabled: true, everyHours: 3, start: 9, end: 21, belowGoalOnly: true });
  const prefs = parseNotificationPreferences({ jobs: { companies: [' Stripe ', 'stripe'], roles: ['FDE'], minimum: 30 } });
  assert.deepEqual(prefs.jobs.companies, ['Stripe']);
  for (const invalid of [{ enabled: 'yes' }, { networkJobs: { enabled: 'yes' } }, { networkJobs: { minimum: 0 } }, { quiet: { timeZone: 'invalid' } }, { reminders: { everyHours: 0 } }, { reminders: { start: 21, end: 9 } }, { quiet: { enabled: true, start: 9, end: 9 } }, { jobs: { minimum: 1001 } }, { jobs: { companies: [1] } }, { categories: { madeUp: true } }]) assert.throws(() => parseNotificationPreferences(invalid));
});
test('three-hour reminders respect goal, window, quiet hours, category opt-out and DST', () => {
  const p = defaultNotificationPreferences();
  const reminder = date => applicationReminder(p, { now: new Date(date), applied: 7, goal: 15 });
  assert.match(reminder('2026-12-14T14:00:00Z').id, /:9$/);
  assert.match(reminder('2026-12-14T17:00:00Z').id, /:12$/);
  for (const date of ['2026-12-14T13:59:00Z', '2026-12-14T15:00:00Z', '2026-12-15T02:00:00Z', '2026-12-14T14:30:00Z']) assert.equal(reminder(date), null);
  assert.equal(applicationReminder(p, { now: new Date('2026-12-14T14:00:00Z'), applied: 15, goal: 15 }), null);
  assert.match(reminder('2026-03-08T13:00:00Z').id, /:9$/);
  assert.match(reminder('2026-11-01T14:00:00Z').id, /:9$/);
  p.quiet = { enabled: true, start: 21, end: 10, timeZone: 'America/New_York' };
  assert.equal(reminder('2026-12-14T14:00:00Z'), null);
  p.enabled = false;
  assert.equal(notificationAllowed(p, 'offer'), false);
  assert.equal(notificationAllowed(p, 'network_jobs'), false);
  assert.equal(notificationAllowed(p, 'test'), true);
});
test('every notification category can be disabled independently', () => {
  const types = { interview: 'interviews', offer: 'offers', recruiter_reply: 'recruiterReplies', assessment_deadline: 'assessments', progress_half: 'progress', daily_goal: 'progress', saved_nudge: 'savedJobs', lucky_start: 'luckyHours', agent_draft: 'agentDrafts', oss_week: 'openSource', loop_reminder: 'loops' };
  for (const [type, category] of Object.entries(types)) {
    const p = defaultNotificationPreferences(); p.categories[category] = false;
    assert.equal(notificationAllowed(p, type), false, type);
  }
});
test('job filters combine company and role lists without treating FDE as Solutions Engineer', () => {
  const rule = { companies: ['Stripe'], roles: ['FDE'], match: 'all' };
  assert.equal(matchesJobAlert({ company: 'stripe', title: 'Senior Forward-Deployed Engineer' }, rule), true);
  assert.equal(matchesJobAlert({ company: 'Stripe', title: 'Solutions Engineer' }, rule), false);
  assert.equal(matchesJobAlert({ company: 'Other', title: 'FDE' }, rule), false);
  assert.equal(matchesJobAlert({ company: 'Other', title: 'FDE' }, { ...rule, match: 'any' }), true);
  assert.equal(matchesJobAlert({ company: 'Other', title: 'Anything' }, { ...rule, companies: [], roles: [] }), true);
  const jobs = [{ company: 'Stripe', title: 'FDE', job_url: 'https://jobs.test/1' }, { company: 'Stripe', title: 'FDE', job_url: 'https://jobs.test/1' }, { company: 'Stripe', title: 'FDE', job_url: 'javascript:alert(1)' }];
  assert.equal(uniqueMatchingJobs(jobs, rule).length, 1);
});
