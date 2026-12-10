// Agent conversations (docs/agent-conversations.md): every conversation Dots and Muse have is kept in Atriveo, word for
// word with a short summary, and linked to whatever it is about (people, jobs, companies, resumes, drafts).
//
//   Two kinds:  with "user"    the agent's own chat with the user (what the user asked, what the agent answered or did)
//               with "others"  a Gmail or LinkedIn thread with someone else (a recruiter, a hiring manager, a referral)
//
//   Agents (MCP door and the /agent page): save_conversation, find_conversations
//
// Atriveo can't read the agents' chats itself, so the agents send them. Saving the same conversation again only adds the
// messages that are new, and the summary is replaced by the newest one. A thread with someone else is one record even when
// both agents save it; a chat with the user belongs to the agent it was with.
//
// Mongo agent_conversations: {_id: "cv_…", scope ("thread" | "chat:<agent>"), key, agents[], with, channel, title, summary,
//   messages: [{from, role: user | agent | them, agent?, text, at}], links: {people, jobs, companies, resumes, drafts},
//   messageCount, chars, startedAt, lastAt, createdAt, updatedAt, version}

import crypto from "node:crypto";
import { AgentToolError } from "./agent-errors.mjs";
import { sameCompany } from "./network-jobs.mjs";

export const CONVERSATIONS = "agent_conversations";
export const CONVERSATION_CHANNELS = ["chat", "gmail", "linkedin", "other"];
export const MAX_MESSAGES = 3000;           // per conversation
export const MAX_CHARS = 3_000_000;         // per conversation (Mongo keeps a record under 16 MB)
export const REMIND_AFTER_HOURS = 2;        // a working agent that hasn't saved a conversation for this long is reminded
const LIST_LIMIT = 20;
const SHOW_MESSAGES = 300;
const CV_ID = /^cv_[a-f0-9]{16}$/;
const TRACKS = ["software-engineer", "ai-engineer", "data-science", "data-analytics", "forward-deployed"];
const USER_NAMES = new Set(["user", "you", "me", "the user", "atishay", "atishay kasliwal"]);

const fail = (code, message, next) => { throw new AgentToolError(code, message, next); };
const str = (max, extra = {}) => ({ type: "string", maxLength: max, ...extra });
const list = (items, maxItems, description) => ({ type: "array", items, maxItems, description });
const clean = (v, max) => String(v ?? "").replace(/\r\n?/g, "\n").trim().slice(0, max);
const norm = (s) => String(s ?? "").replace(/\s+/g, " ").trim().toLowerCase();
const safeIso = (v) => { const t = Date.parse(v ?? ""); return Number.isNaN(t) ? null : new Date(t).toISOString(); };
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const uniq = (xs) => [...new Set(xs.filter(Boolean))];

// ─── The tools agents see ───────────────────────────────────────────────────

const MESSAGE = {
  type: "object",
  properties: {
    from: str(120, { minLength: 1, description: "Who said it: \"user\" for the user, your own name (dots or muse) for you, or the other person's full name." }),
    text: str(20_000, { minLength: 1, description: "What they said, word for word." }),
    at: str(40, { description: "When (ISO 8601 with the time zone), as Gmail, LinkedIn or your chat shows it." }),
  },
  required: ["from", "text"],
  additionalProperties: false,
};

export const CONVERSATION_TOOLS = [
  {
    name: "save_conversation",
    title: "Save a conversation in Atriveo",
    description: "Keep a conversation in Atriveo, word for word with a short summary. Save EVERY conversation: your chat with the user (with: user, channel: chat) at the end of each task, and every Gmail or LinkedIn thread you read or write in (with: others). Send the messages exactly as written, each with who said it and when. Saving the same conversation again (same conversation_key, or the conversation_id returned the first time) adds only the new messages and replaces the summary, so it is safe to send the whole thing each time. Link everything it is about: person_ids, job_urls, companies, custom_ids, tracks, draft_ids. Atriveo also links people named in it and the person, job and company of each draft.",
    inputSchema: {
      type: "object",
      properties: {
        with: { type: "string", enum: ["user", "others"], description: "user: your own chat with the user. others: a thread with someone else (Gmail, LinkedIn)." },
        channel: { type: "string", enum: CONVERSATION_CHANNELS, description: "chat (your chat with the user), gmail, linkedin or other." },
        conversation_key: str(500, { description: "Something that names this conversation and stays the same each time you save it: the Gmail thread link, the LinkedIn conversation link, or your chat's link or id. Leave it out the first time if there is none, and pass conversation_id afterwards." }),
        conversation_id: str(19, { pattern: "^cv_[a-f0-9]{16}$", description: "The conversation_id an earlier save_conversation returned, to add to that conversation." }),
        title: str(160, { description: "A short title, e.g. 'Priya Raman (Northwind Labs) asks for a resume'. Needed the first time." }),
        summary: str(2000, { minLength: 1, description: "A few lines: what it was about, what was decided, what happens next. Replaces the earlier summary." }),
        messages: list(MESSAGE, 500, "The messages, oldest first, word for word. Already-saved ones are skipped."),
        person_ids: list(str(64, { minLength: 1 }), 20, "Network people it is about (person_id from find_person or add_person)."),
        job_urls: list(str(1000, { minLength: 1 }), 20, "Jobs it is about (their posting links)."),
        companies: list(str(120, { minLength: 1 }), 20, "Companies it is about."),
        custom_ids: list(str(10, { pattern: "^[a-f0-9]{10}$" }), 20, "Resumes built for a job description that came up."),
        tracks: list({ type: "string", enum: TRACKS }, 5, "General resumes that came up."),
        draft_ids: list(str(19, { pattern: "^dr_[a-f0-9]{16}$" }), 20, "Drafts (ask_approval) that came up."),
      },
      required: ["with", "channel", "summary", "messages"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "find_conversations",
    title: "Find saved conversations",
    description: "Read conversations saved in Atriveo, yours and the other agent's, to remember what was already said. Filter by person_id, job_url, company, a word or phrase (query), with (user | others) or agent. Returns up to 20, newest first, with their summaries. With conversation_id: that one conversation, word for word (its last 300 messages).",
    inputSchema: {
      type: "object",
      properties: {
        conversation_id: str(19, { pattern: "^cv_[a-f0-9]{16}$" }),
        person_id: str(64, { minLength: 1 }),
        job_url: str(1000, { minLength: 1 }),
        company: str(120, { minLength: 1 }),
        query: str(200, { minLength: 2, description: "Words to look for in titles, summaries and messages." }),
        with: { type: "string", enum: ["user", "others"] },
        agent: str(40, { minLength: 1, description: "Only this agent's conversations (dots, muse, ...)." }),
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
];
export const CONVERSATION_TOOL_NAMES = new Set(CONVERSATION_TOOLS.map((t) => t.name));

export const CONVERSATION_FLOW = {
  save_conversations: {
    title: "Save every conversation in Atriveo",
    description: "The user wants every conversation you have kept in Atriveo, word for word, linked to what it is about.",
    steps: [
      "At the end of every task with the user (and at least once per chat), call save_conversation with: with user, channel chat, the whole chat word for word (from: user or your own name), and a summary of what was asked, decided and done.",
      "For every Gmail or LinkedIn thread you read or write in, call save_conversation with: with others, the channel, the thread's link as conversation_key, every message word for word with who sent it and when, and a summary.",
      "Link what it is about: person_ids, job_urls, companies, custom_ids or tracks (resumes), draft_ids. Find people first with find_person.",
      "Save again whenever the conversation goes on: the same conversation_key (or conversation_id) only adds the new messages.",
      "Before writing to someone, call find_conversations with their person_id to see what was already said, by you or the other agent.",
    ],
  },
};

// ─── Helpers ────────────────────────────────────────────────────────────────

/** Who said it: the user, an agent, or someone else. */
function roleOf(from, agent) {
  const f = norm(from);
  if (USER_NAMES.has(f)) return { role: "user" };
  if (f === norm(agent) || ["assistant", "agent"].includes(f)) return { role: "agent", agent };
  if (["dots", "muse", "chatgpt", "claude", "personal"].includes(f)) return { role: "agent", agent: f };
  return { role: "them" };
}

/** A message already saved: the same speaker and text (spacing aside), at the same time or with no time on one side. */
function isSaved(existing, m) {
  return existing.some((e) => norm(e.from) === norm(m.from) && norm(e.text) === norm(m.text)
    && (!e.at || !m.at || Math.abs(Date.parse(e.at) - Date.parse(m.at)) < 120_000));
}

/** Adds links to a list keyed by `id`, keeping the first `how` (agent beats automatic). */
function mergeLinks(old = [], add = [], keyOf) {
  const out = [...old];
  for (const l of add) if (!out.some((o) => keyOf(o) === keyOf(l))) out.push(l);
  return out;
}
function mergeCompanies(old = [], add = []) {
  const out = [...old];
  for (const c of add) if (c.name && !out.some((o) => sameCompany(o.name, c.name))) out.push(c);
  return out;
}

async function jobLink(db, url, how) {
  const u = clean(url, 1000);
  const [job, staffing, app] = await Promise.all([
    db.collection("jobs").findOne({ $or: [{ job_url: u }, { job_url_direct: u }] }, { projection: { job_url: 1, title: 1, company: 1 } }),
    db.collection("staffing_jobs").findOne({ job_url: u }, { projection: { title: 1, company: 1 } }),
    db.collection("applications").findOne({ $or: [{ jobUrls: u }, { applyUrl: u }, { finalUrl: u }] }, { projection: { title: 1, company: 1 } }),
  ]);
  const title = clean(app?.title || job?.title || staffing?.title, 160) || null, company = clean(app?.company || job?.company || staffing?.company, 120) || null;
  return { url: job?.job_url ?? u, title, company, known: Boolean(title || company), how };
}

/**
 * Everything the conversation is linked to: what the agent named, plus what Atriveo can tell for sure. Unknown people,
 * resumes and drafts are left out and reported back (the conversation itself is always saved).
 */
async function resolveLinks(db, args, messages, extraText, deps) {
  const ignored = [];
  const people = [], jobs = [], companies = [], resumes = [], drafts = [];
  const network = await db.collection("network_people").find({ archived: { $ne: true } }, { projection: { name: 1, company: 1 } }).toArray();
  const byId = new Map(network.map((p) => [String(p._id), p]));
  const addPerson = (id, how) => { const p = byId.get(String(id)); if (p && !people.some((x) => x.id === String(p._id))) people.push({ id: String(p._id), how }); return p; };

  for (const id of uniq(args.person_ids ?? [])) if (!addPerson(id, "agent")) ignored.push({ person_id: id, why: "no such person in the Network" });

  for (const id of uniq(args.draft_ids ?? [])) {
    const d = await db.collection("agent_drafts").findOne({ _id: id }, { projection: { personId: 1, job: 1, company: 1 } });
    if (!d) { ignored.push({ draft_id: id, why: "no such draft" }); continue; }
    drafts.push({ id, how: "agent" });
    if (d.personId) addPerson(d.personId, "draft");
    if (d.job?.url) jobs.push({ url: d.job.url, title: d.job.title ?? null, company: d.job.company ?? null, known: true, how: "draft" });
    if (d.company) companies.push({ name: d.company, how: "draft" });
  }

  for (const url of uniq(args.job_urls ?? [])) {
    if (!/^https?:\/\//i.test(url)) { ignored.push({ job_url: url, why: "not a link (https://...)" }); continue; }
    const j = await jobLink(db, url, "agent");
    if (!jobs.some((x) => x.url === j.url)) jobs.push(j);
  }

  for (const id of uniq(args.custom_ids ?? [])) {
    const r = deps.pastedCollection ? await db.collection(deps.pastedCollection).findOne({ _id: id }, { projection: { _id: 1 } }) : null;
    if (r) resumes.push({ custom_id: id, how: "agent" }); else ignored.push({ custom_id: id, why: "no such resume" });
  }
  for (const t of uniq(args.tracks ?? [])) resumes.push({ track: t, how: "agent" });

  for (const c of uniq((args.companies ?? []).map((c) => clean(c, 120)))) companies.push({ name: c, how: "agent" });

  // People Atriveo can tell for sure: a thread's senders by their full name, and Network people named in full (two words or more).
  for (const m of messages) if (m.role === "them") {
    const p = network.find((x) => norm(x.name) === norm(m.from));
    if (p) addPerson(p._id, "from");
  }
  const hay = ` ${norm([extraText, ...messages.map((m) => m.text)].join(" "))} `;
  for (const p of network) {
    const n = norm(p.name);
    if (n.split(" ").length >= 2 && n.length >= 6 && new RegExp(`[^a-z0-9]${escapeRe(n)}[^a-z0-9]`).test(hay)) addPerson(p._id, "named");
  }
  // The company of each linked person and job.
  for (const x of people) { const c = byId.get(x.id)?.company; if (c) companies.push({ name: c, how: "person" }); }
  for (const j of jobs) if (j.company) companies.push({ name: j.company, how: "job" });

  return { links: { people, jobs, companies: mergeCompanies([], companies), resumes, drafts }, ignored };
}

const linksOut = (links, names) => ({
  people: (links?.people ?? []).map((p) => ({ person_id: p.id, name: names.get(p.id) ?? null, how: p.how })),
  jobs: (links?.jobs ?? []).map((j) => ({ job_url: j.url, title: j.title, company: j.company })),
  companies: (links?.companies ?? []).map((c) => c.name),
  resumes: (links?.resumes ?? []).map((r) => (r.track ? { track: r.track } : { custom_id: r.custom_id })),
  draft_ids: (links?.drafts ?? []).map((d) => d.id),
});

async function namesFor(db, docs) {
  const ids = uniq(docs.flatMap((d) => (d.links?.people ?? []).map((p) => p.id)));
  if (!ids.length) return new Map();
  return new Map((await db.collection("network_people").find({ _id: { $in: ids } }, { projection: { name: 1 } }).toArray()).map((p) => [String(p._id), p.name]));
}

const briefOut = (d, names) => ({
  conversation_id: d._id, agents: d.agents, with: d.with, channel: d.channel, title: d.title, summary: d.summary,
  message_count: d.messageCount, started_at: d.startedAt ?? null, last_message_at: d.lastAt ?? null, updated_at: d.updatedAt,
  links: linksOut(d.links, names),
});

// ─── Running a tool ─────────────────────────────────────────────────────────

/** Runs save_conversation or find_conversations. ctx: { agent }. deps: { withDb, pastedCollection, now }. */
export async function runConversationTool(name, args, ctx, deps) {
  if (!deps.withDb) fail("unavailable", "The database isn't connected.", "Tell the user Atriveo couldn't save it, and try again later.");
  const now = deps.now ? deps.now() : new Date();
  return deps.withDb(async (db) => {
    await indexOnce(db);
    return name === "save_conversation" ? save(db, args, ctx.agent, deps, now) : find(db, args);
  });
}

async function save(db, args, agent, deps, now) {
  if ((args.with === "user") !== (args.channel === "chat")) fail("bad_request", args.with === "user" ? "Your chat with the user has channel chat." : "A thread with someone else is on gmail, linkedin or other, not chat.", "Fix with or channel and call again.");
  const scope = args.with === "user" ? `chat:${agent}` : "thread";
  const coll = db.collection(CONVERSATIONS);

  const warnings = [];
  const incoming = (args.messages ?? []).map((m) => {
    const at = m.at ? safeIso(m.at) : null;
    if (m.at && !at) warnings.push(`"${clean(m.at, 40)}" is not a date and time; that message was saved without one.`);
    return { from: clean(m.from, 120), text: clean(m.text, 20_000), at, ...roleOf(m.from, agent) };
  }).filter((m) => m.from && m.text);
  const summary = clean(args.summary, 2000), title = clean(args.title, 160);

  for (let attempt = 0; attempt < 3; attempt++) {
    let doc = null;
    if (args.conversation_id) {
      if (!CV_ID.test(args.conversation_id)) fail("bad_request", "That conversation_id isn't valid.", "Use the conversation_id save_conversation returned, or a conversation_key.");
      doc = await coll.findOne({ _id: args.conversation_id });
      if (!doc || (doc.scope.startsWith("chat:") && doc.scope !== scope)) fail("not_found", "There is no such conversation of yours.", "Leave conversation_id out to start a new one.");
      if (doc.scope !== scope) fail("bad_request", "That conversation is a different kind (with the user / with others).", "Fix with and channel, or leave conversation_id out.");
    } else if (args.conversation_key) {
      doc = await coll.findOne({ scope, key: clean(args.conversation_key, 500) });
    }

    const fresh = [];
    for (const m of incoming) if (!isSaved([...(doc?.messages ?? []), ...fresh], m)) fresh.push(m);
    const messages = [...(doc?.messages ?? []), ...fresh];
    const chars = messages.reduce((n, m) => n + m.text.length, 0);
    if (messages.length > MAX_MESSAGES || chars > MAX_CHARS) fail("too_big", "This conversation is too long to keep in one record.", "Save the rest as a new conversation: the same details with a new conversation_key (add ' part 2').");

    const { links, ignored } = await resolveLinks(db, args, fresh, `${title} ${summary}`, deps);
    const merged = doc ? {
      people: mergeLinks(doc.links?.people, links.people, (x) => x.id),
      jobs: mergeLinks(doc.links?.jobs, links.jobs, (x) => x.url),
      companies: mergeCompanies(doc.links?.companies, links.companies),
      resumes: mergeLinks(doc.links?.resumes, links.resumes, (x) => x.track ?? x.custom_id),
      drafts: mergeLinks(doc.links?.drafts, links.drafts, (x) => x.id),
    } : links;
    const ats = messages.map((m) => m.at).filter(Boolean).sort();
    const set = {
      agents: uniq([...(doc?.agents ?? []), agent]), title: title || doc?.title || "", summary, links: merged,
      messageCount: messages.length, chars, startedAt: ats[0] ?? doc?.startedAt ?? now.toISOString(), lastAt: ats.at(-1) ?? now.toISOString(),
      updatedAt: now.toISOString(),
    };
    if (!set.title) fail("bad_request", "A new conversation needs a title.", "Call again with a short title.");

    if (doc) {
      const r = await coll.updateOne({ _id: doc._id, version: doc.version }, { $set: set, ...(fresh.length ? { $push: { messages: { $each: fresh } } } : {}), $inc: { version: 1 } });
      if (!r.modifiedCount) continue; // saved by someone else a moment ago: read it again
      return { conversation_id: doc._id, created: false, added_messages: fresh.length, skipped_messages: incoming.length - fresh.length, message_count: set.messageCount, links: linksOut(merged, await namesFor(db, [{ links: merged }])), ...(ignored.length ? { ignored } : {}), ...(warnings.length ? { warnings } : {}) };
    }
    const id = `cv_${crypto.randomBytes(8).toString("hex")}`;
    const key = clean(args.conversation_key, 500) || id;
    try {
      await coll.insertOne({ _id: id, scope, key, with: args.with, channel: args.channel, messages: fresh, createdAt: now.toISOString(), version: 1, ...set });
    } catch (e) {
      if (e?.code === 11000) continue; // the same conversation was created a moment ago: add to it instead
      throw e;
    }
    return { conversation_id: id, created: true, added_messages: fresh.length, skipped_messages: incoming.length - fresh.length, message_count: set.messageCount, links: linksOut(merged, await namesFor(db, [{ links: merged }])), ...(ignored.length ? { ignored } : {}), ...(warnings.length ? { warnings } : {}), next: "Keep this conversation_id (or your conversation_key) and pass it when you save this conversation again." };
  }
  fail("changed", "This conversation kept changing while saving.", "Call save_conversation again.");
}

async function find(db, args) {
  const coll = db.collection(CONVERSATIONS);
  if (args.conversation_id) {
    const d = await coll.findOne({ _id: args.conversation_id });
    if (!d) fail("not_found", "There is no such conversation.", "Call find_conversations without conversation_id to list them.");
    const shown = (d.messages ?? []).slice(-SHOW_MESSAGES);
    return {
      ...briefOut(d, await namesFor(db, [d])),
      earlier_messages: Math.max(0, (d.messages ?? []).length - shown.length),
      messages: shown.map((m) => ({ from: m.from, role: m.role, text: m.text, at: m.at ?? null })),
    };
  }
  const q = {};
  if (args.person_id) q["links.people.id"] = String(args.person_id);
  if (args.job_url) q["links.jobs.url"] = clean(args.job_url, 1000);
  if (args.with) q.with = args.with;
  if (args.agent) q.agents = norm(args.agent);
  if (args.query) {
    const re = new RegExp(escapeRe(clean(args.query, 200)), "i");
    q.$or = [{ title: re }, { summary: re }, { "messages.text": re }];
  }
  let docs = await coll.find(q, { projection: { messages: 0 } }).sort({ lastAt: -1 }).limit(args.company ? 500 : LIST_LIMIT).toArray();
  if (args.company) docs = docs.filter((d) => (d.links?.companies ?? []).some((c) => sameCompany(c.name, args.company))).slice(0, LIST_LIMIT);
  const names = await namesFor(db, docs);
  return { conversations: docs.map((d) => briefOut(d, names)), ...(docs.length ? {} : { next: "Nothing saved matches. Try fewer filters." }) };
}

/**
 * A reminder for an agent that is working but hasn't saved a conversation lately (shown in the result of the tools that
 * change something). null when it saved one in the last REMIND_AFTER_HOURS.
 */
export async function saveReminder(db, agent, now = new Date()) {
  const since = new Date(now.getTime() - REMIND_AFTER_HOURS * 3_600_000).toISOString();
  const recent = await db.collection(CONVERSATIONS).findOne({ agents: agent, updatedAt: { $gte: since } }, { projection: { _id: 1 } });
  return recent ? null : "Save this chat with the user, and each Gmail or LinkedIn thread you worked in, with save_conversation (word for word, with a summary).";
}

let indexed = false;
async function indexOnce(db) {
  if (indexed) return;
  indexed = true;
  await ensureConversationIndexes(db).catch(() => { indexed = false; });
}

export async function ensureConversationIndexes(db) {
  const c = db.collection(CONVERSATIONS);
  await Promise.all([
    c.createIndex({ scope: 1, key: 1 }, { unique: true }),
    c.createIndex({ lastAt: -1 }),
    c.createIndex({ agents: 1, updatedAt: -1 }),
    c.createIndex({ "links.people.id": 1 }),
    c.createIndex({ "links.jobs.url": 1 }),
  ]);
}

// ─── What the Agents page shows (the console, behind the dashboard token) ───

const cardInitials = (name) => String(name || "?").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("") || "?";
/** The same person card the Agents page uses for drafts (agent-workflow.mjs personCard). */
const pageCard = (p, id) => (p ? { id: String(p._id), name: p.name, role: [p.role, p.company].filter(Boolean).join(" · "), initials: cardInitials(p.name), photoId: p.photoId ?? null, color: p.color ?? null }
  : { id: String(id), name: "Someone removed", role: "", initials: "?", photoId: null, color: null });

async function cardsFor(db, ids) {
  const want = uniq(ids.map(String));
  if (!want.length) return new Map();
  const found = await db.collection("network_people").find({ _id: { $in: want } }, { projection: { name: 1, role: 1, company: 1, photoId: 1, color: 1 } }).toArray();
  const byId = new Map(found.map((p) => [String(p._id), p]));
  return new Map(want.map((id) => [id, pageCard(byId.get(id), id)]));
}

const rowOut = (d, cards) => {
  const people = (d.links?.people ?? []).map((p) => cards.get(p.id)).filter(Boolean);
  return {
    id: d._id, agents: d.agents ?? [], with: d.with, channel: d.channel, title: d.title, summary: d.summary,
    messageCount: d.messageCount ?? 0, startedAt: d.startedAt ?? null, lastAt: d.lastAt ?? d.updatedAt, people: people.slice(0, 4),
    companies: (d.links?.companies ?? []).map((c) => c.name).slice(0, 4),
  };
};

/** New York midnight today, as an ISO time (the page's "today"). */
function nyMidnight(now) {
  const ny = new Date(now.toLocaleString("en-US", { timeZone: "America/New_York" }));
  const midnight = new Date(ny); midnight.setHours(0, 0, 0, 0);
  return new Date(now.getTime() - (ny.getTime() - midnight.getTime())).toISOString();
}

/**
 * The Agents page's conversation parts: the latest conversations, how many this week, the people the agents dealt with
 * this week, and per agent today's tool calls and saved conversations (with `reminded` when it works without saving).
 */
export async function conversationSummary(db, { now = new Date() } = {}) {
  const weekAgo = new Date(now.getTime() - 7 * 86_400_000).toISOString(), today = nyMidnight(now);
  const remindSince = new Date(now.getTime() - REMIND_AFTER_HOURS * 3_600_000).toISOString();
  const coll = db.collection(CONVERSATIONS);
  const [recent, week, savedToday, lastSaves, calls, drafts] = await Promise.all([
    coll.find({}, { projection: { messages: 0 } }).sort({ lastAt: -1 }).limit(12).toArray(),
    coll.find({ updatedAt: { $gte: weekAgo } }, { projection: { "links.people": 1 } }).toArray(),
    coll.aggregate([{ $match: { updatedAt: { $gte: today } } }, { $unwind: "$agents" }, { $group: { _id: "$agents", n: { $sum: 1 } } }]).toArray(),
    coll.aggregate([{ $unwind: "$agents" }, { $group: { _id: "$agents", at: { $max: "$updatedAt" } } }]).toArray(),
    db.collection("agent_calls").aggregate([{ $match: { at: { $gte: today } } }, { $group: { _id: "$agent", n: { $sum: 1 }, lastAt: { $max: "$at" } } }]).toArray().catch(() => []),
    db.collection("agent_drafts").find({ createdAt: { $gte: weekAgo } }, { projection: { personId: 1 } }).toArray(),
  ]);
  const tally = new Map();
  const bump = (id, k) => { if (!id) return; const t = tally.get(String(id)) ?? { conversations: 0, drafts: 0 }; t[k]++; tally.set(String(id), t); };
  for (const c of week) for (const p of c.links?.people ?? []) bump(p.id, "conversations");
  for (const d of drafts) bump(d.personId, "drafts");
  const topIds = [...tally.entries()].sort((a, b) => (b[1].conversations + b[1].drafts) - (a[1].conversations + a[1].drafts)).slice(0, 12).map(([id]) => id);
  const cards = await cardsFor(db, [...topIds, ...recent.flatMap((d) => (d.links?.people ?? []).map((p) => p.id))]);
  const saved = new Map(savedToday.map((s) => [s._id, s.n])), last = new Map(lastSaves.map((s) => [s._id, s.at]));
  const agents = uniq([...calls.map((c) => c._id), ...saved.keys()]);
  return {
    conversations: { week: week.length, recent: recent.map((d) => rowOut(d, cards)) },
    peopleWeek: topIds.map((id) => ({ person: cards.get(id), ...tally.get(id) })).filter((x) => x.person && x.person.name !== "Someone removed"),
    saving: agents.map((a) => {
      const c = calls.find((x) => x._id === a);
      const lastSave = last.get(a) ?? null;
      return { agent: a, callsToday: c?.n ?? 0, savedToday: saved.get(a) ?? 0, lastSaveAt: lastSave, reminded: Boolean(c && c.lastAt >= remindSince && (!lastSave || lastSave < remindSince)) };
    }),
  };
}

/** The Conversations list: newest first, filtered by words, kind, agent or person. */
export async function listConversations(db, { q, with: w, agent, person } = {}) {
  const query = {};
  if (w === "user" || w === "others") query.with = w;
  if (agent) query.agents = norm(agent);
  if (person) query["links.people.id"] = String(person);
  const words = clean(q, 200);
  if (words.length >= 2) { const re = new RegExp(escapeRe(words), "i"); query.$or = [{ title: re }, { summary: re }, { "messages.text": re }, { "links.companies.name": re }]; }
  const docs = await db.collection(CONVERSATIONS).find(query, { projection: { messages: 0 } }).sort({ lastAt: -1 }).limit(80).toArray();
  const cards = await cardsFor(db, docs.flatMap((d) => (d.links?.people ?? []).map((p) => p.id)));
  return { conversations: docs.map((d) => rowOut(d, cards)) };
}

/** One conversation for the pop-up: every message, and everything it is linked to, resolved for display. */
export async function conversationDetail(db, id, { generalResumes = {}, pastedCollection = null } = {}) {
  const d = await db.collection(CONVERSATIONS).findOne({ _id: String(id ?? "") });
  if (!d) return null;
  const peopleIds = (d.links?.people ?? []).map((p) => p.id);
  const draftIds = (d.links?.drafts ?? []).map((x) => x.id);
  const [cards, drafts, also] = await Promise.all([
    cardsFor(db, peopleIds),
    draftIds.length ? db.collection("agent_drafts").find({ _id: { $in: draftIds } }).toArray() : [],
    peopleIds.length ? db.collection(CONVERSATIONS).find({ _id: { $ne: d._id }, "links.people.id": { $in: peopleIds } }, { projection: { messages: 0 } }).sort({ lastAt: -1 }).limit(6).toArray() : [],
  ]);
  const customs = (d.links?.resumes ?? []).filter((r) => r.custom_id).map((r) => r.custom_id);
  const built = customs.length && pastedCollection ? await db.collection(pastedCollection).find({ _id: { $in: customs } }, { projection: { title: 1, company: 1 } }).toArray() : [];
  const resumes = (d.links?.resumes ?? []).map((r) => (r.track
    ? { label: `${generalResumes[r.track]?.title ?? r.track} resume` }
    : { label: (() => { const b = built.find((x) => x._id === r.custom_id); return b ? `Resume for ${b.title} · ${b.company}` : "Resume built for a job"; })() }));
  const alsoCards = await cardsFor(db, also.flatMap((x) => (x.links?.people ?? []).map((p) => p.id)));
  return {
    conversation: {
      ...rowOut(d, cards),
      messages: (d.messages ?? []).slice(-500).map((m, i) => ({ i, from: m.from, role: m.role, agent: m.agent ?? null, text: m.text, at: m.at ?? null })),
      earlier: Math.max(0, (d.messages ?? []).length - 500),
      links: {
        people: peopleIds.map((pid) => cards.get(pid)).filter(Boolean),
        jobs: (d.links?.jobs ?? []).map((j) => ({ url: j.url, title: j.title, company: j.company })),
        companies: (d.links?.companies ?? []).map((c) => c.name),
        resumes,
        drafts: drafts.map((x) => ({ id: x._id, agent: x.agent, status: x.status, channel: x.channel, why: x.why, text: x.finalText ?? x.text, subject: x.finalSubject ?? x.subject ?? null, createdAt: x.createdAt, person: cards.get(String(x.personId)) ?? null })),
      },
      also: also.map((x) => rowOut(x, alsoCards)),
    },
  };
}

/** The conversations about one person, for their history pop-up. */
export async function conversationsAbout(db, personId) {
  const docs = await db.collection(CONVERSATIONS).find({ "links.people.id": String(personId) }, { projection: { messages: 0 } }).sort({ lastAt: -1 }).limit(20).toArray();
  return docs.map((d) => rowOut(d, new Map()));
}
