import { createRequire } from 'node:module';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultNotificationPreferences } from '../scripts/notification-preferences.mjs';
const requireEngine = createRequire(path.join(process.env.PLAYATRIVEO_DIR || path.join(os.homedir(), 'playatriveo'), 'package.json'));
const { chromium } = requireEngine('playwright');
const root = path.resolve('dist-apply');
test('settings navigation, follows, schedules and save errors work on desktop and iPhone widths', async () => {
  const server = http.createServer((req, res) => {
    const requested = path.join(root, new URL(req.url, 'http://localhost').pathname);
    const file = fs.existsSync(requested) && fs.statSync(requested).isFile() ? requested : path.join(root, 'index.html');
    res.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html'); res.end(fs.readFileSync(file));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`, browser = await chromium.launch({ headless: true });
  try {
    fs.mkdirSync('output/settings', { recursive: true });
    for (const width of [1440, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 1000 } }), errors = [];
      page.setDefaultTimeout(8000);
      page.on('pageerror', e => errors.push(e.message));
      let prefs = defaultNotificationPreferences(), failSave = false, failLoad = false, saves = 0;
      await page.route('**/*', async route => {
        const u = new URL(route.request().url());
        if (u.pathname === '/api/auth/me') return route.fulfill({ json: { user: { name: 'Test', email: 'test@example.com' } } });
        if (u.pathname === '/api/progress/preferences') return route.fulfill({ json: { goal: 15, widget: {} } });
        if (u.pathname === '/api/push/preferences') {
          if (route.request().method() === 'POST') {
            saves++;
            if (failSave) return route.fulfill({ status: 503, json: { error: 'Please try saving again.' } });
            prefs = route.request().postDataJSON(); return route.fulfill({ json: prefs });
          }
          return route.fulfill({ status: failLoad ? 503 : 200, json: failLoad ? { error: 'Could not load preferences.' } : prefs });
        }
        if (u.pathname.endsWith('/applications/widget')) return route.fulfill({ json: { days: [], dayKey: '2026-12-14', appliedToday: 7, responseEmailsToday: 2, interviewEmailsToday: 1, reviewCount: 3 } });
        if (u.pathname === '/api/push/network-companies') return route.fulfill({ json: { companies: [{ name: 'Stripe', connections: 2 }, { name: 'Acme', connections: 1 }] } });
        if (u.pathname === '/api/push/config') return route.fulfill({ json: { publicKey: null } });
        if (u.pathname.startsWith('/api/') || u.origin !== base) return route.fulfill({ json: { ok: true, counts: { ready: 0, fillable: 0 }, worker: null } });
        return route.continue();
      });
      await page.goto(base + '/settings');
      await page.getByText('Your preferences sync across devices').waitFor();
      await page.evaluate(() => { document.querySelectorAll('*').forEach(el => { if (el.scrollTop) el.scrollTop = 0; }); window.scrollTo(0, 0); });
      await page.screenshot({ path: `output/settings/notifications-${width}.png`, fullPage: true });
      await page.getByRole('link', { name: 'Job alerts', exact: true }).click();
      await page.getByRole('switch', { name: 'New-job alerts', exact: true }).click();
      await page.getByLabel('Companies', { exact: true }).fill('Stripe'); await page.getByRole('button', { name: 'Add', exact: true }).first().click();
      await page.getByLabel('Roles', { exact: true }).fill('FDE'); await page.getByRole('button', { name: 'Add', exact: true }).last().click();
      await page.getByRole('button', { name: 'Remove Stripe', exact: true }).click();
      await page.getByRole('button', { name: 'Save changes', exact: true }).click();
      await page.getByText('Changes saved', { exact: true }).waitFor();
      assert.equal(prefs.jobs.enabled, true); assert.deepEqual(prefs.jobs.roles, ['FDE']); assert.deepEqual(prefs.jobs.companies, []);
      await page.evaluate(() => { document.querySelectorAll('*').forEach(el => { if (el.scrollTop) el.scrollTop = 0; }); window.scrollTo(0, 0); });
      await page.screenshot({ path: `output/settings/job-alerts-${width}.png`, fullPage: true });
      await page.getByRole('link', { name: 'Apply reminders', exact: true }).click();
      assert.equal(await page.getByLabel('Remind me every', { exact: true }).inputValue(), '3');
      assert.equal(await page.getByLabel('Start at', { exact: true }).inputValue(), '9');
      assert.equal(await page.getByLabel('Stop before', { exact: true }).inputValue(), '21');
      await page.getByLabel('Remind me every', { exact: true }).selectOption('4');
      await page.getByRole('link', { name: 'Notifications', exact: true }).click();
      await page.getByRole('link', { name: 'Apply reminders', exact: true }).click();
      assert.equal(await page.getByLabel('Remind me every', { exact: true }).inputValue(), '4', 'unsaved draft survives section navigation');
      failSave = true;
      await page.getByRole('button', { name: 'Save changes', exact: true }).click(); await page.getByRole('alert').filter({ hasText: 'Please try saving again.' }).waitFor();
      assert.equal(prefs.reminders.everyHours, 3);
      failSave = false;
      await page.getByRole('button', { name: 'Save changes', exact: true }).click(); await page.getByText('Changes saved', { exact: true }).waitFor();
      assert.equal(prefs.reminders.everyHours, 4); assert.equal(saves, 3);
      await page.getByRole('link', { name: 'Network alerts', exact: true }).click();
      await page.getByText('Stripe', { exact: true }).waitFor();
      assert.equal(await page.getByRole('switch', { name: 'Jobs from my network', exact: true }).getAttribute('aria-checked'), 'false');
      await page.getByRole('switch', { name: 'Jobs from my network', exact: true }).click();
      await page.getByRole('button', { name: 'Save changes', exact: true }).click();
      await page.getByText('Changes saved', { exact: true }).waitFor();
      assert.equal(prefs.networkJobs.enabled, true); assert.equal(prefs.networkJobs.minimum, 1);
      await page.evaluate(() => { document.querySelectorAll('*').forEach(el => { if (el.scrollTop) el.scrollTop = 0; }); });
      await page.screenshot({ path: `output/settings/network-alerts-${width}.png`, fullPage: true });
      await page.getByRole('link', { name: 'Apply reminders', exact: true }).click();
      await page.evaluate(() => { document.querySelectorAll('*').forEach(el => { if (el.scrollTop) el.scrollTop = 0; }); window.scrollTo(0, 0); });
      await page.screenshot({ path: `output/settings/reminders-${width}.png`, fullPage: true });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await page.reload(); await page.getByText('Your preferences sync across devices').waitFor();
      assert.equal(await page.getByLabel('Remind me every', { exact: true }).inputValue(), '4');
      failLoad = true; await page.reload(); await page.getByRole('alert').filter({ hasText: 'Could not load preferences.' }).waitFor();
      assert.equal(await page.getByRole('button', { name: 'Save changes' }).isDisabled(), true);
      failLoad = false; await page.getByRole('button', { name: 'Retry', exact: true }).click(); await page.getByText('Your preferences sync across devices').waitFor();
      assert.deepEqual(errors, []); await page.close();
    }
  } finally { await browser.close(); await new Promise(r => server.close(r)); }
});
