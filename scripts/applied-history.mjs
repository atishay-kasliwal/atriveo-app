import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { appliedItems, appliedCounts, dayKeyOf, shiftDay } from "./applied-core.mjs";
import { trackOf } from "./applications-analytics.mjs";

// Everything you applied to, in one list: applications Atriveo tracked, plus jobs you marked applied ("I applied" in the
// extension or Matching), each with what the employers' emails said afterwards. The Stats history only has the first kind.

const OUTCOMES = ["rejected", "assessment", "interview", "offer"];
const MARKS = "applied_outcomes";
// "Reached out on LinkedIn?" on Today's applied table: only your own click sets it (no guessing from Network).
const REACH = "applied_reachout";
const KEY_RE = /^(a:[\w-]{1,80}|j:[a-f0-9]{12})$/;
const SUFFIX = /\b(incorporated|inc|llc|ltd|limited|corp|corporation|co|company|plc|gmbh|the)\b/g;
export const companyKey = (name) => String(name || "").toLowerCase().replace(/&/g, " and ").replace(SUFFIX, " ").replace(/[^a-z0-9]+/g, "");
const iso = (v) => { const t = Date.parse(v); return Number.isFinite(t) ? new Date(t).toISOString() : null; };
const swipeKey = (url) => `j:${crypto.createHash("sha1").update(String(url)).digest("hex").slice(0, 12)}`;

/** A link you can open (http/https), else null: a resume-builder record's key can be "pasted:<id>" or "track:<track>:<time>". */
const webUrl = (url) => { try { const u = new URL(url); return (u.protocol === "https:" || u.protocol === "http:") && u.hostname ? u.href : null; } catch { return null; } };
function hostLabel(url) {
  const web = webUrl(url);
  return web ? new URL(web).hostname.replace(/^www\./, "") : "a job posting";
}
// Resumes built from a pasted job description (the Resumes tab): Mongo builder_resumes, PDF in OUT_ROOT/pasted/<id>/ (resume-builder.mjs).
const PASTED = "builder_resumes";
const OUT_ROOT = () => process.env.TAILOR_OUT_ROOT?.trim() || path.join(os.homedir(), "Documents", "tailored-resumes");
const pastedIdOf = (ref) => /^pasted:([a-f0-9]{6,40})$/.exec(String(ref || ""))?.[1] ?? null;
const pastedPdf = (id) => path.join(OUT_ROOT(), "pasted", id, "Atishay Kasliwal.pdf");
const tidyPlace = (v) => (typeof v === "string" ? v.replace(/[\s,;·-]+$/, "").trim() || null : null);

/** The employer's mail about one application: events whose company is this one, received after it was sent. */
function eventsFor(row, events, appId) {
  const key = companyKey(row.company);
  const from = Date.parse(row.appliedAt) - 86400000;
  return events.filter((e) => {
    if (!OUTCOMES.includes(e.kind) || e.state === "dismissed" || e.state === "undone") return false;
    if (appId && e.match === appId) return true;
    return Boolean(key) && Date.parse(e.receivedAt) >= from && (e.companies || []).some((c) => companyKey(c) === key);
  }).sort((a, b) => Date.parse(a.receivedAt) - Date.parse(b.receivedAt));
}

export function buildAppliedRows({ applications, swipes, jobs, events, marks = [], reachouts = [], pasted = [] }) {
  const markBy = new Map(marks.map((m) => [m.key, m]));
  const swipeBy = new Map();
  for (const s of swipes) if (s.direction === "applied" && !swipeBy.has(s.job_url)) swipeBy.set(s.job_url, s);
  const pastedBy = new Map(pasted.map((p) => [String(p._id), p]));
  const trackBy = new Map(reachouts.map((r) => [r.key, r]));
  const jobBy = new Map();
  for (const j of jobs) if (!jobBy.has(j.job_url)) jobBy.set(j.job_url, j);
  const appBy = new Map(applications.map((a) => [String(a._id), a]));
  const rows = [];
  // Which jobs are applied, and when, is the shared definition (applied-core.mjs), so this list and every count agree.
  for (const it of appliedItems(applications, swipes)) {
    if (!it.appliedAt) continue;
    if (it.kind === "application") {
      const a = appBy.get(it.id);
      const job = (a.jobUrls || []).map((u) => jobBy.get(u)).find(Boolean);
      rows.push({ key: it.key, appId: it.id, jobUrl: it.jobUrl || a.applyUrl || null, company: a.company || job?.company || "", title: a.title || job?.title || "",
        location: a.location ?? job?.location ?? null, source: a.ats || job?.site || null, appliedAt: it.appliedAt, via: a.submission?.by === "extension" ? "Apply with Atriveo" : "Atriveo engine",
        postingUrl: (a.jobUrls || []).find((u) => /linkedin\.com/.test(u)) || a.applyUrl || null, applyUrl: a.finalUrl || a.applyUrl || null,
        resume: { path: a.resume?.path ?? job?.resume?.pdf_path ?? null, sha256: job?.resume?.object?.sha256 ?? null }, foundAt: iso(job?.run_at), resumeAt: iso(job?.resume?.updated_at), appOutcome: a.outcome || null });
    } else {
      const job = jobBy.get(it.jobUrl);
      // The mark itself carries the company and title when it came from the Resumes tab (Applied? on a resume), and its key
      // may be "pasted:<id>" (no link given): those come from the mark and the pasted resume, never from the key.
      const s = swipeBy.get(it.jobUrl) || {};
      const pid = pastedIdOf(s.resume_ref) ?? pastedIdOf(it.jobUrl);
      const p = pid ? pastedBy.get(pid) : null;
      const link = webUrl(it.jobUrl) || webUrl(s.apply_link);
      const company = job?.company || s.company || p?.company || "";
      rows.push({ key: swipeKey(it.jobUrl), appId: null, jobUrl: it.jobUrl, company, title: job?.title || s.title || p?.title || (link ? `Job on ${hostLabel(link)}` : company ? "Role not given" : "A job you applied to"),
        location: tidyPlace(job?.location) ?? tidyPlace(p?.location), source: job?.site || null, appliedAt: it.appliedAt,
        via: s.source === "resume-builder" ? "Resumes tab" : "You marked it applied", postingUrl: link, applyUrl: webUrl(job?.job_url_direct) || webUrl(s.apply_link),
        resume: { path: job?.resume?.pdf_path ?? (pid ? pastedPdf(pid) : null), sha256: job?.resume?.object?.sha256 ?? null }, foundAt: iso(job?.run_at), resumeAt: iso(job?.resume?.updated_at), appOutcome: null });
    }
  }
  for (const r of rows) {
    const mail = eventsFor(r, events, r.appId);
    r.mail = mail.map((e) => ({ at: iso(e.receivedAt), kind: e.kind, subject: e.subject || null }));
    const last = r.mail.at(-1);
    const fromApp = r.appOutcome && OUTCOMES.concat("confirmed").includes(r.appOutcome.status) ? { status: r.appOutcome.status, at: iso(r.appOutcome.stageAt ?? r.appOutcome.rejectedAt ?? r.appOutcome.confirmedAt) } : null;
    r.outcome = last ? { status: last.kind, at: last.at } : fromApp && fromApp.status !== "confirmed" ? fromApp : null;
    // What you marked yourself (the phone's Activity) counts like a reply; the newer of it and the mail wins.
    const mark = markBy.get(r.key);
    if (mark && OUTCOMES.includes(mark.status) && (!r.outcome || Date.parse(mark.at) >= Date.parse(r.outcome.at ?? 0))) r.outcome = { status: mark.status, at: iso(mark.at), manual: true };
    r.confirmed = Boolean(fromApp?.status === "confirmed" || r.appOutcome?.confirmedAt);
    const t = trackBy.get(r.key);
    r.reachedOut = t?.reachedOut === true;
    r.tracking = { reachedOutAt: r.reachedOut ? (t.reachedOutAt ?? t.at ?? null) : null, email: yesNo(t?.email), response: yesNo(t?.response), comment: typeof t?.comment === "string" ? t.comment : "" };
    delete r.appOutcome;
  }
  return rows.sort((a, b) => Date.parse(b.appliedAt) - Date.parse(a.appliedAt));
}

const matchesOutcome = (r, outcome) => outcome === "all" || (outcome === "replied" ? Boolean(r.outcome) : outcome === "none" ? !r.outcome : r.outcome?.status === outcome);

/** Every applied job as a row (with its mail), and the raw items the shared counts are built from. */
export async function loadAppliedRows(db, { now = Date.now() } = {}) {
  const since = new Date(now - 200 * 86400000).toISOString();
  const [applications, swipes, events, marks, reachouts] = await Promise.all([
    db.collection("applications").find({ status: "APPLIED" }, { projection: { company: 1, title: 1, location: 1, ats: 1, applyUrl: 1, finalUrl: 1, jobUrls: 1, "lifecycle.appliedAt": 1, "submission.submittedAt": 1, "submission.by": 1, outcome: 1, resume: 1 } }).toArray(),
    db.collection("job_swipes").find({ direction: "applied" }, { projection: { _id: 0, job_url: 1, direction: 1, applied_at: 1, swiped_at: 1, source: 1, company: 1, title: 1, apply_link: 1, resume_ref: 1 } }).toArray(),
    db.collection("inbox_events").find({ receivedAt: { $gte: since }, kind: { $in: OUTCOMES } }, { projection: { _id: 0, receivedAt: 1, kind: 1, subject: 1, companies: 1, state: 1, match: 1 } }).toArray(),
    db.collection(MARKS).find({}, { projection: { _id: 0, key: 1, status: 1, at: 1 } }).toArray(),
    db.collection(REACH).find({}, { projection: { _id: 0, key: 1, reachedOut: 1, reachedOutAt: 1, at: 1, email: 1, response: 1, comment: 1 } }).toArray(),
  ]);
  const urls = [...new Set([...applications.flatMap((a) => a.jobUrls || []), ...swipes.map((s) => s.job_url)])].slice(0, 6000);
  const pids = [...new Set(swipes.map((s) => pastedIdOf(s.resume_ref) ?? pastedIdOf(s.job_url)).filter(Boolean))];
  const pasted = pids.length ? await db.collection(PASTED).find({ _id: { $in: pids } }, { projection: { _id: 1, company: 1, title: 1, location: 1 } }).toArray().catch(() => []) : [];
  const jobs = urls.length ? await db.collection("jobs").find({ job_url: { $in: urls } }, { projection: { _id: 0, job_url: 1, company: 1, title: 1, location: 1, site: 1, run_at: 1, job_url_direct: 1, "resume.pdf_path": 1, "resume.updated_at": 1, "resume.object.sha256": 1 } }).toArray() : [];
  const all = buildAppliedRows({ applications, swipes, jobs, events, marks, reachouts: reachouts || [], pasted });
  return { all, applications, swipes };
}

/**
 * Mark what happened with an application yourself (Interview, Rejected, ...), or clear your mark. Kept in its own
 * collection, so engine applications are never written; the list merges it in (buildAppliedRows).
 */
export async function setAppliedOutcome(db, { key, status, now = new Date() }) {
  if (!/^(a:[\w-]{1,80}|j:[a-f0-9]{12})$/.test(String(key || ""))) throw new Error("An application key is required");
  if (status === "clear") { await db.collection(MARKS).deleteOne({ key }); return { ok: true }; }
  if (!OUTCOMES.includes(status)) throw new Error("Unknown status");
  await db.collection(MARKS).updateOne({ key }, { $set: { key, status, at: now.toISOString() } }, { upsert: true });
  return { ok: true };
}

export async function appliedHistory(db, { q = "", outcome = "all", skip = 0, limit = 40, key = null, now = Date.now() } = {}) {
  const { all, applications, swipes } = await loadAppliedRows(db, { now });
  if (key) { const row = all.find((r) => r.key === key); return row ? { ok: true, row } : { ok: false, error: "That application was not found." }; }
  const text = String(q || "").trim().toLowerCase().slice(0, 100);
  const searched = text ? all.filter((r) => `${r.company} ${r.title} ${r.location || ""}`.toLowerCase().includes(text)) : all;
  const counts = { all: searched.length, replied: 0, assessment: 0, interview: 0, offer: 0, rejected: 0, none: 0 };
  for (const r of searched) { if (r.outcome) { counts.replied++; counts[r.outcome.status] = (counts[r.outcome.status] || 0) + 1; } else counts.none++; }
  const picked = searched.filter((r) => matchesOutcome(r, outcome));
  const shared = appliedCounts(appliedItems(applications, swipes), { now: new Date(now), days: 7 });
  return { ok: true, total: picked.length, counts, last7: shared.last7, allTime: shared.total,
    rows: picked.slice(Math.max(0, skip), Math.max(0, skip) + Math.min(100, Math.max(1, limit))).map(({ mail, ...r }) => ({ ...r, mailCount: mail.length })) };
}

const FOLLOW_DAYS = 7;
const yesNo = (v) => (v === true || v === false ? v : null);
const latest = (...xs) => xs.filter(Boolean).sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null;

/**
 * The Gmail side of Today's applied table, for rows already chosen: emails Atriveo sent about the job (the engine's Outreach
 * emails, by application, job link or company; Network emails to someone at that company or asking for a referral there),
 * and replies (employer mail Atriveo read, a reply to an Outreach email). Only what was sent or received after applying counts.
 */
export function gmailFacts(rows, { outreach = [], mails = [], people = [] } = {}) {
  const companyOf = new Map(people.map((p) => [String(p._id), companyKey(p.company)]));
  return new Map(rows.map((r) => {
    const from = Date.parse(r.appliedAt) - 86400000, key = companyKey(r.company);
    const after = (at) => Number.isFinite(Date.parse(at)) && Date.parse(at) >= from;
    const mine = outreach.filter((o) => (r.appId && o.applicationId === r.appId) || (r.jobUrl && o.jobUrl === r.jobUrl) || (key && o.companyKey && companyKey(o.companyKey) === key && after(o.sent?.at)));
    const sentAt = latest(...mine.map((o) => o.sent?.at).filter(after),
      ...mails.filter((m) => m.state === "sent" && after(m.at) && ((m.referral?.url && [r.jobUrl, r.postingUrl].includes(m.referral.url)) || (key && (companyKey(m.referral?.company) === key || companyOf.get(String(m.personId)) === key)))).map((m) => m.at));
    const lastMail = r.mail?.at(-1) ?? null;
    const replyAt = latest(lastMail?.at, ...mine.map((o) => o.reply?.at).filter(after));
    return [r.key, { sentAt, replyAt, replyKind: replyAt && lastMail?.at === replyAt ? lastMail.kind : replyAt ? "reply" : null }];
  }));
}

/** Follow up seven days after your latest step (applying, reaching out on LinkedIn, an email); none once they replied. */
export function followUpDay({ appliedAt, linkedinAt = null, emailAt = null, replied = false }) {
  if (replied) return null;
  const base = latest(appliedAt, linkedinAt, emailAt);
  return base ? dayKeyOf(new Date(Date.parse(base) + FOLLOW_DAYS * 86400000)) : null;
}

/**
 * Today's applied table: what you applied to in the last `days` calendar days (New York time, like every applied count),
 * newest first. Per row: LinkedIn outreach (your click), Email outreach and Response received (from Gmail, unless you set them),
 * the follow-up day, the resume you applied with, and your comment. Everything you can set starts at No.
 */
export async function appliedRecent(db, { days = 7, now = Date.now() } = {}) {
  const { all } = await loadAppliedRows(db, { now });
  const span = Math.min(31, Math.max(1, Math.floor(Number(days)) || 7));
  const today = dayKeyOf(new Date(now));
  const keep = new Set(Array.from({ length: span }, (_, i) => shiftDay(today, -i)));
  const chosen = all.filter((r) => keep.has(dayKeyOf(r.appliedAt)));
  const since = new Date(Math.min(now, ...chosen.map((r) => Date.parse(r.appliedAt))) - 86400000).toISOString();
  const [outreach, mails] = chosen.length ? await Promise.all([
    db.collection("outreach").find({ status: "sent", "sent.at": { $gte: since } }, { projection: { _id: 0, applicationId: 1, jobUrl: 1, companyKey: 1, sent: 1, reply: 1 } }).toArray().catch(() => []),
    db.collection("network_mail_log").find({ state: "sent", at: { $gte: since } }, { projection: { _id: 0, personId: 1, referral: 1, state: 1, at: 1 } }).toArray().catch(() => []),
  ]) : [[], []];
  const ids = [...new Set((mails || []).map((m) => m.personId).filter(Boolean))];
  const people = ids.length ? await db.collection("network_people").find({ _id: { $in: ids } }, { projection: { _id: 1, company: 1 } }).toArray().catch(() => []) : [];
  const gmail = gmailFacts(chosen, { outreach: outreach || [], mails: mails || [], people: people || [] });
  const rows = chosen.map((r) => {
    const g = gmail.get(r.key), t = r.tracking ?? { reachedOutAt: null, email: null, response: null, comment: "" };
    const email = { yes: t.email ?? Boolean(g.sentAt), auto: t.email === null && Boolean(g.sentAt), at: g.sentAt };
    const response = { yes: t.response ?? Boolean(g.replyAt), auto: t.response === null && Boolean(g.replyAt), at: g.replyAt, kind: g.replyKind };
    return { key: r.key, day: dayKeyOf(r.appliedAt), appliedAt: r.appliedAt, company: r.company, title: r.title, location: r.location, track: trackOf(r.title),
      postingUrl: r.postingUrl, via: r.via, reachedOut: r.reachedOut, email, response,
      followUp: followUpDay({ appliedAt: r.appliedAt, linkedinAt: t.reachedOutAt, emailAt: email.yes ? (g.sentAt ?? null) : null, replied: response.yes }),
      resume: r.resume, comment: t.comment };
  });
  return { ok: true, days: span, total: rows.length, reachedOut: rows.filter((r) => r.reachedOut).length, rows };
}

/**
 * What you set on one application in Today's table: reachedOut (LinkedIn) true/false; email and response true/false, or null to
 * go back to what Gmail shows; comment (text). Its own collection; applications are never written.
 */
export async function setAppliedReachout(db, { key, reachedOut, email, response, comment, now = new Date() }) {
  if (!KEY_RE.test(String(key || ""))) throw new Error("An application key is required");
  const set = { key, at: now.toISOString() }, unset = {};
  if (reachedOut !== undefined) {
    if (typeof reachedOut !== "boolean") throw new Error("reachedOut must be true or false");
    set.reachedOut = reachedOut; if (reachedOut) set.reachedOutAt = now.toISOString(); else unset.reachedOutAt = "";
  }
  for (const [name, v] of [["email", email], ["response", response]]) {
    if (v === undefined) continue;
    if (v === null) unset[name] = ""; else if (typeof v === "boolean") set[name] = v; else throw new Error(`${name} must be true, false or null`);
  }
  if (comment !== undefined) {
    if (typeof comment !== "string") throw new Error("comment must be text");
    set.comment = comment.replace(/\r\n?/g, "\n").trim().slice(0, 2000);
  }
  if (Object.keys(set).length === 2 && !Object.keys(unset).length) throw new Error("Nothing to change");
  await db.collection(REACH).updateOne({ key }, { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) }, { upsert: true });
  return { ok: true, key, ...Object.fromEntries(Object.entries(set).filter(([k]) => !["key", "at", "reachedOutAt"].includes(k))) };
}
