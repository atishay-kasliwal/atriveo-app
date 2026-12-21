import test from 'node:test'; import assert from 'node:assert/strict';
import { saveAnswers, listAnswers, answersForCompanion, editAnswer, removeAnswer, importAnswers, cleanAnswer, isWritten } from '../scripts/answer-memory.mjs';

// A small in-memory collection: enough of find / findOne / updateOne (upsert, $set, $setOnInsert, $inc) / countDocuments.
function fakeDb() {
  const docs = [];
  const match = (d, q) => Object.entries(q).every(([k, v]) => (d[k] ?? null) === v);
  const col = {
    find: (q = {}) => ({ toArray: async () => docs.filter((d) => match(d, q)).map((d) => structuredClone(d)) }),
    findOne: async (q) => { const d = docs.find((x) => match(x, q)); return d ? structuredClone(d) : null; },
    countDocuments: async () => docs.length,
    updateOne: async (q, u, o = {}) => {
      let d = docs.find((x) => match(x, q));
      const inserted = !d;
      if (inserted) { if (!o.upsert) return { matchedCount: 0 }; d = { ...q, ...(u.$setOnInsert || {}) }; docs.push(d); }
      Object.assign(d, u.$set || {}); for (const [k, n] of Object.entries(u.$inc || {})) d[k] = (d[k] || 0) + n;
      return { matchedCount: inserted ? 0 : 1, upsertedCount: inserted ? 1 : 0 };
    },
  };
  return { docs, collection: () => col };
}
const fp = (n) => String(n).padStart(24, 'a');
const job = { company: 'Example Robotics', companyKey: 'examplerobotics', title: 'Engineer', url: 'https://jobs.example.test/1' };
const t0 = new Date('2026-12-21T15:00:00Z'), t1 = new Date('2026-12-22T15:00:00Z');

test('short answers are kept for every form, written ones for their company; the same question keeps one answer', async () => {
  const db = fakeDb();
  const r = await saveAnswers(db, { job, now: t0, answers: [
    { fingerprint: fp(1), label: 'Favorite programming paradigm?', normalizedLabel: 'favorite programming paradigm', fieldType: 'text', value: 'Functional' },
    { fingerprint: fp(2), label: 'Why do you want to work here?', fieldType: 'textarea', value: 'Because of the team.\nAnd the mission.' },
    { fingerprint: fp(3), label: 'Gender', fieldType: 'select', sensitive: 'gender', value: 'Male', options: ['Male', 'Female', 'Decline'] },
  ] });
  assert.deepEqual(r, { ok: true, saved: 3, unchanged: 0, skipped: 0 });
  const { answers } = await listAnswers(db);
  const why = answers.find((a) => a.label.startsWith('Why'));
  assert.deepEqual([why.scope, why.companyKey, why.written], ['company', 'examplerobotics', true]);
  const fav = answers.find((a) => a.label.startsWith('Favorite'));
  assert.deepEqual([fav.scope, fav.companyKey, fav.company, fav.jobUrl], ['global', null, 'Example Robotics', 'https://jobs.example.test/1']);
  assert.equal(answers.find((a) => a.label === 'Gender').sensitive, 'gender');
  // Again, same answer: unchanged; a new answer replaces the old one (one per question).
  assert.deepEqual(await saveAnswers(db, { job, now: t1, answers: [{ fingerprint: fp(1), label: 'Favorite programming paradigm?', value: 'Functional' }] }), { ok: true, saved: 0, unchanged: 1, skipped: 0 });
  await saveAnswers(db, { job, now: t1, answers: [{ fingerprint: fp(1), label: 'Favorite programming paradigm?', value: 'Logic' }] });
  const after = (await listAnswers(db)).answers.filter((a) => a.label.startsWith('Favorite'));
  assert.deepEqual(after.map((a) => [a.value, a.uses]), [['Logic', 3]]);
  // A written answer for another company is its own answer.
  await saveAnswers(db, { job: { ...job, company: 'Sample Labs', companyKey: 'samplelabs' }, now: t1, answers: [{ fingerprint: fp(2), label: 'Why do you want to work here?', fieldType: 'textarea', value: 'Sample Labs builds tools I use.' }] });
  assert.equal((await listAnswers(db)).answers.filter((a) => a.label.startsWith('Why')).length, 2);
});

test('never remembered: passwords, codes, uploads, empty answers, a written answer with no company, bad input', async () => {
  const db = fakeDb();
  const r = await saveAnswers(db, { job: { company: 'X' }, now: t0, answers: [
    { fingerprint: fp(4), label: 'Create a password', fieldType: 'password', value: 'hunter2' },
    { fingerprint: fp(5), label: 'Enter the verification code', fieldType: 'text', value: '123456' },
    { fingerprint: fp(6), label: 'Resume', fieldType: 'file', value: 'resume.pdf' },
    { fingerprint: fp(7), label: 'Anything else?', fieldType: 'text', value: '   ' },
    { fingerprint: fp(8), label: 'Why us?', fieldType: 'textarea', value: 'Long answer' },
    { fingerprint: 'not-hex!', label: 'Bad', value: 'x' }, null, 'junk',
    { fingerprint: fp(9), label: 'Years of Python', fieldType: 'number', value: 4 },
  ] });
  assert.deepEqual(r, { ok: true, saved: 1, unchanged: 0, skipped: 8 });
  assert.deepEqual((await listAnswers(db)).answers.map((a) => [a.label, a.value]), [['Years of Python', 4]]);
  await assert.rejects(() => saveAnswers(db, { answers: 'nope' }), /must be a list/);
  assert.equal(isWritten('text', 'x'.repeat(201)), true); assert.equal(isWritten('text', 'short'), false);
  assert.equal(cleanAnswer({ fingerprint: fp(1), label: 'Card number', value: '4111' }), null);
});

test('edit, delete and undo; deleted answers leave the companion until you answer again', async () => {
  const db = fakeDb();
  await saveAnswers(db, { job, now: t0, answers: [{ fingerprint: fp(1), label: 'Favorite paradigm', normalizedLabel: 'favorite paradigm', fieldType: 'text', value: 'Functional' },
    { fingerprint: fp(2), label: 'Why us?', fieldType: 'textarea', value: 'The mission.' }] });
  const { entries } = await answersForCompanion(db);
  assert.deepEqual(entries.map((e) => [e.type, e.scope, e.fingerprint, e.value, e.canonicalKey, e.revokedAt]).sort(), [
    ['answer', { kind: 'company', companyKey: 'examplerobotics' }, fp(2), 'The mission.', null, null],
    ['answer', { kind: 'global' }, fp(1), 'Functional', null, null]].sort());
  assert.match(entries[0].id, /^memory:/);
  const id = (await listAnswers(db)).answers.find((a) => a.label === 'Favorite paradigm').id;
  await editAnswer(db, { id, value: 'Declarative' });
  assert.equal((await listAnswers(db)).answers.find((a) => a.id === id).value, 'Declarative');
  await assert.rejects(() => editAnswer(db, { id, value: '  ' }), /cannot be empty/);
  await removeAnswer(db, { id, now: t1 });
  assert.equal((await answersForCompanion(db)).entries.length, 1);
  assert.equal((await listAnswers(db, { deleted: true })).answers.find((a) => a.id === id).revokedAt, t1.toISOString());
  await removeAnswer(db, { id, restore: true });
  assert.equal((await answersForCompanion(db)).entries.length, 2);
  await removeAnswer(db, { id });
  await saveAnswers(db, { job, now: t1, answers: [{ fingerprint: fp(1), label: 'Favorite paradigm', value: 'Declarative' }] });
  assert.equal((await answersForCompanion(db)).entries.length, 2, 'answering it again brings it back');
  await assert.rejects(() => removeAnswer(db, { id: 'nope' }), /not found/);
  assert.equal((await listAnswers(db, { q: 'mission' })).total, 1);
});


test('import preserves local scope and never overwrites or restores an existing answer', async () => {
  const db = fakeDb();
  const entry = (n, scope = { kind: 'global' }) => ({
    fingerprint: fp(n), type: 'answer', normalizedLabel: 'Favorite editor',
    value: 'Local editor', scope, createdAt: t0.toISOString(),
  });
  await saveAnswers(db, { answers: [{ fingerprint: fp(1), label: 'Favorite editor', value: 'Current editor' }] });
  const current = (await listAnswers(db)).answers[0];
  const entries = [entry(1), entry(2, { kind: 'company', companyKey: 'example' }),
    { ...entry(3), fieldType: 'textarea' }, { ...entry(4), normalizedLabel: 'Password' }];
  assert.deepEqual(await importAnswers(db, { entries, now: t1 }), { ok: true, imported: 1, existing: 1, skipped: 2 });
  const local = (await listAnswers(db)).answers.find(a => a.fingerprint === fp(2));
  assert.deepEqual([local.scope, local.companyKey, local.createdAt, local.source], ['company', 'example', t0.toISOString(), 'local_import']);
  await removeAnswer(db, { id: local.id });
  assert.deepEqual(await importAnswers(db, { entries }), { ok: true, imported: 0, existing: 2, skipped: 2 });
  const companion = await answersForCompanion(db);
  assert.deepEqual(companion.entries.map(a => a.value), ['Current editor']);
  assert.deepEqual(companion.removed, [{ fingerprint: fp(2), scope: { kind: 'company', companyKey: 'example' } }]);
  await assert.rejects(() => editAnswer(db, { id: current.id, value: 'first\nsecond' }), /fit on one line/);
});
