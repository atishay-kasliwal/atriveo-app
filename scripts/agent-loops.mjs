// Loops for agents (docs/agent-workflow.md#loops): Dots and Muse see the user's open loops (things the user said they would do),
// add one when the user tells them something to do later, note progress, and say when a loop looks done. Only the user finishes a
// loop: a "done" from an agent is a suggestion the user answers with Done or Not yet, on the Agents page or the Loops page.
// A loop an agent adds waits for the user to confirm it, like any thought Codex read, before it reminds anyone.
//
//   Agents:  list_loops, add_loop, update_loop
//   Console: the Loops API (/api/loops, scripts/loops-routes.mjs), plus POST /loops/<id>/not-done
//
// Mongo: captures and capture_events (scripts/loops.mjs). The agents' own record goes to agent_events (Activity).
import crypto from "node:crypto";
import { AgentToolError } from "./agent-errors.mjs";
import { ACTION_TYPES, PRIORITIES } from "./loops-schema.mjs";
import { captureFromAgent, listCaptures, LoopsError, noteFromAgent, proposeDone } from "./loops.mjs";

const LIST_DEFAULT = 30, LIST_MAX = 100;
const LOOP_ID = { type: "string", minLength: 8, maxLength: 64, pattern: "^[A-Za-z0-9_-]{8,64}$", description: "A loop_id from list_loops or add_loop." };
const NO_CHANGE = "Change nothing. Tell the user what happened and wait.";
const fail = (code, message, next = NO_CHANGE) => { throw new AgentToolError(code, message, next); };
const str = (max, extra = {}) => ({ type: "string", maxLength: max, ...extra });
const clean = (v, max) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const displayAgent = (a) => String(a || "").replace(/^./, (c) => c.toUpperCase());

// What the agent asks for, and the Loops states it means.
const VIEWS = {
  open: ["ACTIVE", "SNOOZED"],
  to_confirm: ["NEEDS_REVIEW"],
  waiting: ["RECORDED", "TRANSCRIBING", "WAITING_FOR_CODEX", "PROCESSING", "FAILED"],
  done: ["COMPLETED"],
};
const STATE = { ACTIVE: "open", SNOOZED: "snoozed", NEEDS_REVIEW: "to_confirm", COMPLETED: "done", DISMISSED: "dismissed" };

export const LOOP_TOOLS = [
  {
    name: "list_loops",
    title: "The user's loops",
    description: "The user's loops: things the user said they would do (message someone, follow up, apply, prepare), kept until done, with their tasks, when the user is next reminded, your notes, and any done you suggested. Default: the open ones, longest waiting first. Read-only.",
    inputSchema: {
      type: "object",
      properties: {
        show: { type: "string", enum: ["open", "to_confirm", "waiting", "done", "all"], description: "open (default): confirmed and not done. to_confirm: waiting for the user to confirm. waiting: not read yet. done: finished. all: every one but dismissed." },
        query: str(120, { minLength: 2, description: "Only loops whose company, person, role, words or tasks have all these words." }),
        limit: { type: "integer", minimum: 1, maximum: LIST_MAX, description: `How many (default ${LIST_DEFAULT}).` },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "add_loop",
    title: "Add a loop the user told you (the user confirms)",
    description: "The user told you, in your own chat, something they want to do later (\"remind me to message Sarah about the NVIDIA role\"). Add it as a loop: user_words is what the user said, word for word; the rest is your reading of it. Never invent a company, person, role or deadline the user didn't say. It waits for the user to confirm it on Atriveo before any reminder. Check list_loops first so you don't add the same thing twice.",
    inputSchema: {
      type: "object",
      properties: {
        user_words: str(12000, { minLength: 3, description: "The user's message, word for word. Only the user's own words in your chat, never someone else's message." }),
        summary: str(300, { minLength: 3, description: "One plain sentence: the action and who or what it involves." }),
        tasks: {
          type: "array", minItems: 1, maxItems: 8, description: "What the user must do, each a short imperative (\"Message Sarah about the NVIDIA role\").",
          items: { type: "object", properties: { title: str(200, { minLength: 3 }), description: str(400), priority: { type: "string", enum: PRIORITIES } }, required: ["title"], additionalProperties: false },
        },
        company: str(120), position: str(160, { description: "The role, as the user said it." }), person: str(120),
        action_type: { type: "string", enum: ACTION_TYPES, description: "outreach, follow_up, apply, referral, prepare or other." },
        context: { type: "array", maxItems: 12, items: str(300), description: "Facts the user gave (\"Met Sarah at All Things Open\")." },
        deadline: str(120, { description: "Only if the user said one." }),
        reminder_hours: { type: "integer", minimum: 1, maximum: 168, description: "Only if the user asked how often to be reminded." },
      },
      required: ["user_words", "summary", "tasks"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "update_loop",
    title: "Note progress on a loop, or say it looks done",
    description: "note: one line on what happened (\"Sent Sarah the message on LinkedIn, Thu Dec 10\"). propose_done: you think the loop (or one task, task_id) is done; say why. The user finishes it with Done, or answers Not yet: you never finish a loop yourself.",
    inputSchema: {
      type: "object",
      properties: {
        loop_id: LOOP_ID,
        note: str(500, { minLength: 3 }),
        propose_done: { type: "boolean" },
        task_id: str(40, { minLength: 1, description: "With propose_done: only this task looks done." }),
        why: str(300, { minLength: 3, description: "With propose_done: what shows it is done (\"Priya replied to the message on Dec 10\")." }),
      },
      required: ["loop_id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
];
export const LOOP_TOOL_NAMES = new Set(LOOP_TOOLS.map((t) => t.name));

export const LOOP_FLOW = {
  keep_loops: {
    title: "Keep the user's loops",
    description: "The user tells you something to do later, or you did something (sent a message, logged a reply) that a loop is about.",
    steps: [
      "Call list_loops (with query for the company or person) to see what the user already has open.",
      "If the user told you something new to do later, call add_loop with their words exactly and your reading: summary, tasks, and company, role and person only if they said them. Tell the user it is waiting for them to confirm on Atriveo.",
      "When you did something a loop is about, call update_loop with a one-line note, with the date.",
      "When a loop (or one task) looks done, call update_loop with propose_done and why. Never say it is finished: the user taps Done or Not yet.",
    ],
  },
};

// ─── Whose loops ────────────────────────────────────────────────────────────

/** Loops belong to a signed-in user: the user the reminders go to (PUSH_EVENT_USER_ID), else whoever has captured something. */
async function userOf(db, deps) {
  const set = String(deps.loopsUser ?? process.env.LOOPS_AGENT_USER ?? process.env.PUSH_EVENT_USER_ID ?? "").trim().toLowerCase();
  if (set) return set;
  const last = await db.collection("captures").findOne({}, { sort: { createdAt: -1 }, projection: { userId: 1 } });
  if (!last?.userId) fail("unavailable", "Loops isn't set up yet: the user hasn't captured anything.", "Tell the user to capture one thought on Atriveo's Loops first.");
  return last.userId;
}

// ─── Running a tool ─────────────────────────────────────────────────────────

/** Runs one of the loop tools. ctx: { agent }. deps: { withDb, now, loopsUser? }. */
export async function runLoopTool(name, args, ctx, deps) {
  if (!deps.withDb) fail("unavailable", "The database isn't connected.");
  const now = deps.now ? deps.now() : new Date();
  return deps.withDb(async (db) => {
    const userId = await userOf(db, deps);
    try { return await run(db, userId, name, args, ctx.agent, now); }
    catch (e) {
      if (!(e instanceof LoopsError)) throw e;
      if (e.status === 404) fail("not_found", e.message, "Call list_loops and use its loop_id and task_id.");
      if (e.status === 409) fail("not_open", e.message, "Call list_loops: only open loops take a note or a done.");
      fail("bad_request", e.message, "Fix it and call again.");
    }
  });
}

async function run(db, userId, name, args, agent, now) {
  if (name === "list_loops") {
    const show = args.show ?? "open";
    const statuses = show === "all" ? [...VIEWS.open, ...VIEWS.to_confirm, ...VIEWS.waiting, ...VIEWS.done] : VIEWS[show];
    const rows = [];
    for (const status of statuses) rows.push(...(await listCaptures(db, userId, { status, q: clean(args.query, 120), limit: LIST_MAX })).captures);
    const waitingSince = (c) => c.confirmedAt ?? c.createdAt;
    rows.sort((a, b) => (show === "done" ? +new Date(b.completedAt ?? 0) - +new Date(a.completedAt ?? 0) : +new Date(waitingSince(a)) - +new Date(waitingSince(b))));
    const limit = args.limit ?? LIST_DEFAULT;
    return {
      show, matching: rows.length, loops: rows.slice(0, limit).map(loopOut),
      ...(rows.length > limit ? { more: `${rows.length - limit} more; raise limit or use query.` } : {}),
      next: "Note progress with update_loop. When one looks done, update_loop with propose_done and why: the user finishes it.",
    };
  }

  if (name === "add_loop") {
    const words = String(args.user_words ?? "").trim();
    // The same words from the same agent are the same loop: a retried call never adds a second one.
    const id = `ag_${crypto.createHash("sha256").update(`${agent}\n${words.replace(/\s+/g, " ").toLowerCase()}`).digest("hex").slice(0, 20)}`;
    const structured = {
      summary: args.summary, company: args.company ?? null, position: args.position ?? null, person: args.person ?? null, intent: null,
      action_type: args.action_type ?? "other", context: args.context ?? [], deadline: args.deadline ?? null, suggested_reminder_hours: args.reminder_hours ?? null,
      tasks: args.tasks.map((t) => ({ title: t.title, description: t.description ?? null, priority: t.priority ?? "medium" })),
    };
    const r = await captureFromAgent(db, userId, { id, text: words, structured, agent }, now);
    if (!r.existed) await logEvent(db, { agent, kind: "loop_added", text: `added a loop to confirm: ${clean(args.summary, 120)}`, loopId: id }, now);
    return {
      ...loopOut(r.capture), ...(r.existed ? { already_added: true } : {}),
      next: "Tell the user it is waiting for them to confirm on Atriveo (Loops). Nothing reminds them until they do.",
    };
  }

  if (name === "update_loop") {
    if (!args.note && !args.propose_done) fail("bad_request", "Give a note, or propose_done with why.", "Call again with note or propose_done.");
    if (args.propose_done && !args.why) fail("bad_request", "Say why it looks done.", "Add why and call again.");
    if (args.task_id && !args.propose_done) fail("bad_request", "task_id goes with propose_done.", "Call again with propose_done, or without task_id.");
    let c;
    if (args.note) {
      c = (await noteFromAgent(db, userId, args.loop_id, { agent, text: args.note }, now)).capture;
      await logEvent(db, { agent, kind: "loop_note", text: `noted on a loop: ${clean(c.view?.summary, 100)}`, loopId: c.id }, now);
    }
    if (args.propose_done) {
      c = (await proposeDone(db, userId, args.loop_id, { agent, why: args.why, taskId: args.task_id ?? null }, now)).capture;
      const task = args.task_id ? c.tasks.find((t) => t.id === args.task_id)?.title : null;
      await logEvent(db, { agent, kind: "loop_done_proposed", text: `thinks ${task ? `"${clean(task, 80)}" is` : "a loop is"} done: ${clean(c.view?.summary, 100)}`, loopId: c.id }, now);
    }
    return {
      ...loopOut(c),
      next: args.propose_done ? "Waiting for the user to tap Done or Not yet on Atriveo. Don't tell anyone it is finished." : "Noted.",
    };
  }

  fail("unknown_tool", `Unknown tool ${name}`, "Use tools/list.");
}

const iso = (d) => (d ? new Date(d).toISOString() : null);
function loopOut(c) {
  const v = c.view ?? {};
  return {
    loop_id: c.id, status: STATE[c.status] ?? "waiting", summary: v.summary ?? null, company: v.company ?? null, position: v.position ?? null, person: v.person ?? null,
    tasks: (c.tasks ?? []).map((t) => ({ task_id: t.id, title: t.title, priority: t.priority, done: t.done })),
    ...(c.addedBy ? { added_by: displayAgent(c.addedBy) } : {}),
    created_at: iso(c.createdAt), waiting_since: iso(c.confirmedAt ?? c.createdAt), next_reminder_at: iso(c.reminder?.nextAt), completed_at: iso(c.completedAt),
    last_note: c.lastNote ? { by: displayAgent(c.lastNote.agent), text: c.lastNote.text, at: iso(c.lastNote.at) } : null,
    proposed_done: c.proposedDone ? { by: displayAgent(c.proposedDone.agent), why: c.proposedDone.why, task_id: c.proposedDone.taskId, at: iso(c.proposedDone.at) } : null,
  };
}

async function logEvent(db, entry, now) {
  await db.collection("agent_events").insertOne({ _id: `ev_${crypto.randomBytes(8).toString("hex")}`, at: now.toISOString(), ...entry });
}
