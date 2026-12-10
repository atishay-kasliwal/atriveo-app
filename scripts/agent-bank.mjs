// The resume bank for agents (docs/agent-workflow.md#resume-bank): Dots and Muse find the bank's weak spots (wordings
// under 9 and what they lack, and skills job postings ask for that no bullet shows), propose a better wording, and keep the
// facts the user tells them in their chat. Nothing changes on any resume until the user uses a proposal, on the Bank page or
// the Agents page: then it is the same save as the Bank page's own drafts (the builder's rules, the number check again, and
// the rubric score). Facts the user said are kept at once, word for word, like a fact typed on the Bank page.
//
//   Agents:  list_bank_gaps, propose_bullet, record_fact
//   Console: GET /agent-workflow (bank: proposals waiting and decided today), POST /agent-workflow/bank {id, action: use | skip}
//
// Mongo: bank_proposals (one per proposed wording); facts are bank_overlay `fact` entries (scripts/bank-draft.mjs).
import crypto from "node:crypto";
import { AgentToolError } from "./agent-errors.mjs";
import { loadBank } from "./ac-bank.mjs";
import { OVERLAY_COLLECTION, syncOverlay } from "./ac-bank-overlay.mjs";
import { bankView } from "./bank-page.mjs";
import { approveDraft, inventedNumbers, rubricScore } from "./bank-draft.mjs";
import { checkText, freeVerbs } from "./resume-builder.mjs";
import { demandOf, skillsIn, STATE as OSS_STATE, TRACK_CODE } from "./open-source.mjs";

// "Dots'" and "Muse's": the possessive of an agent's name.
const owner = (n) => (/s$/i.test(n) ? `${n}'` : `${n}'s`);

export const PROPOSALS = "bank_proposals";
const TRACKS = Object.keys(TRACK_CODE);
const AC_ID = { type: "string", minLength: 4, maxLength: 20, pattern: "^AC-[A-Z0-9]+$", description: "A bank entry id from list_bank_gaps, e.g. AC-043." };
const FACET = { type: "string", minLength: 1, maxLength: 60, description: "Which wording of the entry (its facet). Default: the entry's first wording." };
const PROPOSAL_ID = /^bp_[a-f0-9]{16}$/;
const GAP_MIN_PCT = 15;                       // a skill counts as asked for when this share of a track's postings name it
const NO_CHANGE = "Change nothing. Tell the user what happened and wait.";
const fail = (code, message, next = NO_CHANGE) => { throw new AgentToolError(code, message, next); };
const str = (max, extra = {}) => ({ type: "string", maxLength: max, ...extra });
const norm = (t) => String(t ?? "").replace(/\s+/g, " ").trim();
const displayAgent = (a) => String(a || "").replace(/^./, (c) => c.toUpperCase());
const RETIRED = "retired";
const isRetired = (x) => Array.isArray(x?.tracks) && x.tracks.includes(RETIRED);
const onTrack = (x, track) => !Array.isArray(x?.tracks) || !x.tracks.length || x.tracks.includes(track);
// Hidden from automatic picks (`visibility: {default: false}`, how bank v43 soft-retired an entry): a resume prints it
// only when an approved set pins it. Improving one nobody prints changes no resume, so agents aren't sent there.
const isHidden = (ac) => ac?.visibility?.default === false;
/** Track ids whose approved sets print each wording, by entry id then facet (from the Bank page's view). */
const pinsOf = (view) => new Map(view.entries.map((e) => [e.id, new Map(e.variants.map((v) => [v.facet, v.pinned.map((p) => p.track)]))]));
/** Whether a resume can print this entry (one wording, or any) on this track (or any). */
const printable = (ac, pins, { facet = null, track = null } = {}) => {
  if (!isHidden(ac)) return true;
  const byFacet = pins.get(ac.id);
  const tracks = facet ? byFacet?.get(facet) ?? [] : [...(byFacet?.values() ?? [])].flat();
  return track ? tracks.includes(track) : tracks.length > 0;
};

const SCORE = {
  type: "object", additionalProperties: false, required: ["impact", "specificity", "credibility", "clarity", "relevance"],
  description: "Your honest rubric score for the new wording: impact 0-3 (a real result), specificity 0-2, credibility 0-2, clarity 0-2, relevance 0-1. Without a real result, impact is at most 1.",
  properties: { impact: { type: "integer", minimum: 0, maximum: 3 }, specificity: { type: "integer", minimum: 0, maximum: 2 }, credibility: { type: "integer", minimum: 0, maximum: 2 }, clarity: { type: "integer", minimum: 0, maximum: 2 }, relevance: { type: "integer", minimum: 0, maximum: 1 } },
};

export const BANK_TOOLS = [
  {
    name: "list_bank_gaps",
    title: "Where the user's resume bank is weak",
    description: "The resume bank's weak spots: wordings a resume can print scored under 9 of 10 and what each lacks (usually a number or result only the user knows), and skills that recent job postings for a track ask for but no printable bullet on that track names, with the entries whose facts already show the skill. Entries hidden from automatic picks and pinned by no approved set are left out: no resume prints them. Also your proposals and what the user decided. Read-only.",
    inputSchema: {
      type: "object",
      properties: { track: { type: "string", enum: TRACKS, description: "Only this resume track." } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "propose_bullet",
    title: "Propose a better wording (the user decides)",
    description: "Propose a new wording for one bullet in the bank. It must pass the resume builder's rules, and every number in it must come from the entry's facts or the user's: never invent a number, result, technology or claim. With skill, the skill must already be in the entry's facts. The user uses it or not on Atriveo; nothing changes before that. A new proposal for the same wording replaces your older one.",
    inputSchema: {
      type: "object",
      properties: {
        ac_id: AC_ID, facet: FACET,
        text: str(400, { minLength: 40, description: "The new wording: one sentence, 18 to 35 words, starting with a past-tense action verb." }),
        why: str(300, { minLength: 3, description: "One line for the user: what is better about it." }),
        score: SCORE,
        skill: str(60, { minLength: 1, description: "The skill gap this fills (from list_bank_gaps), if any." }),
      },
      required: ["ac_id", "text", "why", "score"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "record_fact",
    title: "Keep a fact the user told you",
    description: "The user told you, in your own chat, a fact about one bank entry (a number, a result, a tool they used), usually because you asked. user_words is what the user said, word for word; it is kept as the user's fact for that entry and shown on the Bank page. Only the user's own words count. Then you may propose_bullet with it.",
    inputSchema: {
      type: "object",
      properties: {
        ac_id: AC_ID,
        user_words: str(600, { minLength: 3, description: "The user's message, word for word." }),
        facet: FACET,
      },
      required: ["ac_id", "user_words"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
];
export const BANK_TOOL_NAMES = new Set(BANK_TOOLS.map((t) => t.name));

export const BANK_FLOW = {
  improve_resume_bank: {
    title: "Improve the resume bank",
    description: "The user asks you to work on their resume bullets, or a weak bullet or a skill gap comes up.",
    steps: [
      "Call list_bank_gaps (with track if the user named a role).",
      "For a weak wording: ask the user in your chat for the number or result it lacks (`missing`). Never guess one.",
      "When the user answers, call record_fact with their words exactly.",
      "For a skill gap with `entries_with_it`: the skill is already in those entries' facts, so a wording may name it. Without any: ask the user whether and where they used it, and record_fact their answer before proposing anything.",
      "Write the new wording from the facts only (one sentence, 18 to 35 words, a past-tense action verb from `free_verbs`, one strongest metric), score it honestly, and call propose_bullet. Fix what it refuses and call again.",
      "Tell the user it waits for them on the Bank page or the Agents page. Never say it is on their resume until list_bank_gaps shows it used.",
    ],
  },
};

// ─── Reading the bank ───────────────────────────────────────────────────────

/** Everything an entry's wordings may draw on: its fact, the user's facts, its wordings, its technologies. */
function sourcesOf(ac, facts) {
  return [ac.fact, ...facts, ...(ac.variants || []).flatMap((x) => [x.text, ...(x.earlier_texts || [])]), (ac.signature_technologies || []).join(", ")].filter(Boolean).map(String);
}
async function userFacts(db, acId) {
  return (await db.collection(OVERLAY_COLLECTION).find({ type: "fact", ac_id: acId }).sort({ createdAt: 1 }).toArray()).map((f) => f.text);
}

/** What recent postings ask for, per track code (Open source's daily count; counted here when it hasn't run yet). */
async function demand(db, now) {
  const saved = await db.collection(OSS_STATE).findOne({ _id: "demand" });
  if (saved?.roles) return { roles: saved.roles, postings: saved.postings ?? null, at: saved.at ?? null };
  const since = new Date(+now - 7 * 86_400_000).toISOString();
  const jobs = await db.collection("jobs").aggregate([{ $match: { run_at: { $gte: since } } }, { $sort: { run_at: -1 } }, { $group: { _id: "$job_url", title: { $first: "$title" } } }, { $limit: 600 }]).toArray();
  const text = new Map((await db.collection("descriptions").find({ job_url: { $in: jobs.map((j) => j._id) } }, { projection: { _id: 0, job_url: 1, description: 1 } }).toArray()).map((d) => [d.job_url, d.description]));
  const postings = jobs.filter((j) => j.title && String(text.get(j._id) || "").length > 500).map((j) => ({ title: j.title, description: text.get(j._id) }));
  return { roles: postings.length ? demandOf(postings) : {}, postings: postings.length, at: null };
}

/** Skills a track's postings ask for that no live wording on that track names, and the entries whose facts show the skill. */
function skillGaps(bank, roles, facts, track, pins) {
  const code = TRACK_CODE[track];
  const asked = roles[code];
  if (!asked?.skills?.length) return [];
  const live = bank.acs.filter((a) => !isRetired(a) && onTrack(a, track) && printable(a, pins, { track }));
  const named = new Set(live.flatMap((a) => (a.variants || []).filter((v) => !isRetired(v) && onTrack(v, track) && printable(a, pins, { facet: v.facet ?? "default", track })).flatMap((v) => skillsIn(String(v.text || "")))));
  return asked.skills.filter(([skill, pct]) => pct >= GAP_MIN_PCT && !named.has(skill)).map(([skill, pct]) => ({
    track, skill, asked_by_pct: pct, postings: asked.n,
    entries_with_it: live.filter((a) => skillsIn([a.fact, ...(facts.get(a.id) ?? []), (a.signature_technologies || []).join(", ")].filter(Boolean).join("\n")).includes(skill)).slice(0, 5).map((a) => ({ ac_id: a.id, employer: label(a), fact: norm(a.fact).slice(0, 300) })),
  }));
}
const labels = new Map();
function label(ac) {
  if (!labels.size) for (const e of bankView().entries) labels.set(e.role, e.label);
  return labels.get(ac.role) ?? ac.role;
}

// ─── Running a tool ─────────────────────────────────────────────────────────

/** Runs one of the bank tools. ctx: { agent }. deps: { withDb, now }. */
export async function runBankTool(name, args, ctx, deps) {
  if (!deps.withDb) fail("unavailable", "The database isn't connected.");
  const now = deps.now ? deps.now() : new Date();
  return deps.withDb(async (db) => {
    await syncOverlay(db);
    labels.clear();
    return run(db, name, args, ctx.agent, now);
  });
}

async function run(db, name, args, agent, now) {
  const bank = loadBank();

  if (name === "list_bank_gaps") {
    const view = bankView();
    const pins = pinsOf(view);
    const byId = new Map(bank.acs.map((a) => [a.id, a]));
    const factRows = await db.collection(OVERLAY_COLLECTION).find({ type: "fact" }).toArray();
    const facts = new Map();
    for (const f of factRows) facts.set(f.ac_id, [...(facts.get(f.ac_id) ?? []), f.text]);
    const weak = [];
    for (const e of view.entries) {
      if (e.retired || (args.track && e.tracks.length && !e.tracks.includes(args.track))) continue;
      for (const v of e.variants) {
        if (v.retired || v.strength == null || v.strength >= 9 || (args.track && v.tracks.length && !v.tracks.includes(args.track))) continue;
        if (!printable(byId.get(e.id), pins, { facet: v.facet, track: args.track ?? null })) continue;
        weak.push({ ac_id: e.id, facet: v.facet, employer: e.label, text: v.text, score: v.strength, missing: v.note, entry_fact: e.fact || null, your_facts: e.yourFacts.map((f) => f.text), printed_on: v.pinned.map((p) => `${p.track} · ${p.set}`), ...(v.edited ? { reworded_since_scored: true } : {}) });
      }
    }
    weak.sort((a, b) => a.score - b.score);
    const d = await demand(db, now);
    const gaps = (args.track ? [args.track] : TRACKS).flatMap((t) => skillGaps(bank, d.roles, facts, t, pins));
    const mine = await db.collection(PROPOSALS).find({ agent, createdAt: { $gte: new Date(+now - 14 * 86_400_000).toISOString() } }).sort({ createdAt: -1 }).limit(30).toArray();
    return {
      weak, skill_gaps: gaps, postings_counted: d.postings, free_verbs: freeVerbs(bank, 20),
      your_proposals: mine.map(proposalOut),
      next: weak.length || gaps.length
        ? "Ask the user in your chat for what a weak wording is missing, record_fact their answer, then propose_bullet. Never invent a number or a skill."
        : "Nothing weak right now. Tell the user the bank is in good shape.",
    };
  }

  if (name === "record_fact") {
    const ac = bank.acs.find((a) => a.id === args.ac_id);
    if (!ac) fail("not_found", `There is no bank entry ${args.ac_id}.`, "Call list_bank_gaps and use its ac_id.");
    const facet = args.facet ?? ac.variants?.[0]?.facet ?? "default";
    if (!(ac.variants || []).some((v) => (v.facet ?? "default") === facet)) fail("not_found", `${ac.id} has no wording "${facet}".`, "Leave facet out, or use one from list_bank_gaps.");
    const text = norm(args.user_words);
    if (text.length < 3) fail("bad_request", "Give the user's words.", "Call again with user_words.");
    const at = now.toISOString();
    // The same id as a fact typed on the Bank page: the same words are kept once.
    const id = `fact:${ac.id}:${crypto.createHash("sha256").update(text).digest("hex").slice(0, 8)}`;
    const r = await db.collection(OVERLAY_COLLECTION).updateOne({ _id: id }, { $set: { type: "fact", ac_id: ac.id, facet, text, updatedAt: at }, $setOnInsert: { createdAt: at, source: "chat", agent } }, { upsert: true });
    await syncOverlay(db);
    if (r.upsertedCount) await logEvent(db, { agent, kind: "bank_fact", text: `kept a fact you gave about ${label(ac)} (${ac.id})`, acId: ac.id }, now);
    return {
      ac_id: ac.id, facet, saved: true, ...(r.upsertedCount ? {} : { already_kept: true }), your_facts: await userFacts(db, ac.id),
      next: "Now write a wording from the facts and call propose_bullet. The user decides on Atriveo.",
    };
  }

  if (name === "propose_bullet") {
    const ac = bank.acs.find((a) => a.id === args.ac_id);
    if (!ac) fail("not_found", `There is no bank entry ${args.ac_id}.`, "Call list_bank_gaps and use its ac_id.");
    if (isRetired(ac)) fail("bad_request", `${ac.id} is retired: no resume uses it.`, "Pick another entry from list_bank_gaps.");
    const facet = args.facet ?? ac.variants?.[0]?.facet ?? "default";
    const v = (ac.variants || []).find((x) => (x.facet ?? "default") === facet);
    if (!v) fail("not_found", `${ac.id} has no wording "${facet}".`, "Leave facet out, or use one from list_bank_gaps.");
    if (isRetired(v)) fail("bad_request", `That wording of ${ac.id} is retired.`, "Pick another wording.");
    const text = norm(args.text);
    if (text === norm(v.text)) fail("bad_request", "That is the wording already in the bank.", "Propose a different wording, or nothing.");
    const facts = await userFacts(db, ac.id);
    const sources = sourcesOf(ac, facts);
    const invented = inventedNumbers(text, sources);
    const issues = [...checkText(ac.role, text, bank, { acId: ac.id }), ...(invented.length ? [`states ${invented.join(", ")}, which no fact of this entry or the user's gives`] : [])];
    if (args.skill) {
      const skill = norm(args.skill);
      const inFacts = skillsIn(sources.join("\n")).includes(skill) || sources.some((s) => s.toLowerCase().includes(skill.toLowerCase()));
      if (!inFacts) fail("not_in_facts", `Nothing in ${ac.id}'s facts says the user used ${skill}.`, `Ask the user in your chat whether and where they used ${skill}; record_fact their answer first. Never add a skill they didn't use.`);
      if (!text.toLowerCase().includes(skill.toLowerCase()) && !skillsIn(text).includes(skill)) issues.push(`doesn't name ${skill}`);
    }
    if (issues.length) fail("rules", `Not proposed: ${issues.join("; ")}.`, "Rewrite it to fix every point and call again.");
    const strength = rubricScore(args.score);
    const id = `bp_${crypto.randomBytes(8).toString("hex")}`;
    const at = now.toISOString();
    const older = await db.collection(PROPOSALS).find({ agent, acId: ac.id, facet, status: "pending" }, { projection: { _id: 1 } }).toArray();
    if (older.length) await db.collection(PROPOSALS).updateMany({ _id: { $in: older.map((o) => o._id) }, status: "pending" }, { $set: { status: "replaced", replacedBy: id, decidedAt: at } });
    await db.collection(PROPOSALS).insertOne({
      _id: id, agent, acId: ac.id, facet, role: ac.role, employer: label(ac), oldText: norm(v.text), oldScore: typeof v.strength === "number" ? v.strength : null,
      text, why: norm(args.why).slice(0, 300), parts: args.score, strength, skill: args.skill ? norm(args.skill) : null, status: "pending", createdAt: at,
    });
    await logEvent(db, { agent, kind: "bank_proposed", text: `proposed a new wording for ${label(ac)} (${ac.id}), score ${strength}${args.skill ? `, naming ${norm(args.skill)}` : ""}`, acId: ac.id, proposalId: id }, now);
    const printed = printable(ac, pinsOf(bankView()), { facet });
    return {
      proposal_id: id, status: "pending", ac_id: ac.id, facet, score: strength, ...(older.length ? { replaced: older.map((o) => o._id) } : {}),
      ...(printed ? {} : { used_by_resumes: false }),
      next: printed
        ? "Tell the user it waits for them on the Bank page or the Agents page. Nothing changes on a resume until they use it."
        : `Tell the user it waits for them on the Bank page or the Agents page, and that no resume prints ${ac.id} today: automatic picks skip it and no approved set pins it.`,
    };
  }

  fail("unknown_tool", `Unknown tool ${name}`, "Use tools/list.");
}

const proposalOut = (p) => ({ proposal_id: p._id, ac_id: p.acId, facet: p.facet, text: p.text, score: p.strength, status: p.status === "approved" ? "used" : p.status, created_at: p.createdAt, decided_at: p.decidedAt ?? null, ...(p.error ? { why_not_used: p.error } : {}) });

async function logEvent(db, entry, now) {
  await db.collection("agent_events").insertOne({ _id: `ev_${crypto.randomBytes(8).toString("hex")}`, at: now.toISOString(), ...entry });
}

// ─── The console ────────────────────────────────────────────────────────────

const card = (p) => ({
  id: p._id, agent: p.agent, acId: p.acId, facet: p.facet, employer: p.employer, oldText: p.oldText, oldScore: p.oldScore, text: p.text, why: p.why,
  score: p.strength, parts: p.parts, skill: p.skill ?? null, status: p.status, createdAt: p.createdAt, decidedAt: p.decidedAt ?? null, error: p.error ?? null,
});

/** For the Agents page and the Bank page: proposals waiting, and those decided in the last day. */
export async function bankBoard(db, { now = new Date() } = {}) {
  const since = new Date(+now - 86_400_000).toISOString();
  const rows = await db.collection(PROPOSALS).find({ $or: [{ status: "pending" }, { status: { $in: ["approved", "skipped"] }, decidedAt: { $gte: since } }] }).sort({ createdAt: -1 }).limit(60).toArray();
  return { bank: { pending: rows.filter((p) => p.status === "pending").map(card), decided: rows.filter((p) => p.status !== "pending").map(card) } };
}

/**
 * Use a proposal (the Bank page's own save: the builder's rules and the number check run again, the rubric score is kept)
 * or skip it. A wording changed since the proposal can't be used: the agent proposes again from the new one.
 */
export async function decideBankProposal(db, { id, action } = {}, now = new Date(), Err = Error) {
  if (!PROPOSAL_ID.test(String(id ?? ""))) throw new Err("Unknown proposal");
  const p = await db.collection(PROPOSALS).findOne({ _id: id });
  if (!p) throw new Err("That proposal is gone. Reload the page.");
  if (p.status !== "pending") throw new Err(p.status === "replaced" ? `${displayAgent(p.agent)} proposed a newer wording. Reload the page.` : `This proposal is already ${p.status === "approved" ? "used" : p.status}.`);
  if (action === "skip") {
    const r = await db.collection(PROPOSALS).updateOne({ _id: id, status: "pending" }, { $set: { status: "skipped", decidedAt: now.toISOString() } });
    if (!r.modifiedCount) throw new Err("The proposal changed a moment ago. Reload the page.");
    await logEvent(db, { agent: "you", kind: "bank_skipped", text: `passed on ${owner(displayAgent(p.agent))} wording for ${p.employer} (${p.acId})`, acId: p.acId, proposalId: id }, now);
    return { id, status: "skipped" };
  }
  if (action !== "use") throw new Err("Unknown action");
  await syncOverlay(db);
  const v = loadBank().acs.find((a) => a.id === p.acId)?.variants?.find((x) => (x.facet ?? "default") === p.facet);
  if (!v || norm(v.text) !== p.oldText) throw new Err("That wording changed since the proposal. Ask the agent to propose again.");
  // Claimed first, so a double tap can't save twice.
  const claim = await db.collection(PROPOSALS).updateOne({ _id: id, status: "pending" }, { $set: { status: "using" } });
  if (!claim.modifiedCount) throw new Err("The proposal changed a moment ago. Reload the page.");
  try {
    await approveDraft(db, { acId: p.acId, facet: p.facet, text: p.text, parts: p.parts });
  } catch (e) {
    await db.collection(PROPOSALS).updateOne({ _id: id }, { $set: { status: "pending" } });
    throw new Err(String(e?.message || e).replace(/^Not saved: /, "Not used: "));
  }
  await db.collection(PROPOSALS).updateOne({ _id: id }, { $set: { status: "approved", decidedAt: now.toISOString() } });
  await logEvent(db, { agent: "you", kind: "bank_used", text: `used ${owner(displayAgent(p.agent))} wording for ${p.employer} (${p.acId}), score ${p.strength}`, acId: p.acId, proposalId: id }, now);
  return { id, status: "approved" };
}
