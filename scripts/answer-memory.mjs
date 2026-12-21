import crypto from "node:crypto";

// Your answers, remembered: what you typed yourself on application forms, saved by the Atriveo companion (extension) without
// asking, so the same question fills itself next time. Short answers are reused on every form; written answers ("Why us?") only
// for the same company. Your profile still wins for the facts it holds (the extension decides that), and you can edit or delete
// any answer here (the Answers page). Kept in its own collection; applications and the engine's files are never written.

const COLL = "answer_memory";
const MAX_ANSWERS = 5000;
const MAX_BATCH = 80;
const MAX_TEXT = 6000;
const SENSITIVE = ["work_authorization", "sponsorship", "gender", "race_ethnicity", "sexual_orientation", "veteran", "disability", "age", "salary", "legal_attestation", "privacy_notice", "background"];
// Never remembered: secrets, human checks and uploads.
const NEVER_TYPES = new Set(["password", "file", "hidden"]);
const NEVER_LABEL = /pass(word|code)|captcha|one.?time|verification code|security code|\b(ssn|social security)\b|credit card|card number|cvv|routing number|account number/i;

export class AnswerMemoryError extends Error {}
const fail = (m) => { throw new AnswerMemoryError(m); };
const line = (v, max) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const iso = (d) => d.toISOString();

/** Long or multi-line answers are "written": kept for that company only. */
export const isWritten = (fieldType, value) => fieldType === "textarea" || (typeof value === "string" && (value.length > 200 || value.includes("\n")));

function cleanValue(v) {
  if (typeof v === "string") { const s = v.replace(/\r\n?/g, "\n").trim(); return s ? s.slice(0, MAX_TEXT) : null; }
  if (typeof v === "boolean") return v;
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (Array.isArray(v)) { const a = v.map((x) => line(x, 300)).filter(Boolean).slice(0, 30); return a.length ? a : null; }
  return null;
}

/** One answer from the extension, checked; null when it must not be remembered. */
export function cleanAnswer(a, job = {}) {
  if (!a || typeof a !== "object") return null;
  const fingerprint = line(a.fingerprint, 64), label = line(a.label, 300), fieldType = line(a.fieldType, 30) || "text";
  if (!/^[a-f0-9]{8,64}$/.test(fingerprint) || !label) return null;
  if (NEVER_TYPES.has(fieldType) || NEVER_LABEL.test(label)) return null;
  const value = cleanValue(a.value);
  if (value === null) return null;
  const written = isWritten(fieldType, value);
  const companyKey = line(a.companyKey ?? job.companyKey, 120);
  if (written && !companyKey) return null; // a written answer is only ever reused for its own company
  return {
    fingerprint, label, normalizedLabel: line(a.normalizedLabel, 300) || label.toLowerCase(), fieldType,
    options: Array.isArray(a.options) ? a.options.map((o) => line(o, 200)).filter(Boolean).slice(0, 60) : [],
    sensitive: SENSITIVE.includes(a.sensitive) ? a.sensitive : null,
    value, written, scope: written ? "company" : "global", companyKey: written ? companyKey : null,
    company: line(job.company, 160) || null, title: line(job.title, 200) || null, jobUrl: line(job.url, 1000) || null,
  };
}

async function upsertAnswer(collection, key, update) {
  // New writes for the same question and scope share an _id, so concurrent imports and saves cannot insert duplicates.
  const id = crypto.createHash("sha256").update(JSON.stringify([key.fingerprint, key.scope, key.companyKey])).digest("hex");
  const patch = { ...update, $setOnInsert: { ...update.$setOnInsert, _id: id } };
  try {
    return await collection.updateOne(key, patch, { upsert: true });
  } catch (error) {
    if (error?.code !== 11000) throw error;
    const result = await collection.updateOne(key, patch);
    if (!result.matchedCount) throw error;
    return result;
  }
}

/**
 * Save answers you gave (POST /answers/memory). The same question (fingerprint, and company for written answers) keeps one
 * answer: a newer one replaces it, and one you deleted comes back only if you answer it again.
 */
export async function saveAnswers(db, { answers, job = {}, now = new Date() } = {}) {
  if (!Array.isArray(answers)) fail("answers must be a list");
  const clean = answers.slice(0, MAX_BATCH).map((a) => cleanAnswer(a, job)).filter(Boolean);
  const col = db.collection(COLL);
  if (clean.length && (await col.countDocuments({})) >= MAX_ANSWERS) fail(`You already have ${MAX_ANSWERS} saved answers. Delete some on the Answers page first.`);
  let saved = 0, unchanged = 0;
  for (const a of clean) {
    const key = { fingerprint: a.fingerprint, scope: a.scope, companyKey: a.companyKey };
    const prior = await col.findOne(key, { projection: { _id: 1, value: 1, revokedAt: 1 } });
    if (prior && !prior.revokedAt && JSON.stringify(prior.value) === JSON.stringify(a.value)) {
      await col.updateOne({ _id: prior._id }, { $set: { lastSeenAt: iso(now) }, $inc: { uses: 1 } }); unchanged++; continue;
    }
    await upsertAnswer(col, key, {
      $set: { ...a, updatedAt: iso(now), lastSeenAt: iso(now), revokedAt: null, source: "extension" },
      $setOnInsert: { createdAt: iso(now) }, $inc: { uses: 1 },
    });
    saved++;
  }
  return { ok: true, saved, unchanged, skipped: answers.length - clean.length };
}

/** Copy legacy answers without replacing current answers or restoring deleted ones. */
export async function importAnswers(db, { entries, now = new Date() } = {}) {
  if (!Array.isArray(entries) || entries.length > MAX_BATCH) fail(`Send at most ${MAX_BATCH} local answers at a time.`);
  const col = db.collection(COLL);
  let imported = 0, existing = 0, skipped = 0;
  let count = await col.countDocuments({});
  for (const entry of entries) {
    const scope = entry?.scope;
    if (entry?.type !== "answer" || entry.revokedAt || !["global", "company"].includes(scope?.kind)) { skipped++; continue; }
    const companyKey = scope.kind === "company" ? line(scope.companyKey, 120) : null;
    if (scope.kind === "company" && !companyKey) { skipped++; continue; }
    const url = typeof entry.fromApplicationId === "string" && /^https?:\/\//i.test(entry.fromApplicationId) ? entry.fromApplicationId : null;
    const answer = cleanAnswer({ ...entry, label: entry.normalizedLabel, companyKey }, { url });
    if (!answer) { skipped++; continue; }
    const key = { fingerprint: answer.fingerprint, scope: scope.kind, companyKey };
    if (await col.findOne(key, { projection: { _id: 1 } })) { existing++; continue; }
    if (count >= MAX_ANSWERS) { skipped++; continue; }
    const created = typeof entry.createdAt === "string" ? Date.parse(entry.createdAt) : NaN;
    const createdAt = Number.isFinite(created) ? new Date(created).toISOString() : iso(now);
    const result = await upsertAnswer(col, key, {
      $setOnInsert: { ...answer, ...key, createdAt, updatedAt: createdAt, revokedAt: null,
        lastSeenAt: createdAt, uses: 1, source: "local_import" },
    });
    if (result.upsertedCount) { imported++; count++; } else existing++;
  }
  return { ok: true, imported, existing, skipped };
}

const view = (d) => ({ id: d._id, label: d.label, normalizedLabel: d.normalizedLabel, fieldType: d.fieldType, options: d.options || [], value: d.value,
  written: Boolean(d.written), scope: d.scope, companyKey: d.companyKey ?? null, company: d.company ?? null, title: d.title ?? null, jobUrl: d.jobUrl ?? null,
  sensitive: d.sensitive ?? null, source: d.source || "extension", createdAt: d.createdAt, updatedAt: d.updatedAt, uses: d.uses ?? 1, revokedAt: d.revokedAt ?? null, fingerprint: d.fingerprint });

/** Every saved answer, newest first (GET /answers/memory); deleted ones only with `deleted`. */
export async function listAnswers(db, { q = "", deleted = false, limit = MAX_ANSWERS } = {}) {
  const rows = await db.collection(COLL).find(deleted ? {} : { revokedAt: null }).toArray();
  const text = line(q, 100).toLowerCase();
  const picked = rows.filter((d) => !text || `${d.label} ${typeof d.value === "string" ? d.value : JSON.stringify(d.value)} ${d.company || ""}`.toLowerCase().includes(text))
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  return { ok: true, total: picked.length, answers: picked.slice(0, Math.max(1, Math.min(MAX_ANSWERS, limit))).map(view) };
}

/**
 * The saved answers in the companion's own format (its learned answers), for it to fill forms with. Deleted ones are left out.
 * Written answers carry their company, so they are only used there.
 */
export async function answersForCompanion(db) {
  const rows = await db.collection(COLL).find({}).toArray();
  const scopeFor = (d) => d.scope === "company" && d.companyKey ? { kind: "company", companyKey: d.companyKey } : { kind: "global" };
  const removed = rows.filter((d) => d.revokedAt).map((d) => ({ fingerprint: d.fingerprint, scope: scopeFor(d) }));
  return { ok: true, removed, entries: rows.filter((d) => !d.revokedAt).map((d) => ({
    id: `memory:${d._id}`, type: "answer", scope: scopeFor(d),
    createdAt: d.updatedAt || d.createdAt, fromApplicationId: d.jobUrl || "atriveo", revokedAt: null,
    fingerprint: d.fingerprint, normalizedLabel: d.normalizedLabel, fieldType: d.fieldType, canonicalKey: null, sensitive: d.sensitive ?? null, value: d.value,
  })) };
}

/** Change an answer (POST /answers/memory/edit {id, value}). */
export async function editAnswer(db, { id, value, now = new Date() }) {
  const v = cleanValue(value);
  if (!line(id, 80)) fail("An answer id is required");
  if (v === null) fail("The answer cannot be empty. Delete it instead.");
  const col = db.collection(COLL);
  const prior = await col.findOne({ _id: id });
  if (!prior) fail("That answer was not found.");
  const written = isWritten(prior.fieldType, v);
  if (written && prior.scope === "global") fail("A reusable answer must be 200 characters or fewer and fit on one line.");
  const r = await col.updateOne({ _id: id }, { $set: { value: v, written, updatedAt: iso(now) } });
  if (!r.matchedCount) fail("That answer was not found.");
  return { ok: true };
}

/** Delete an answer (kept as deleted, so Undo can bring it back) or restore it (POST /answers/memory/remove {id, restore?}). */
export async function removeAnswer(db, { id, restore = false, now = new Date() }) {
  if (!line(id, 80)) fail("An answer id is required");
  const r = await db.collection(COLL).updateOne({ _id: id }, { $set: { revokedAt: restore ? null : iso(now) } });
  if (!r.matchedCount) fail("That answer was not found.");
  return { ok: true };
}
