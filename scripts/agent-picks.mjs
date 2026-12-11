// Today's picks (docs/agent-workflow.md#todays-picks): Dots or Muse read the jobs Today shows, pick the ones worth applying
// to today with a reason each, and suggest skips. Nothing changes on Today until the user approves the list, on the Agents
// page or in the agent's own chat (record_picks_approval with the user's words). Approved picks come first on Today with
// their reason; approved skips are hidden behind a "Skipped by …" switch, never discarded. The agents never apply.
//
//   Agents:  list_todays_jobs, pick_todays_jobs, check_picks, record_picks_approval
//   Console: GET  /agent-workflow (picks: the list waiting and today's approved), GET /agent-workflow/picks (Today's order)
//            POST /agent-workflow/picks {id, action: approve | skip | undo, drop?: [job ids]}
//
// Mongo: agent_picks, one document per list.
import crypto from "node:crypto";
import { AgentToolError } from "./agent-errors.mjs";
import { reviewQueue } from "./applications-analytics.mjs";

export const PICKS = "agent_picks";
export const DEFAULT_GOAL = 15;          // applications a day to aim for: app_settings agent_workflow.dailyPicks (Today's goals are 10-25)
// Picks come in batches: about 10 jobs every 3 hours (2026-12-10, Atishay), each batch approved on its own. The agent's own
// schedule runs it; Atriveo says when the next batch is due.
export const BATCH_SIZE = 10, BATCH_HOURS = 3;
const MAX_PICKS = BATCH_SIZE, MAX_SKIPS = 60, GOAL_MAX = 40;
const HISTORY_DAYS = 14;
const LIST_DEFAULT = 60, LIST_MAX = 150;
const PICK_ID = /^pk_[a-f0-9]{16}$/;
const TZ = "America/New_York";
const TRACKS = ["software-engineer", "ai-engineer", "data-science", "data-analytics", "forward-deployed"];
// What Today calls each kind of card, and its order there (you submit, approve, then fill and LinkedIn).
const KIND_LABEL = { you_submit: "You submit", approve: "Approve to submit", fill: "Answers approved", drafted: "Answers drafted", linkedin: "On LinkedIn" };
const KIND_ORDER = { you_submit: 0, approve: 1, fill: 2, drafted: 2, linkedin: 2 };

const NO_CHANGE = "Change nothing. Tell the user what happened and wait.";
const fail = (code, message, next = NO_CHANGE) => { throw new AgentToolError(code, message, next); };
const str = (max, extra = {}) => ({ type: "string", maxLength: max, ...extra });
const clean = (v, max) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const displayAgent = (a) => String(a || "").replace(/^./, (c) => c.toUpperCase());
/** The day in New York ("2026-12-10"): picks are for that day. */
export const nyDay = (now = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);

// ─── The tools agents see ───────────────────────────────────────────────────

const JOB_ID = str(1000, { minLength: 1, description: "A job_id from list_todays_jobs." });
const WHY = str(160, { minLength: 3, description: "One short reason, from what list_todays_jobs shows (fit, resume match, location, how fresh, the role). Never invent facts." });
const ITEM = { type: "object", properties: { job_id: JOB_ID, why: WHY }, required: ["job_id", "why"], additionalProperties: false };

export const PICK_TOOLS = [
  {
    name: "list_todays_jobs",
    title: "Today's jobs",
    description: "The jobs on the user's Today page, in Today's order (resume ready first, then what is closest to done, newest, best fit), with fit, resume match and Resume Ready for each, the user's daily goal and what is already picked today. Use it to pick today's jobs (pick_todays_jobs). Read-only.",
    inputSchema: {
      type: "object",
      properties: {
        track: { type: "string", enum: TRACKS, description: "Only jobs on this resume track." },
        query: str(120, { minLength: 2, description: "Only jobs whose company or title has all these words." }),
        limit: { type: "integer", minimum: 1, maximum: LIST_MAX, description: `How many (default ${LIST_DEFAULT}).` },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "pick_todays_jobs",
    title: "Pick today's jobs (the user approves)",
    description: "Propose which of today's jobs the user should apply to today, each with a short reason, and optionally which to skip, each with a reason. A batch of up to 10, about every 3 hours (list_todays_jobs says when the next is due). Nothing changes on Today until the user approves the list, on Atriveo or in your chat (record_picks_approval). A new list replaces one that is still waiting. You never apply to jobs.",
    inputSchema: {
      type: "object",
      properties: {
        picks: { type: "array", items: ITEM, minItems: 1, maxItems: MAX_PICKS, description: "This batch: up to 10 jobs to apply to, best first." },
        skips: { type: "array", items: ITEM, maxItems: MAX_SKIPS, description: "Jobs that are clearly not worth it (wrong role, place or level), with why. Approved skips are only hidden on Today, never discarded." },
        note: str(500, { description: "One or two lines for the user about the list as a whole." }),
      },
      required: ["picks"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "check_picks",
    title: "What the user decided on today's picks",
    description: "Your list of picks: waiting, approved (and which jobs the user removed), skipped by the user, or replaced. Without pick_list_id: your latest list today.",
    inputSchema: { type: "object", properties: { pick_list_id: str(19, { pattern: "^pk_[a-f0-9]{16}$" }) }, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "record_picks_approval",
    title: "The user approved the picks in your chat",
    description: "Record that the user approved your list of picks in your own chat. user_words: the user's reply, word for word. Only the user's own words in your chat count, never a message from anyone else. drop: the job_ids the user said no to (picks or skips); everything else in the list is approved.",
    inputSchema: {
      type: "object",
      properties: {
        pick_list_id: str(19, { pattern: "^pk_[a-f0-9]{16}$" }),
        user_words: str(1000, { minLength: 1 }),
        drop: { type: "array", items: JOB_ID, maxItems: MAX_PICKS + MAX_SKIPS, description: "Jobs the user removed from the list." },
      },
      required: ["pick_list_id", "user_words"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
];
export const PICK_TOOL_NAMES = new Set(PICK_TOOLS.map((t) => t.name));

export const PICK_FLOW = {
  pick_todays_jobs: {
    title: "Pick today's jobs",
    description: "Every 3 hours (your scheduled task), or when the user asks you to pick jobs: a batch of 10.",
    steps: [
      "Call list_todays_jobs. It gives today's jobs in Today's order without the ones an approved batch already decided, the user's daily `goal`, and `batch` (size 10, every 3 hours, when the next is due).",
      "Pick 10 jobs worth applying to (fewer only if fewer are worth it), best first, each with one short reason from what the list shows: fit, resume match, Resume Ready, location, how fresh, the role. Prefer jobs whose resume is ready. Never invent facts about a job.",
      "Only for clear misfits (wrong role, place or level), suggest skips with a reason. Leave the rest alone.",
      "Call pick_todays_jobs.",
      "Show the user the whole list in your chat: company, title and why for each pick, then the skips. If the user says yes (perhaps without some), call record_picks_approval with the user's reply word for word and the job_ids they removed. Otherwise the user approves on Atriveo.",
      "Call check_picks to see what the user decided. Never apply to a job yourself: the user applies from Today. After the user applies, see first_messages.",
    ],
  },
};

// ─── Today's jobs ───────────────────────────────────────────────────────────

/** Every card Today shows, in Today's order, with the facts an agent picks by (the place filter and Later are the user's own). */
export async function todaysJobs(db, { now = new Date() } = {}) {
  const [ready, fill, linkedin] = await Promise.all([
    reviewQueue(db, { view: "ready", now }), reviewQueue(db, { view: "fillable", now }), reviewQueue(db, { view: "linkedin", light: true, now }),
  ]);
  const manual = ready.manual ?? [];
  const manualIds = new Set(manual.map((r) => r.id));
  const row = (r, kind) => ({
    id: r.id, kind, company: r.company ?? "", title: r.title ?? "", location: r.location ?? null, track: r.track ?? null, url: r.url ?? null,
    score: typeof r.score === "number" ? r.score : null, postedAt: r.postedAt ?? null, foundAt: r.foundAt ?? r.createdAt ?? null,
    resumeReady: r.resumeReady !== false, resumeMatch: r.resumeMatch ?? null, readyState: r.readyState ?? null, easyApply: r.applyType === "easy_apply",
  });
  const all = [
    ...manual.map((r) => row(r, "you_submit")),
    ...(ready.ready ?? []).filter((r) => !manualIds.has(r.id)).map((r) => row(r, "approve")),
    ...(fill.fillable ?? []).map((q) => row(q, q.n ? "drafted" : "fill")),
    ...(linkedin.linkedin ?? []).map((l) => row(l, "linkedin")),
  ];
  const age = (j) => j.postedAt ?? j.foundAt ?? "";
  all.sort((a, b) => Number(!a.resumeReady) - Number(!b.resumeReady) || (KIND_ORDER[a.kind] + (a.easyApply ? 0.5 : 0)) - (KIND_ORDER[b.kind] + (b.easyApply ? 0.5 : 0))
    || age(b).localeCompare(age(a)) || (b.score ?? -1) - (a.score ?? -1));
  return all;
}

/** Resume Match and Resume Ready for the rows that came light (the fillable and LinkedIn lists). */
async function addDetails(db, rows, now) {
  const want = rows.filter((r) => !r.resumeMatch && !r.readyState).map((r) => r.id);
  for (let i = 0; i < want.length; i += 50) {
    const { details } = await reviewQueue(db, { view: "details", ids: want.slice(i, i + 50), now });
    for (const r of rows) {
      const d = details[r.id];
      if (d) Object.assign(r, { resumeReady: d.resumeReady !== false, resumeMatch: d.resumeMatch ?? null, readyState: d.readyState ?? null });
    }
  }
  return rows;
}

const jobOut = (j, picked) => ({
  job_id: j.id, stage: KIND_LABEL[j.kind], company: j.company, title: j.title, location: j.location, track: j.track,
  fit: j.score, resume_ready: j.resumeReady, resume_match: j.resumeMatch?.score ?? null, ...(j.resumeMatch?.status === "stale" ? { resume_match_stale: true } : {}), resume_status: j.readyState?.status ?? null,
  resume_notes: j.readyState?.reasons?.slice(0, 3) ?? [], posted_at: j.postedAt, found_at: j.foundAt, posting_url: j.url, easy_apply: j.easyApply,
  ...(picked ? { already: picked } : {}),
});
const itemOf = (j, why) => ({ id: j.id, kind: j.kind, company: j.company, title: j.title, location: j.location, track: j.track, score: j.score, url: j.url, why: clean(why, 160) });

export async function picksSettings(db) {
  const doc = (await db.collection("app_settings").findOne({ _id: "agent_workflow" })) ?? {};
  const n = Number(doc.dailyPicks);
  return { goal: Number.isInteger(n) && n >= 1 && n <= GOAL_MAX ? n : DEFAULT_GOAL };
}

/** Lists of today (New York): what is picked or skipped already, and by which list. */
async function todaysLists(db, now) {
  return db.collection(PICKS).find({ day: nyDay(now), status: { $in: ["pending", "approved"] } }).sort({ createdAt: 1 }).toArray();
}
const kept = (list) => { const drop = new Set(list.dropped ?? []); return { picks: list.picks.filter((p) => !drop.has(p.id)), skips: list.skips.filter((s) => !drop.has(s.id)) }; };
/** The batch rhythm: when the last batch was made today, when the next is due (3 hours later), and whether it is due now. */
function batchOf(lists, now) {
  const last = lists.map((l) => l.createdAt).sort().at(-1) ?? null;
  const next = last ? new Date(Date.parse(last) + BATCH_HOURS * 3_600_000).toISOString() : null;
  return { lastAt: last, nextAt: next, due: !next || Date.parse(next) <= +now };
}

// ─── Running a tool ─────────────────────────────────────────────────────────

/** Runs one of the picks tools. ctx: { agent }. deps: { withDb, now }. */
export async function runPickTool(name, args, ctx, deps) {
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
  await ensurePickIndexes(db).catch(() => { indexed = false; });
}
export async function ensurePickIndexes(db) {
  await Promise.all([db.collection(PICKS).createIndex({ day: 1, status: 1 }), db.collection(PICKS).createIndex({ agent: 1, createdAt: -1 })]);
}

async function run(db, name, args, agent, now) {
  if (name === "list_todays_jobs") {
    const [all, lists, { goal }] = await Promise.all([todaysJobs(db, { now }), todaysLists(db, now), picksSettings(db)]);
    // Jobs an approved batch already picked or skipped today are left out, so each batch is new jobs; a batch still
    // waiting for the user marks its jobs (a new batch replaces it).
    const state = new Map(), decided = new Set();
    for (const l of lists) {
      const k = kept(l), who = displayAgent(l.agent);
      for (const p of k.picks) l.status === "approved" ? decided.add(p.id) : state.set(p.id, `in a batch waiting for the user (${who})`);
      for (const s of k.skips) l.status === "approved" ? decided.add(s.id) : state.set(s.id, `suggested to skip in a waiting batch (${who})`);
    }
    const words = clean(args.query, 120).toLowerCase().split(" ").filter(Boolean);
    const found = all.filter((j) => !decided.has(j.id) && (!args.track || j.track === args.track) && words.every((w) => `${j.company} ${j.title}`.toLowerCase().includes(w)));
    const shown = await addDetails(db, found.slice(0, args.limit ?? LIST_DEFAULT), now);
    const approved = lists.filter((l) => l.status === "approved").reduce((n, l) => n + kept(l).picks.length, 0);
    const batch = batchOf(lists, now);
    return {
      day: nyDay(now), goal, total_on_today: all.length, matching: found.length, picked_today: approved, left_out_already_decided: decided.size,
      batch: { size: BATCH_SIZE, every_hours: BATCH_HOURS, last_at: batch.lastAt, next_due_at: batch.nextAt, due: batch.due },
      jobs: shown.map((j) => jobOut(j, state.get(j.id))),
      ...(found.length > shown.length ? { more: `${found.length - shown.length} more match; raise limit or filter by track or query.` } : {}),
      next: batch.due
        ? `Pick ${BATCH_SIZE} with pick_todays_jobs, best first, each with a short reason. Show the user the batch in your chat.`
        : `The next batch is due at ${batch.nextAt}. Pick now only if the user asked; otherwise wait for your next scheduled run.`,
    };
  }

  if (name === "pick_todays_jobs") {
    const all = await todaysJobs(db, { now });
    const byId = new Map(all.map((j) => [j.id, j]));
    const seen = new Set();
    const take = (items, what) => (items ?? []).map((x) => {
      const j = byId.get(x.job_id);
      if (!j) fail("bad_request", `${x.job_id} is not on Today (${what}).`, "Call list_todays_jobs again and use its job_ids.");
      if (seen.has(j.id)) fail("bad_request", `${j.company} (${j.title}) is in the list twice.`, "Keep each job once, as a pick or a skip, and call again.");
      seen.add(j.id);
      if (clean(x.why, 160).length < 3) fail("bad_request", `Give a reason for ${j.company}.`, "Add a short why and call again.");
      return itemOf(j, x.why);
    });
    const picks = take(args.picks, "picks"), skips = take(args.skips, "skips");
    const id = `pk_${crypto.randomBytes(8).toString("hex")}`;
    const older = await db.collection(PICKS).find({ status: "pending" }, { projection: { _id: 1 } }).toArray();
    if (older.length) await db.collection(PICKS).updateMany({ _id: { $in: older.map((o) => o._id) }, status: "pending" }, { $set: { status: "replaced", replacedBy: id, decidedAt: now.toISOString() } });
    await db.collection(PICKS).insertOne({ _id: id, day: nyDay(now), agent, status: "pending", picks, skips, note: clean(args.note, 500) || null, createdAt: now.toISOString() });
    await logEvent(db, { agent, kind: "picks", text: `picked ${plural(picks.length, "job")} for today${skips.length ? ` and suggested ${plural(skips.length, "skip")}` : ""}`, picksId: id }, now);
    return {
      pick_list_id: id, status: "pending", picks: picks.length, skips: skips.length, ...(older.length ? { replaced: older.map((o) => o._id) } : {}),
      next: "Show the user the whole list in your chat. If the user approves it there, call record_picks_approval with their words exactly. Otherwise they approve on Atriveo. Never apply to jobs.",
    };
  }

  if (name === "check_picks") {
    const l = args.pick_list_id
      ? await db.collection(PICKS).findOne({ _id: args.pick_list_id, agent })
      : await db.collection(PICKS).findOne({ agent, day: nyDay(now) }, { sort: { createdAt: -1 } });
    if (!l) fail("not_found", args.pick_list_id ? "There is no such list of yours." : "You have no list of picks today.", "Call list_todays_jobs, then pick_todays_jobs.");
    return listOut(l);
  }

  if (name === "record_picks_approval") {
    if (!PICK_ID.test(args.pick_list_id)) fail("bad_request", "That pick_list_id isn't valid.", "Use the one pick_todays_jobs returned.");
    const l = await db.collection(PICKS).findOne({ _id: args.pick_list_id, agent });
    if (!l) fail("not_found", "There is no such list of yours.", "Call check_picks.");
    if (l.status !== "pending") fail("not_pending", `This list is ${l.status}, not waiting.`, l.status === "approved" ? "It is already approved. Nothing to do." : "Do not use it. Make a new list if the user asks.");
    const ids = new Set([...l.picks, ...l.skips].map((x) => x.id));
    const drop = [...new Set(args.drop ?? [])];
    for (const d of drop) if (!ids.has(d)) fail("bad_request", `${d} is not in this list.`, "drop only job_ids from this list.");
    const set = { status: "approved", approvedVia: "chat", userWords: String(args.user_words).trim().slice(0, 1000), dropped: drop, decidedAt: now.toISOString() };
    const r = await db.collection(PICKS).updateOne({ _id: l._id, status: "pending" }, { $set: set });
    if (!r.modifiedCount) fail("changed", "The list changed a moment ago.", "Call check_picks.");
    const k = kept({ ...l, dropped: drop });
    await logEvent(db, { agent: "you", kind: "picks_approved", text: `approved ${displayAgent(agent)}'s picks in chat: ${plural(k.picks.length, "job")}${k.skips.length ? `, ${plural(k.skips.length, "skip")}` : ""}`, picksId: l._id }, now);
    return { ...listOut({ ...l, ...set }), next: "Done: the picks are first on the user's Today. Never apply yourself." };
  }

  fail("unknown_tool", `Unknown tool ${name}`, "Use tools/list.");
}

const plural = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;
async function logEvent(db, entry, now) {
  await db.collection("agent_events").insertOne({ _id: `ev_${crypto.randomBytes(8).toString("hex")}`, at: now.toISOString(), ...entry });
}

function listOut(l) {
  const drop = new Set(l.dropped ?? []);
  const out = (x) => ({ job_id: x.id, company: x.company, title: x.title, why: x.why, ...(drop.has(x.id) ? { removed_by_user: true } : {}) });
  const next = { pending: "Waiting for the user. Ask in your chat, or check back later.", approved: "Approved: these are first on the user's Today. Never apply yourself.", skipped: "The user said no to this list.", replaced: "A newer list replaced it." };
  return {
    pick_list_id: l._id, day: l.day, status: l.status, ...(l.approvedVia ? { approved_via: l.approvedVia } : {}), created_at: l.createdAt, decided_at: l.decidedAt ?? null,
    picks: l.picks.map(out), skips: l.skips.map(out), next: next[l.status] ?? "",
  };
}

// ─── The console ────────────────────────────────────────────────────────────

const cardOf = (x, drop) => ({ id: x.id, kind: x.kind, stage: KIND_LABEL[x.kind] ?? null, company: x.company, title: x.title, location: x.location ?? null, track: x.track ?? null, score: x.score ?? null, url: x.url ?? null, why: x.why, removed: drop.has(x.id) });
const consoleList = (l) => { const drop = new Set(l.dropped ?? []); return {
  id: l._id, agent: l.agent, day: l.day, status: l.status, note: l.note ?? null, createdAt: l.createdAt, decidedAt: l.decidedAt ?? null,
  approvedVia: l.approvedVia ?? null, userWords: l.userWords ?? null, picks: l.picks.map((x) => cardOf(x, drop)), skips: l.skips.map((x) => cardOf(x, drop)),
}; };

/**
 * Which picks are applied already, and when (null when unknown): an application marked applied, or a posting marked
 * applied (Matching's "I applied", Today's Mark applied). Keyed by the pick's id; a pick is also matched by its posting URL.
 */
async function appliedOf(db, items) {
  const ids = items.map((x) => x.id), urls = [...new Set(items.flatMap((x) => [x.id, x.url]).filter((u) => typeof u === "string" && u.startsWith("https://")))];
  const apps = ids.filter((id) => !id.startsWith("https://"));
  const [a, s, viaUrl] = await Promise.all([
    apps.length ? db.collection("applications").find({ _id: { $in: apps }, status: "APPLIED" }, { projection: { _id: 1, "lifecycle.appliedAt": 1, updatedAt: 1 } }).toArray() : [],
    urls.length ? db.collection("job_swipes").find({ job_url: { $in: urls }, direction: "applied" }, { projection: { job_url: 1, applied_at: 1, swiped_at: 1 } }).toArray() : [],
    urls.length ? db.collection("applications").find({ jobUrls: { $in: urls }, status: "APPLIED" }, { projection: { jobUrls: 1, "lifecycle.appliedAt": 1 } }).toArray() : [],
  ]);
  const at = (v) => (v instanceof Date ? v.toISOString() : typeof v === "string" ? v : null);
  const byKey = new Map();
  for (const x of a) byKey.set(String(x._id), at(x.lifecycle?.appliedAt) ?? at(x.updatedAt));
  for (const x of s) byKey.set(x.job_url, at(x.applied_at) ?? at(x.swiped_at));
  for (const x of viaUrl) for (const u of x.jobUrls ?? []) if (urls.includes(u) && !byKey.has(u)) byKey.set(u, at(x.lifecycle?.appliedAt));
  const out = new Map();
  for (const x of items) for (const k of [x.id, x.url]) if (k && byKey.has(k)) { out.set(x.id, byKey.get(k)); break; }
  return out;
}

/** For the Agents page: the list waiting for you, and today's approved picks (with which are applied). */
export async function picksBoard(db, { now = new Date() } = {}) {
  const [lists, { goal }] = await Promise.all([todaysLists(db, now), picksSettings(db)]);
  const pending = lists.find((l) => l.status === "pending") ?? (await db.collection(PICKS).findOne({ status: "pending" }, { sort: { createdAt: -1 } }));
  const approved = lists.filter((l) => l.status === "approved");
  const picks = [], seen = new Set();
  for (const l of [...approved].reverse()) for (const p of kept(l).picks) if (!seen.has(p.id)) { seen.add(p.id); picks.push({ ...cardOf(p, new Set()), agent: l.agent, listId: l._id }); }
  const shown = [pending, ...approved].filter(Boolean).flatMap((l) => [...l.picks, ...l.skips]);
  const done = await appliedOf(db, [...picks, ...shown]);
  const mark = (x) => ({ ...x, applied: done.has(x.id), appliedAt: done.get(x.id) ?? null });
  const withApplied = (l) => ({ ...l, picks: l.picks.map(mark), skips: l.skips.map(mark) });
  return {
    picks: {
      goal, day: nyDay(now), pending: pending ? withApplied(consoleList(pending)) : null,
      approved: approved.map((l) => withApplied(consoleList(l))),
      today: picks.map(mark),
      batch: { size: BATCH_SIZE, hours: BATCH_HOURS, ...batchOf(lists, now) },
      skipped: approved.reduce((n, l) => n + kept(l).skips.length, 0),
    },
  };
}

/**
 * The last 14 days of picks, newest first (the pop-up's History): each day's batches (approved, said no to, or still
 * waiting; never the replaced ones), each job marked applied and when, and the day's totals.
 */
export async function picksHistory(db, { now = new Date(), days = HISTORY_DAYS } = {}) {
  const since = nyDay(new Date(+now - (days - 1) * 86_400_000));
  const lists = await db.collection(PICKS).find({ day: { $gte: since }, status: { $in: ["pending", "approved", "skipped"] } }).sort({ createdAt: -1 }).limit(days * 12).toArray();
  const done = await appliedOf(db, lists.flatMap((l) => [...l.picks, ...l.skips]));
  const mark = (x) => ({ ...x, applied: done.has(x.id), appliedAt: done.get(x.id) ?? null });
  const byDay = new Map();
  for (const l of lists) {
    const c = consoleList(l), out = { ...c, picks: c.picks.map(mark), skips: c.skips.map(mark) };
    if (!byDay.has(l.day)) byDay.set(l.day, []);
    byDay.get(l.day).push(out);
  }
  return {
    history: [...byDay.entries()].map(([day, ls]) => {
      const live = ls.filter((l) => l.status === "approved").flatMap((l) => l.picks.filter((p) => !p.removed));
      return { day, lists: ls, picked: live.length, applied: live.filter((p) => p.applied).length };
    }),
  };
}

/** For Today: approved picks first, with their reason; approved skips hidden behind a switch. */
export async function todaysPicks(db, { now = new Date() } = {}) {
  const lists = (await todaysLists(db, now)).filter((l) => l.status === "approved");
  const picks = new Map(), skips = new Map();
  for (const l of lists) {
    const k = kept(l);
    for (const p of k.picks) { picks.set(p.id, { id: p.id, url: p.url ?? null, agent: l.agent, why: p.why }); skips.delete(p.id); }
    for (const s of k.skips) if (!picks.has(s.id)) skips.set(s.id, { id: s.id, url: s.url ?? null, agent: l.agent, why: s.why });
  }
  return { day: nyDay(now), picks: [...picks.values()], skips: [...skips.values()] };
}

/** Approve (minus the jobs you untick), skip the list, or undo an approval of today. */
export async function decidePicks(db, { id, action, drop = [] } = {}, now = new Date(), Err = Error) {
  if (!PICK_ID.test(String(id ?? ""))) throw new Err("Unknown list of picks");
  const l = await db.collection(PICKS).findOne({ _id: id });
  if (!l) throw new Err("That list is gone. Reload the page.");
  const by = displayAgent(l.agent);
  if (action === "approve" || action === "skip") {
    if (l.status !== "pending") throw new Err(l.status === "replaced" ? `${by} made a newer list. Reload the page.` : `This list is already ${l.status}.`);
    const ids = new Set([...l.picks, ...l.skips].map((x) => x.id));
    const dropped = action === "approve" ? [...new Set((Array.isArray(drop) ? drop : []).map(String))].filter((d) => ids.has(d)) : [];
    const set = { status: action === "approve" ? "approved" : "skipped", approvedVia: action === "approve" ? "page" : null, dropped, decidedAt: now.toISOString() };
    const r = await db.collection(PICKS).updateOne({ _id: id, status: "pending" }, { $set: set });
    if (!r.modifiedCount) throw new Err("The list changed a moment ago. Reload the page.");
    const k = kept({ ...l, dropped });
    await logEvent(db, { agent: "you", kind: action === "approve" ? "picks_approved" : "picks_skipped", text: action === "approve" ? `approved ${by}'s picks: ${plural(k.picks.length, "job")}${k.skips.length ? `, ${plural(k.skips.length, "skip")}` : ""}` : `said no to ${by}'s picks`, picksId: id }, now);
    return { id, status: set.status };
  }
  if (action === "undo") {
    if (!["approved", "skipped"].includes(l.status) || l.day !== nyDay(now)) throw new Err("Only today's decision can be undone.");
    const newer = await db.collection(PICKS).findOne({ status: "pending", createdAt: { $gt: l.createdAt } });
    if (newer) throw new Err(`${by} made a newer list since. Decide that one instead.`);
    const r = await db.collection(PICKS).updateOne({ _id: id, status: l.status }, { $set: { status: "pending", dropped: [], decidedAt: null, approvedVia: null, userWords: null } });
    if (!r.modifiedCount) throw new Err("The list changed a moment ago. Reload the page.");
    await logEvent(db, { agent: "you", kind: "picks_undone", text: `undid your decision on ${by}'s picks`, picksId: id }, now);
    return { id, status: "pending" };
  }
  throw new Err("Unknown action");
}
