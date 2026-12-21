import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

const requireEngine = createRequire(path.join(process.env.PLAYATRIVEO_DIR || path.join(os.homedir(), 'playatriveo'), 'package.json'));
const { chromium } = requireEngine('playwright');
const origin = 'https://apply.atriveo.test';
const date = '2026-12-21T15:00:00Z';

test('Answers supports searching, editing, deletion, restore, and Companion import', async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 850 } });
  page.setDefaultTimeout(8000);
  const answers = [{
    id: '1', label: 'Which editor do you prefer?', value: 'Vim', scope: 'global',
    fieldType: 'text', options: [], company: 'Example', title: 'Engineer', source: 'extension', createdAt: date, updatedAt: date,
  }];
  await page.addInitScript(() => window.addEventListener('message', ({ data }) => {
    if (data?.source !== 'workspace' || data.channel !== 'atriveo-companion-v1') return;
    if (data.action === 'IMPORT_ANSWER_MEMORY' || data.action === 'SYNC_ANSWER_MEMORY' || data.action === 'PING') {
      window.postMessage({ channel: data.channel, source: 'extension', id: data.id, ok: true, answerImport: true, imported: 2, existing: 1, skipped: 0 }, location.origin);
    }
  }));
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/api/auth/me') return route.fulfill({ json: { user: { name: 'Test Applicant', email: 'test@example.org' } } });
    if (url.pathname === '/tailor/answers/memory') return route.fulfill({ json: { ok: true, answers } });
    if (url.pathname === '/tailor/answers/memory/edit' || url.pathname === '/tailor/answers/memory/remove') {
      const { id, value, restore } = route.request().postDataJSON();
      assert.equal(id, '1');
      if (url.pathname.endsWith('/edit')) answers[0].value = value;
      else answers[0].revokedAt = restore ? null : date;
      return route.fulfill({ json: { ok: true } });
    }
    if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/tailor/')) return route.fulfill({ json: { ok: true } });
    const requested = path.join('dist-apply', url.pathname);
    const file = fs.existsSync(requested) && fs.statSync(requested).isFile() ? requested : 'dist-apply/index.html';
    return route.fulfill({ path: file });
  });
  await page.goto(`${origin}/answers`);
  await page.getByRole('heading', { name: 'Which editor do you prefer?' }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  await page.getByRole('searchbox', { name: 'Search answers' }).fill('some other question');
  await page.getByText('No matching answers.').waitFor();
  await page.getByRole('searchbox', { name: 'Search answers' }).fill('Example');
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.getByRole('textbox', { name: 'Answer', exact: true }).fill('Emacs');
  await page.getByRole('button', { name: 'Save answer' }).click();
  await page.getByText('Emacs', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByText('No matching answers.').waitFor();
  await page.getByRole('checkbox', { name: 'Show deleted' }).check();
  await page.getByRole('button', { name: 'Restore' }).click();
  await page.getByText('No matching answers.').waitFor();
  await page.getByRole('checkbox', { name: 'Show deleted' }).uncheck();
  await page.getByText('Emacs', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Import local answers' }).click();
  await page.getByText('2 imported · 1 already in Atriveo · 0 skipped').waitFor();
});
