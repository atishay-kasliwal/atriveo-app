// People for your jobs (docs/agent-workflow.md#people-for-your-jobs): for the jobs Dots and Muse picked (approved picks of the
// last 3 days) and the jobs the user applied to (last 7 days), the agents find the recruiter, the hiring manager or someone
// on the team, add them to the Network, and link them to that job. A link is only a record: nothing is sent, so agents link
// without asking. A message to a linked person is still a draft the user approves (first_messages). The user can remove a
// link on the Agents page; an agent never links that person to that job again.
//
//   Agents:  list_jobs_needing_people, link_person_to_job
//   Console: GET  /agent-workflow (jobPeople: the jobs and who is linked), POST /agent-workflow/job-people {id, action: remove | undo}
//
// Mongo: job_people, one document per (job, person). The link also goes into the person's Network history (a note) and
// Activity (agent_events).
import crypto from "node:crypto";
import { AgentToolError } from "./agent-errors.mjs";
import { logHistory } from "./network.mjs";
import { sameCompany } from "./network-jobs.mjs";
import { loadAppliedRows } from "./applied-history.mjs";
import { nyDay, PICKS } from "./agent-picks.mjs";

export const JOB_PEOPLE = "job_people";
export const PER_JOB = 5;            // people linked to one job at most
export const PICK_DAYS = 3;          // approved picks of today and the 2 days before
export const APPLIED_DAYS = 7;       // jobs applied to in the last 7 days
const LIST_DEFAULT = 30, LIST_MAX = 80;
const LINK_ID = /^jp_[a-f0-9]{20}$/;

const NO_CHANGE = "Change nothing. Tell the user what happened and wait.";
const fail = (code, message, next = NO_CHANGE) => { throw new AgentToolError(code, message, next); };
const str = (max, extra = {}) => ({ type: "string", maxLength: max, ...extra });
const clean = (v, max) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const displayAgent = (a) => (a === "you" ? "You" : String(a || "").replace(/^./, (c) => c.toUpperCase()));
const first = (name) => String(name || "").split(/\s+/)[0] || "them";
const initials = (name) => String(name || "?").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("") || "?";
const isUrl = (u) => typeof u === "string" && /^https?:\/\//i.test(u);
const toIso = (v) => { const t = Date.parse(v ?? ""); return Number.isNaN(t) ? null : new Date(t).toISOString(); };

// ─── The tools agents see ───────────────────────────────────────────────────

const JOB_ID = str(1000, { minLength: 1, description: "A job_id from list_jobs_needing_people." });
export const JOB_PEOPLE_TOOLS = [
  {
    name: "list_jobs_needing_people",
    title: "Jobs that need people",
    description: `The jobs to find people for: the picks the user approved in the last ${PICK_DAYS} days and the jobs the user applied to in the last ${APPLIED_DAYS} days. For each: who is already linked to it, people in the Network who work at that company but aren't linked yet, and how many more can be linked (at most ${PER_JOB} a job). Jobs with nobody linked come first. Read-only.`,
    inputSchema: {
      type: "object",
      properties: {
        show: { type: "string", enum: ["missing", "all"], description: "missing (default): jobs with nobody linked yet. all: every job, with who is linked." },
        query: str(120, { minLength: 2, description: "Only jobs whose company or title has all these words." }),
        limit: { type: "integer", minimum: 1, maximum: LIST_MAX, description: `How many (default ${LIST_DEFAULT}).` },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "link_person_to_job",
    title: "Link a person to a job",
    description: `Link someone in the user's Network to one job: the recruiter or hiring manager on the posting, someone on the team, or someone who could refer the user. Add them first (find_person, then add_person with their LinkedIn link and picture). \`why\` is one short line the user reads (e.g. "Recruiter named on the posting", "Engineering manager for this team"). Only what you saw on the posting or their profile; never guess. Nothing is sent: messages still go through ask_approval. At most ${PER_JOB} people a job. Linking the same person again changes nothing.`,
    inputSchema: {
      type: "object",
      properties: {
        job_id: JOB_ID,
        person_id: str(64, { minLength: 1, description: "The person_id from find_person or add_person." }),
        why: str(160, { minLength: 3, description: "Who they are for this job, one short line." }),
      },
      required: ["job_id", "person_id", "why"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
];
export const JOB_PEOPLE_TOOL_NAMES = new Set(JOB_PEOPLE_TOOLS.map((t) => t.name));

export const JOB_PEOPLE_FLOW = {
  find_people_for_jobs: {
    title: "Find people for the user's jobs",
    description: "After the user approves a batch of picks, after the user applies, or when the user asks: link the people behind each job.",
    steps: [
      "Call list_jobs_needing_people. Start with the jobs nobody is linked to.",
      "For each job, open the posting and look for a named recruiter or hiring manager. Then look on LinkedIn for the recruiter, the hiring manager or engineers on that team at that company. people_you_know_there are people the user already knows there: link them first if they fit.",
      `find_person, or add_person with what their profile shows (name, role, company, LinkedIn link, photo_url). Never guess a role, company or email address. At most ${PER_JOB} people a job: the most useful first.`,
      "Call link_person_to_job with the job_id, the person_id and one short line on who they are for this job.",
      "Tell the user in your chat who you linked, job by job. Don't write to anyone from this flow: to reach out, use first_messages (ask_approval with the job_url this tool returned).",
    ],
  },
};

// ─── The jobs ───────────────────────────────────────────────────────────────

/**
 * The jobs people are linked to: approved picks of the last 3 days (New York days) and jobs applied to in the last 7 days,
 * newest first. A pick the user then applied to is one job. Each job: { id, title, company, url, urls, picked, appliedAt, at }.
 */
export async function jobsForPeople(db, { now = new Date() } = {}) {
  const since = nyDay(new Date(+now - (PICK_DAYS - 1) * 86_400_000));
  const weekAgo = +now - APPLIED_DAYS * 86_400_000;
  const [lists, { all }] = await Promise.all([
    db.collection(PICKS).find({ day: { $gte: since }, status: "approved" }).sort({ createdAt: -1 }).limit(PICK_DAYS * 12).toArray(),
    loadAppliedRows(db, { now: +now }),
  ]);
  const jobs = [], byKey = new Map();
  const remember = (job) => { for (const k of [job.id, ...job.urls]) if (k && !byKey.has(k)) byKey.set(k, job); };
  for (const l of lists) {
    const drop = new Set(l.dropped ?? []);
    for (const p of l.picks ?? []) {
      if (drop.has(p.id) || byKey.has(p.id) || (p.url && byKey.has(p.url))) continue;
      const job = { id: String(p.id), title: p.title ?? "", company: p.company ?? "", url: isUrl(p.url) ? p.url : isUrl(p.id) ? p.id : null,
        urls: [...new Set([p.url, p.id].filter(isUrl))], picked: { agent: l.agent, at: l.decidedAt ?? l.createdAt, why: p.why ?? null }, appliedAt: null, at: l.decidedAt ?? l.createdAt };
      jobs.push(job); remember(job);
    }
  }
  for (const r of all) {
    if (!r.company || Date.parse(r.appliedAt) < weekAgo) continue;
    const urls = [...new Set([r.jobUrl, r.postingUrl, r.applyUrl].filter(isUrl))];
    const known = (r.appId && byKey.get(r.appId)) || urls.map((u) => byKey.get(u)).find(Boolean);
    if (known) {
      known.appliedAt ??= toIso(r.appliedAt);
      known.urls = [...new Set([...known.urls, ...urls])];
      remember(known);
      continue;
    }
    const job = { id: String(r.jobUrl || r.postingUrl || r.key), title: r.title ?? "", company: r.company, url: r.postingUrl || r.jobUrl || null, urls, picked: null, appliedAt: toIso(r.appliedAt), at: toIso(r.appliedAt) };
    jobs.push(job); remember(job);
    if (r.appId && !byKey.has(r.appId)) byKey.set(r.appId, job);
  }
  return jobs.sort((a, b) => String(b.at ?? "").localeCompare(String(a.at ?? "")));
}

/** Does this saved link belong to this job? The same job id, or one of its posting links. */
const linkOf = (job) => (l) => l.jobId === job.id || (l.jobUrls ?? []).some((u) => job.urls.includes(u));
const linkId = (jobId, personId) => `jp_${crypto.createHash("sha256").update(`${jobId}\n${personId}`).digest("hex").slice(0, 20)}`;

async function linksFor(db, jobs) {
  if (!jobs.length) return [];
  const ids = jobs.map((j) => j.id), urls = [...new Set(jobs.flatMap((j) => j.urls))];
  return db.collection(JOB_PEOPLE).find({ $or: [{ jobId: { $in: ids } }, ...(urls.length ? [{ jobUrls: { $in: urls } }] : [])] }).sort({ createdAt: 1 }).toArray();
}

// ─── Running a tool ─────────────────────────────────────────────────────────

/** Runs one of the job-people tools. ctx: { agent }. deps: { withDb, now }. */
export async function runJobPeopleTool(name, args, ctx, deps) {
  if (!deps.withDb) fail("unavailable", "The database isn't connected.");
  const now = deps.now ? deps.now() : new Date();
  return deps.withDb(async (db) => {
    await indexOnce(db);
    return run(db, name, args, ctx.agent, now);
  });
}

let indexed = false;
async function indexOnce(db) {
  if (indexed) return;
  indexed = true;
  await ensureJobPeopleIndexes(db).catch(() => { indexed = false; });
}
export async function ensureJobPeopleIndexes(db) {
  await Promise.all([db.collection(JOB_PEOPLE).createIndex({ jobId: 1 }), db.collection(JOB_PEOPLE).createIndex({ jobUrls: 1 }), db.collection(JOB_PEOPLE).createIndex({ personId: 1 })]);
}

async function run(db, name, args, agent, now) {
  if (name === "list_jobs_needing_people") {
    const [jobs, people] = await Promise.all([
      jobsForPeople(db, { now }),
      db.collection("network_people").find({ archived: { $ne: true } }, { projection: { name: 1, role: 1, company: 1, linkedin: 1, email: 1 } }).toArray(),
    ]);
    const links = await linksFor(db, jobs);
    const byId = new Map(people.map((p) => [p._id, p]));
    const words = clean(args.query, 120).toLowerCase().split(" ").filter(Boolean);
    const rows = jobs.filter((j) => words.every((w) => `${j.company} ${j.title}`.toLowerCase().includes(w))).map((j) => {
      const mine = links.filter(linkOf(j));
      const live = mine.filter((l) => !l.removedAt && byId.has(l.personId));
      const removed = new Set(mine.filter((l) => l.removedAt).map((l) => l.personId));
      const taken = new Set(mine.map((l) => l.personId));
      return {
        job: j, live,
        out: {
          job_id: j.id, title: j.title, company: j.company, posting_url: j.url,
          picked: j.picked ? { by: displayAgent(j.picked.agent), at: j.picked.at, why: j.picked.why } : null, applied_at: j.appliedAt,
          linked: live.map((l) => { const p = byId.get(l.personId); return { person_id: p._id, name: p.name, role: p.role || null, linkedin: p.linkedin || null, email: p.email || null, why: l.why, linked_by: displayAgent(l.agent), linked_at: l.createdAt }; }),
          people_you_know_there: people.filter((p) => !taken.has(p._id) && p.company && sameCompany(p.company, j.company)).slice(0, 5)
            .map((p) => ({ person_id: p._id, name: p.name, role: p.role || null, linkedin: p.linkedin || null })),
          ...(removed.size ? { removed_by_user: [...removed].map((id) => byId.get(id)?.name ?? id) } : {}),
          slots_left: Math.max(0, PER_JOB - live.length),
        },
      };
    });
    const show = args.show ?? "missing";
    const picked = (show === "all" ? rows : rows.filter((r) => !r.live.length)).sort((a, b) => a.live.length - b.live.length);
    const limit = args.limit ?? LIST_DEFAULT;
    return {
      show, picks_from: nyDay(new Date(+now - (PICK_DAYS - 1) * 86_400_000)), applied_since: new Date(+now - APPLIED_DAYS * 86_400_000).toISOString(),
      jobs_total: rows.length, jobs_with_nobody: rows.filter((r) => !r.live.length).length, per_job: PER_JOB,
      jobs: picked.slice(0, limit).map((r) => r.out),
      ...(picked.length > limit ? { more: `${picked.length - limit} more; raise limit or use query.` } : {}),
      next: rows.length
        ? "For each job, find the recruiter, hiring manager or team on the posting and LinkedIn, add_person, then link_person_to_job. Never link someone the user removed."
        : "No picks approved lately and no applications this week: nothing to do.",
    };
  }

  if (name === "link_person_to_job") {
    const jobs = await jobsForPeople(db, { now });
    const id = String(args.job_id ?? "");
    const job = jobs.find((j) => j.id === id) ?? jobs.find((j) => j.urls.includes(id));
    if (!job) fail("not_found", "That job isn't one of the user's recent picks or applications.", "Call list_jobs_needing_people and use its job_id.");
    const p = await db.collection("network_people").findOne({ _id: String(args.person_id ?? "") });
    if (!p || p.archived) fail("not_found", "There is no such person in the user's Network.", "Call find_person, or add_person, and use the person_id it returns.");
    if (!p.linkedin && !p.email) fail("bad_request", `${p.name} has no LinkedIn link or email, so the user couldn't reach them.`, "Call add_person with their LinkedIn link (or email), then link them.");
    const why = clean(args.why, 160);
    if (why.length < 3) fail("bad_request", "Say who they are for this job.", "Add a short why and call again.");
    const links = (await linksFor(db, [job])).filter(linkOf(job));
    const same = links.find((l) => l.personId === p._id);
    if (same?.removedAt) fail("removed_by_user", `The user removed ${p.name} from ${job.title} at ${job.company}.`, "Don't link them to this job again. Look for someone else.");
    const live = links.filter((l) => !l.removedAt);
    const out = (count, extra) => ({ job_id: job.id, title: job.title, company: job.company, person_id: p._id, name: p.name, job_url: job.url, people_on_job: count, ...extra });
    if (same) return out(live.length, { linked: true, already_linked: true, link_id: same._id, next: "Already linked. Nothing changed." });
    if (live.length >= PER_JOB) fail("full", `${job.title} at ${job.company} already has ${PER_JOB} people.`, "Don't link more to this job. Tell the user who is linked.");
    const doc = {
      _id: linkId(job.id, p._id), jobId: job.id, jobUrls: job.urls, title: job.title, company: job.company, from: [job.picked ? "pick" : null, job.appliedAt ? "applied" : null].filter(Boolean),
      personId: p._id, why, agent, createdAt: now.toISOString(), removedAt: null,
    };
    try { await db.collection(JOB_PEOPLE).insertOne(doc); }
    catch (e) { if (e?.code === 11000) return out(live.length, { linked: true, already_linked: true, link_id: doc._id, next: "Already linked. Nothing changed." }); throw e; }
    await logHistory(db, { id: p._id, type: "note", text: `Linked to ${job.title} · ${job.company} by ${displayAgent(agent)}: ${why}` }, now);
    await logEvent(db, { agent, kind: "job_person_linked", personId: p._id, linkId: doc._id, text: `linked ${p.name} to ${job.title} at ${job.company}: ${why}` }, now);
    return out(live.length + 1, {
      linked: true, link_id: doc._id,
      next: `Linked. Nothing was sent. To write to ${first(p.name)} about this job, use first_messages: ask_approval with first_message: true and job_url.`,
    });
  }

  fail("unknown_tool", `Unknown tool ${name}`, "Use tools/list.");
}

async function logEvent(db, entry, now) {
  await db.collection("agent_events").insertOne({ _id: `ev_${crypto.randomBytes(8).toString("hex")}`, at: now.toISOString(), ...entry });
}

// ─── The console ────────────────────────────────────────────────────────────

// The page reloads every 30 s; the jobs (all applications are read to find this week's) are kept a minute per database.
// The people on them are always read fresh, and the agents' tools never use this.
const BOARD_JOBS_MS = 60_000;
const boardJobs = new WeakMap();
async function jobsForBoard(db, now) {
  const hit = boardJobs.get(db);
  if (hit && Math.abs(+now - hit.at) < BOARD_JOBS_MS) return hit.jobs;
  const jobs = await jobsForPeople(db, { now });
  boardJobs.set(db, { at: +now, jobs });
  return jobs;
}

/** A batch of picks was just decided: the next page load reads the jobs again. */
export const forgetBoardJobs = (db) => boardJobs.delete(db);

/** For the Agents page: every recent pick and application, newest first, with the people linked to it. */
export async function jobPeopleBoard(db, { now = new Date(), fresh = false } = {}) {
  const jobs = fresh ? await jobsForPeople(db, { now }) : await jobsForBoard(db, now);
  const links = await linksFor(db, jobs);
  const ids = [...new Set(links.map((l) => l.personId))];
  const [people, drafts] = await Promise.all([
    ids.length ? db.collection("network_people").find({ _id: { $in: ids } }, { projection: { name: 1, role: 1, company: 1, linkedin: 1, email: 1, photoId: 1, color: 1, archived: 1 } }).toArray() : [],
    ids.length ? db.collection("agent_drafts").find({ personId: { $in: ids }, status: { $in: ["pending", "approved", "sent"] } }, { projection: { personId: 1, status: 1, createdAt: 1, sentAt: 1 } }).sort({ createdAt: -1 }).toArray() : [],
  ]);
  const byId = new Map(people.filter((p) => !p.archived).map((p) => [p._id, p]));
  const draftOf = new Map();
  for (const d of drafts) if (!draftOf.has(d.personId)) draftOf.set(d.personId, { id: d._id, status: d.status, at: d.sentAt ?? d.createdAt });
  const out = jobs.map((j) => ({
    id: j.id, title: j.title, company: j.company, url: j.url,
    picked: j.picked ? { agent: j.picked.agent, at: j.picked.at, why: j.picked.why } : null, appliedAt: j.appliedAt,
    people: links.filter(linkOf(j)).filter((l) => byId.has(l.personId) && (!l.removedAt || +now - Date.parse(l.removedAt) < 86_400_000)).map((l) => {
      const p = byId.get(l.personId);
      return {
        linkId: l._id, why: l.why, agent: l.agent, at: l.createdAt, removed: Boolean(l.removedAt),
        person: { id: p._id, name: p.name, role: [p.role, p.company].filter(Boolean).join(" · "), initials: initials(p.name), photoId: p.photoId ?? null, color: p.color ?? null },
        linkedin: p.linkedin || null, email: p.email || null, draft: draftOf.get(p._id) ?? null,
      };
    }),
  }));
  const live = (j) => j.people.filter((x) => !x.removed);
  return {
    jobPeople: {
      jobs: out, perJob: PER_JOB, pickDays: PICK_DAYS, appliedDays: APPLIED_DAYS,
      withPeople: out.filter((j) => live(j).length).length, people: out.reduce((n, j) => n + live(j).length, 0),
    },
  };
}

/** Remove a link (an agent never links that person to that job again), or undo the removal. */
export async function decideJobPerson(db, { id, action } = {}, now = new Date(), Err = Error) {
  if (!LINK_ID.test(String(id ?? ""))) throw new Err("Unknown link");
  const l = await db.collection(JOB_PEOPLE).findOne({ _id: id });
  if (!l) throw new Err("That link is gone. Reload the page.");
  const p = await db.collection("network_people").findOne({ _id: l.personId }, { projection: { name: 1 } });
  if (action === "remove") {
    if (l.removedAt) return { id, removed: true };
    await db.collection(JOB_PEOPLE).updateOne({ _id: id }, { $set: { removedAt: now.toISOString(), removedBy: "you" } });
    await logEvent(db, { agent: "you", kind: "job_person_removed", personId: l.personId, linkId: id, text: `removed ${p?.name ?? "someone"} from ${l.title} at ${l.company}` }, now);
    return { id, removed: true };
  }
  if (action === "undo") {
    if (!l.removedAt) return { id, removed: false };
    await db.collection(JOB_PEOPLE).updateOne({ _id: id }, { $set: { removedAt: null, removedBy: null } });
    await logEvent(db, { agent: "you", kind: "job_person_restored", personId: l.personId, linkId: id, text: `put ${p?.name ?? "someone"} back on ${l.title} at ${l.company}` }, now);
    return { id, removed: false };
  }
  throw new Err("Unknown action");
}
