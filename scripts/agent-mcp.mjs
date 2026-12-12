// The agents' door into Atriveo (docs/agent-access.md): Muse, Dots, ChatGPT and your personal agent call tools here
// over MCP (Streamable HTTP, JSON responses, no sessions) at POST /integrations/agent/mcp. Each agent has its own key
// (AGENT_KEYS="name:<sha256 of the key>,..."); a key never opens any dashboard route. Tools: the two resume
// flows (reply with a general resume, or one built for a job description), and follow-ups and replies that wait for
// the user's approval (scripts/agent-workflow.mjs), and every conversation the agents have, kept word for word
// (scripts/agent-conversations.mjs). Every tool call is logged in Mongo agent_calls (no job description text, no message
// text, no file).
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { AgentToolError } from "./agent-errors.mjs";
import { runWorkflowTool, WORKFLOW_FLOWS, WORKFLOW_TOOL_NAMES, WORKFLOW_TOOLS } from "./agent-workflow.mjs";
import { CONVERSATION_FLOW, CONVERSATION_TOOL_NAMES, CONVERSATION_TOOLS, runConversationTool, saveReminder } from "./agent-conversations.mjs";
import { PICK_FLOW, PICK_TOOL_NAMES, PICK_TOOLS, runPickTool } from "./agent-picks.mjs";
import { LOOP_FLOW, LOOP_TOOL_NAMES, LOOP_TOOLS, runLoopTool } from "./agent-loops.mjs";
import { BANK_FLOW, BANK_TOOL_NAMES, BANK_TOOLS, runBankTool } from "./agent-bank.mjs";
import { JOB_PEOPLE_FLOW, JOB_PEOPLE_TOOL_NAMES, JOB_PEOPLE_TOOLS, runJobPeopleTool } from "./agent-job-people.mjs";

export const MCP_PATH = "/integrations/agent/mcp";
export const FILE_PREFIX = "/integrations/agent/file/";
export const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
export const SERVER_VERSION = "1.7.0";
const PDF = "Atishay Kasliwal.pdf";
const MAX_BODY = 1_000_000; // a long conversation goes in parts (save_conversation with the same conversation_key)
const LINK_TTL_MS = 15 * 60 * 1000;
const MIN_JD = 300;
const CUSTOM_ID = /^[a-f0-9]{10}$/;

// ─── Keys ────────────────────────────────────────────────────────────────────

/** "muse:<hex>,dots:<hex>" → [{ name, hash }]; malformed entries are dropped (an empty list lets no one in). */
export function parseAgentKeys(value) {
  return String(value || "").split(",").map((s) => s.trim()).filter(Boolean).map((entry) => {
    const [name, hash] = entry.split(":");
    return /^[a-z][a-z0-9-]{0,30}$/.test(name || "") && /^[a-f0-9]{64}$/.test(hash || "") ? { name, hash } : null;
  }).filter(Boolean);
}

/** The agent a Bearer key belongs to, or null. Compares every hash in constant time. */
export function agentFor(header, keys) {
  if (typeof header !== "string" || !header.startsWith("Bearer ") || header.length > 512 || !keys.length) return null;
  const actual = crypto.createHash("sha256").update(header.slice(7)).digest();
  let found = null;
  for (const { name, hash } of keys) if (crypto.timingSafeEqual(actual, Buffer.from(hash, "hex")) && !found) found = name;
  return found;
}

// ─── Picking a general resume ───────────────────────────────────────────────

// Checked in this order; the first match wins. Nothing matches → Software Engineer (the user's rule, Dec 9 2026).
const TRACK_RULES = [
  ["forward-deployed", /forward[\s-]*deployed|\bFDE\b|solutions?\s+engineer|customer\s+engineer|field\s+engineer|deployment\s+engineer/i],
  ["data-analytics", /data\s+analyst|analytics|business\s+intelligence|\bBI\b|reporting\s+analyst|dashboards?/i],
  ["data-science", /data\s+scien|statistic|research\s+scientist|applied\s+scientist|quantitative/i],
  ["ai-engineer", /\bAI\b|\bML\b|machine\s+learning|\bLLMs?\b|deep\s+learning|\bNLP\b|gen(?:erative)?\s*AI|\bagents?\b|computer\s+vision/i],
  ["software-engineer", /software|backend|back[\s-]end|frontend|front[\s-]end|full[\s-]?stack|platform|infrastructure|developer|\bSWE\b|\bSDE\b/i],
];

/** Which general resume fits a role ("Senior ML Engineer" → ai-engineer). Unsure → software-engineer. */
export function suggestTrack(role) {
  const text = String(role || "").slice(0, 500);
  for (const [track, re] of TRACK_RULES) if (text && re.test(text)) return { track, sure: true };
  return { track: "software-engineer", sure: false };
}

// ─── Download links ─────────────────────────────────────────────────────────

const b64url = (buf) => Buffer.from(buf).toString("base64url");
const sign = (secret, payload) => crypto.createHmac("sha256", secret).update(payload).digest("base64url");

/** A link to one PDF that works for 15 minutes and only while the file is unchanged (its sha256 is in the link). */
export function signFileLink({ secret, rel, sha256, agent, now = Date.now() }) {
  const payload = b64url(JSON.stringify({ r: rel, s: sha256, a: agent, e: now + LINK_TTL_MS }));
  return { token: `${payload}.${sign(secret, payload)}`, expiresAt: new Date(now + LINK_TTL_MS).toISOString() };
}

export function readFileLink({ secret, token, now = Date.now() }) {
  const [payload, mac] = String(token || "").split(".");
  if (!payload || !mac) return null;
  const want = Buffer.from(sign(secret, payload));
  const got = Buffer.from(mac);
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
  let data;
  try { data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")); } catch { return null; }
  if (!data || typeof data.r !== "string" || typeof data.s !== "string" || !(data.e > now)) return null;
  return data;
}

// ─── Tools ──────────────────────────────────────────────────────────────────

/** A refusal the agent must act on: shown as a tool error with what to do next. */
export { AgentToolError };
const STOP = "Do not send a resume. Tell the user what happened and wait.";

const str = (max, extra = {}) => ({ type: "string", maxLength: max, ...extra });
export const TOOLS = [
  {
    name: "list_general_resumes",
    title: "List general resumes",
    description: "The user's five general resumes (Software Engineer, AI Engineer, Data Scientist, Data Analyst, Forward Deployed Engineer) and whether each file is there. Give `role` (the role the conversation is about) to get the one that fits; when nothing fits it suggests Software Engineer.",
    inputSchema: { type: "object", properties: { role: str(300, { description: "The role the conversation is about, e.g. 'Backend Engineer, Payments'." }) }, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "list_custom_resumes",
    title: "List custom resumes",
    description: "Resumes already built for a job description (newest first, at most 50). Check here before build_resume_from_jd: if one exists for the same company and role, use it instead of building again.",
    inputSchema: { type: "object", properties: { company: str(100, { description: "Only resumes whose company contains this (case ignored)." }), title: str(150, { description: "Only resumes whose role title contains this (case ignored)." }) }, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "build_resume_from_jd",
    title: "Build a resume for a job description",
    description: "Builds a one-page resume tailored to a job description with the same pipeline as the user's own resumes (usually under a minute; wait for it) and saves it under Resumes > Your resumes. Send the WHOLE job description text, never a summary. company and title come from the posting or the conversation; never invent them. The same description sent twice returns the resume already built. If it is refused or fails: do not send any resume; tell the user.",
    inputSchema: {
      type: "object",
      properties: {
        jd: str(30000, { minLength: MIN_JD, description: "The full job description text, copied from the posting." }),
        company: str(60, { minLength: 1, description: "The hiring company." }),
        title: str(90, { minLength: 1, description: "The role title exactly as the posting says it." }),
        location: str(60, { description: "Where the job is, if the posting says." }),
      },
      required: ["jd", "company", "title"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "get_resume_pdf",
    title: "Get a resume PDF",
    description: "The PDF of one resume, to attach to a reply. Give exactly one of `track` (a general resume) or `custom_id` (from list_custom_resumes or build_resume_from_jd). Returns the file and a download link that works for 15 minutes. If the file is missing, do not send any resume; tell the user.",
    inputSchema: {
      type: "object",
      properties: {
        track: { type: "string", enum: ["software-engineer", "ai-engineer", "data-science", "data-analytics", "forward-deployed"] },
        custom_id: str(10, { pattern: "^[a-f0-9]{10}$" }),
        include_file: { type: "boolean", description: "Include the PDF bytes in the reply (default true). Set false to get only the link." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  // First messages, follow-ups and replies: Dots and Muse keep the record and ask before anything is sent (scripts/agent-workflow.mjs).
  ...WORKFLOW_TOOLS,
  // Every conversation, word for word with a summary, linked to what it is about (scripts/agent-conversations.mjs).
  ...CONVERSATION_TOOLS,
  // Today's picks: which jobs to apply to today, approved by the user before Today changes (scripts/agent-picks.mjs).
  ...PICK_TOOLS,
  // Loops: what the user said they would do, kept until the user taps Done (scripts/agent-loops.mjs).
  ...LOOP_TOOLS,
  // The resume bank: weak wordings and skill gaps, proposals the user uses or not, and the user's facts (scripts/agent-bank.mjs).
  ...BANK_TOOLS,
  // People for your jobs: who is behind each pick and application, linked by the agents (scripts/agent-job-people.mjs).
  ...JOB_PEOPLE_TOOLS,
];
// ChatGPT reads each tool's sign-in requirement from _meta.securitySchemes.
for (const t of TOOLS) t._meta = { securitySchemes: [{ type: "oauth2", scopes: ["resumes"] }] };
const TOOL_BY_NAME = Object.fromEntries(TOOLS.map((t) => [t.name, t]));

/** Checks arguments against the tool's own inputSchema (the schema agents see is the one enforced). */
export function validateArgs(schema, args) {
  if (args == null) args = {};
  if (typeof args !== "object" || Array.isArray(args)) return "arguments must be an object";
  for (const key of Object.keys(args)) if (!schema.properties[key]) return `unknown argument "${key}"`;
  for (const key of schema.required || []) if (args[key] == null || args[key] === "") return `"${key}" is required`;
  for (const [key, rule] of Object.entries(schema.properties)) {
    const v = args[key];
    if (v == null) continue;
    const bad = checkValue(key, rule, v);
    if (bad) return bad;
  }
  return null;
}

/** One value against its rule: text, a whole number, true/false, an object (checked like arguments), or a list of these. */
function checkValue(key, rule, v) {
  if (rule.type === "object") {
    if (v == null || typeof v !== "object" || Array.isArray(v)) return `"${key}" must be an object`;
    const bad = validateArgs(rule, v);
    return bad ? `${key}: ${bad}` : null;
  }
  if (rule.type === "boolean") return typeof v === "boolean" ? null : `"${key}" must be true or false`;
  if (rule.type === "integer") {
    if (!Number.isInteger(v)) return `"${key}" must be a whole number`;
    if ((rule.minimum != null && v < rule.minimum) || (rule.maximum != null && v > rule.maximum)) return `"${key}" must be from ${rule.minimum ?? "-"} to ${rule.maximum ?? "-"}`;
    return null;
  }
  if (rule.type === "array") {
    if (!Array.isArray(v)) return `"${key}" must be a list`;
    if (rule.minItems != null && v.length < rule.minItems) return `"${key}" needs at least ${rule.minItems} item${rule.minItems === 1 ? "" : "s"}`;
    if (rule.maxItems != null && v.length > rule.maxItems) return `"${key}" has more than ${rule.maxItems} items`;
    for (let i = 0; i < v.length; i++) {
      const item = v[i];
      if (rule.items.type === "object") {
        if (item == null || typeof item !== "object" || Array.isArray(item)) return `"${key}[${i}]" must be an object`;
        const bad = validateArgs(rule.items, item);
        if (bad) return `${key}[${i}]: ${bad}`;
      } else {
        const bad = checkValue(`${key}[${i}]`, rule.items, item);
        if (bad) return bad;
      }
    }
    return null;
  }
  if (typeof v !== "string") return `"${key}" must be text`;
  if (rule.enum && !rule.enum.includes(v)) return `"${key}" must be one of: ${rule.enum.join(", ")}`;
  if (rule.maxLength && v.length > rule.maxLength) return `"${key}" is longer than ${rule.maxLength} characters`;
  if (rule.minLength && v.trim().length < rule.minLength) return key === "jd" ? "Send the whole job description: a few paragraphs at least." : `"${key}" is too short`;
  if (rule.pattern && !new RegExp(rule.pattern).test(v)) return `"${key}" isn't a valid value`;
  return null;
}

const fileFacts = (file) => {
  const stat = fs.statSync(file);
  return { bytes: stat.size, updatedAt: stat.mtime.toISOString() };
};
const exists = (file) => { try { return fs.statSync(file).isFile() && fs.statSync(file).size > 0; } catch { return false; } };
const normalizeJd = (jd) => String(jd || "").replace(/\r/g, "").trim().slice(0, 30_000);
const lower = (s) => String(s || "").trim().toLowerCase();

/** Runs one tool. deps: { outRoot, generalResumes, pastedCollection, startPasted, listPasted, BuilderError, withDb, buildCap, linkSecret, publicUrl }. */
export async function runTool(name, args, ctx, deps) {
  if (WORKFLOW_TOOL_NAMES.has(name)) return runWorkflowTool(name, args, ctx, deps);
  if (CONVERSATION_TOOL_NAMES.has(name)) return runConversationTool(name, args, ctx, deps);
  if (PICK_TOOL_NAMES.has(name)) return runPickTool(name, args, ctx, deps);
  if (LOOP_TOOL_NAMES.has(name)) return runLoopTool(name, args, ctx, deps);
  if (BANK_TOOL_NAMES.has(name)) return runBankTool(name, args, ctx, deps);
  if (JOB_PEOPLE_TOOL_NAMES.has(name)) return runJobPeopleTool(name, args, ctx, deps);
  const { outRoot, generalResumes } = deps;
  const generalFile = (track) => path.join(outRoot, "general", generalResumes[track].folder, PDF);

  if (name === "list_general_resumes") {
    const resumes = Object.entries(generalResumes).map(([track, g]) => {
      const file = generalFile(track);
      const ok = exists(file);
      return { track, title: g.title, available: ok, ...(ok ? { updatedAt: fileFacts(file).updatedAt } : {}) };
    });
    const out = { resumes };
    if (args.role) {
      const { track, sure } = suggestTrack(args.role);
      out.suggested = { track, title: generalResumes[track].title, why: sure ? `"${args.role}" matches ${generalResumes[track].title}.` : `Nothing in "${args.role}" clearly matches a track, so Software Engineer (the default).` };
    }
    return out;
  }

  if (name === "list_custom_resumes") {
    if (!deps.withDb) throw new AgentToolError("unavailable", "The database isn't connected.", STOP);
    const { resumes } = await deps.withDb((db) => deps.listPasted(db));
    const company = lower(args.company), title = lower(args.title);
    return {
      resumes: resumes
        .filter((r) => (!company || lower(r.company).includes(company)) && (!title || lower(r.title).includes(title)))
        .map((r) => ({ custom_id: r.id, company: r.company, title: r.title, location: r.location ?? null, editedByUser: r.edited, available: Boolean(r.pdfPath), createdAt: r.createdAt })),
    };
  }

  if (name === "build_resume_from_jd") {
    if (!deps.withDb) throw new AgentToolError("unavailable", "The database isn't connected.", STOP);
    const jd = normalizeJd(args.jd);
    return deps.withDb(async (db) => {
      // The same description again: the resume already built (only while its PDF is still there).
      const same = await db.collection(deps.pastedCollection).findOne({ jd }, { projection: { jd: 0 }, sort: { createdAt: -1 } });
      if (same && exists(path.join(outRoot, "pasted", same._id, PDF))) {
        return { custom_id: same._id, company: same.company, title: same.title, location: same.location ?? null, reused: true };
      }
      const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      const built = await db.collection("agent_calls").countDocuments({ agent: ctx.agent, tool: name, ok: true, reused: { $ne: true }, at: { $gte: since } });
      if (built >= deps.buildCap) throw new AgentToolError("daily_cap", `This agent already built ${built} resumes in the last 24 hours (the cap is ${deps.buildCap}).`, STOP);
      let result;
      try {
        // Never another email: the header keeps the user's resume email.
        result = await deps.startPasted(db, { jd, company: args.company, title: args.title, location: args.location || "" });
      } catch (e) {
        if (deps.BuilderError && e instanceof deps.BuilderError) throw new AgentToolError("build_refused", String(e.message), STOP);
        throw new AgentToolError("build_failed", "The resume couldn't be built (server error).", STOP);
      }
      const s = result.source;
      return { custom_id: s.pasted, company: s.company, title: s.title, location: s.location ?? null, reused: false };
    });
  }

  if (name === "get_resume_pdf") {
    const hasTrack = Boolean(args.track), hasCustom = Boolean(args.custom_id);
    if (hasTrack === hasCustom) throw new AgentToolError("bad_request", "Give exactly one of track or custom_id.", "Call again with one of them.");
    if (hasCustom && !CUSTOM_ID.test(args.custom_id)) throw new AgentToolError("bad_request", "That custom_id isn't valid.", "Use a custom_id from list_custom_resumes.");
    const rel = hasTrack ? path.join("general", generalResumes[args.track].folder, PDF) : path.join("pasted", args.custom_id, PDF);
    const file = path.join(outRoot, rel);
    if (!exists(file)) {
      const what = hasTrack ? `The ${generalResumes[args.track].title} general resume` : `Custom resume ${args.custom_id}`;
      throw new AgentToolError("missing", `${what} is missing from Atriveo.`, STOP);
    }
    const data = fs.readFileSync(file);
    const sha256 = crypto.createHash("sha256").update(data).digest("hex");
    const link = deps.linkSecret && deps.publicUrl ? signFileLink({ secret: deps.linkSecret, rel, sha256, agent: ctx.agent }) : null;
    return {
      result: {
        filename: PDF,
        bytes: data.length,
        sha256,
        resume: hasTrack ? { track: args.track, title: generalResumes[args.track].title } : { custom_id: args.custom_id },
        url: link ? `${deps.publicUrl}${FILE_PREFIX}${link.token}/${encodeURIComponent(PDF)}` : null,
        urlExpiresAt: link?.expiresAt ?? null,
      },
      file: args.include_file === false ? null : { uri: `atriveo://resume/${hasTrack ? `general/${args.track}` : `custom/${args.custom_id}`}`, mimeType: "application/pdf", blob: data.toString("base64") },
    };
  }

  throw new AgentToolError("unknown_tool", `Unknown tool ${name}`, "Use tools/list.");
}

// ─── Step-by-step guides (MCP prompts and the server instructions) ──────────

export const FLOWS = {
  reply_with_general_resume: {
    title: "Reply with a general resume",
    description: "A recruiter on Gmail or LinkedIn asks for a resume and there is no job description.",
    steps: [
      "Read the conversation and find the role it is about.",
      "Call list_general_resumes with role set to that role. Use its `suggested` track. When nothing clearly fits it suggests Software Engineer: use that.",
      "Call get_resume_pdf with that track.",
      "Attach the PDF (the file, or download it from `url` within 15 minutes) to your reply and send it.",
      "If get_resume_pdf says the file is missing: do not send any resume. Tell the user and stop.",
    ],
  },
  reply_with_custom_resume: {
    title: "Reply with a resume built for a job description",
    description: "The recruiter sent a job description (or a link to one).",
    steps: [
      "Get the FULL job description text. If it is a link, open it and copy the whole posting. Never summarize it.",
      "Find the company, the role title (exactly as written) and the location in it. Never invent the title or company.",
      "Call list_custom_resumes with that company and title. If one is there and available, skip to step 5 with its custom_id.",
      "Call build_resume_from_jd with jd, company, title and location.",
      "Call get_resume_pdf with the custom_id.",
      "Attach the PDF to your reply and send it.",
      "If build_resume_from_jd or get_resume_pdf returns an error: do not send any resume (not a general one either). Tell the user the reason and stop.",
    ],
  },
  ...WORKFLOW_FLOWS,
  ...PICK_FLOW,
  ...LOOP_FLOW,
  ...BANK_FLOW,
  ...JOB_PEOPLE_FLOW,
  ...CONVERSATION_FLOW,
};
// Every flow ends by saving the conversation it was part of.
const SAVE_STEP = "Last: save_conversation for your chat with the user and for each Gmail or LinkedIn thread you read or wrote in (see save_conversations).";
for (const name of Object.keys(FLOWS)) if (name !== "save_conversations") FLOWS[name] = { ...FLOWS[name], steps: [...FLOWS[name].steps, SAVE_STEP] };
const flowText = (f) => `${f.title}\nWhen: ${f.description}\n\n${f.steps.map((s, i) => `${i + 1}. ${s}`).join("\n")}`;

export const INSTRUCTIONS = [
  "Atriveo holds the user's resumes and the record of the people the user talks to about jobs. Use it when you reply to a recruiter or anyone else who needs the user's resume, and to keep every conversation's record.",
  "Never send a message for the user before the user approves it: ask_approval, then the user approves on Atriveo or in your chat (record_chat_approval with the user's own words), then check_approval. Send only the exact approved text, then mark_sent. When check_approval says send_by is atriveo, Atriveo sends it from the user's Gmail: never send that one yourself.",
  "Never mention Atriveo in a message to anyone.",
  "Never apply to a job yourself. You may pick today's jobs (pick_todays_jobs); the user approves the list and applies.",
  "Never finish a loop yourself. Add what the user tells you to do later (add_loop), note progress, and say when one looks done (update_loop with propose_done): the user taps Done.",
  "Never change the user's resume bank yourself and never invent a number, result or skill: propose_bullet from the facts, record_fact what the user tells you, and the user decides.",
  "Save every conversation you have in Atriveo with save_conversation, word for word with a summary: your chat with the user, and every Gmail or LinkedIn thread you read or write in. Before writing to someone, check find_conversations for what was already said.",
  "Never change the words on a resume, never delete a resume, and never put another email on it.",
  "When a tool returns an error, follow its `next` field exactly.",
  "",
  ...Object.values(FLOWS).map(flowText).flatMap((t) => [t, ""]),
].join("\n").trim();

// ─── JSON-RPC over HTTP ─────────────────────────────────────────────────────

const rpcError = (id, code, message) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
const rpcResult = (id, result) => ({ jsonrpc: "2.0", id, result });

async function logCall(deps, entry) {
  if (!deps.withDb) return;
  try { await deps.withDb((db) => db.collection("agent_calls").insertOne(entry)); } catch { /* logging never blocks the agent */ }
}

/** What gets logged about the arguments: never the job description text, only its length. */
function argSummary(name, args) {
  const a = { ...args };
  if (typeof a.jd === "string") { a.jdChars = a.jd.length; delete a.jd; }
  // Messages stay in the drafts and Network, not in the call log.
  for (const k of ["text", "sent_text", "their_message", "user_words", "summary", "title", "query", "note", "why", "deadline"]) if (typeof a[k] === "string") { a[`${k}Chars`] = a[k].length; delete a[k]; }
  // A conversation's words stay in agent_conversations: only how many messages and characters.
  if (Array.isArray(a.messages)) { a.messageCount = a.messages.length; a.messageChars = a.messages.reduce((n, m) => n + String(m?.text ?? "").length, 0); delete a.messages; }
  // Picks: how many, not each reason.
  for (const k of ["picks", "skips", "drop", "tasks", "context"]) if (Array.isArray(a[k])) { a[`${k}Count`] = a[k].length; delete a[k]; }
  return a;
}

export async function handleRpc(msg, ctx, deps) {
  if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return rpcError(msg?.id, -32600, "Invalid request");
  const { id, method } = msg;
  const params = msg.params || {};
  if (id === undefined) return null; // a notification (initialized, cancelled): nothing to answer

  if (method === "initialize") {
    const asked = params.protocolVersion;
    return rpcResult(id, {
      protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
      capabilities: { tools: { listChanged: false }, prompts: { listChanged: false } },
      serverInfo: { name: "atriveo", title: "Atriveo", version: SERVER_VERSION },
      instructions: INSTRUCTIONS,
    });
  }
  if (method === "ping") return rpcResult(id, {});
  if (method === "tools/list") return rpcResult(id, { tools: TOOLS });
  if (method === "prompts/list") return rpcResult(id, { prompts: Object.entries(FLOWS).map(([name, f]) => ({ name, title: f.title, description: f.description })) });
  if (method === "prompts/get") {
    const f = FLOWS[params.name];
    if (!f) return rpcError(id, -32602, `Unknown prompt ${params.name}`);
    return rpcResult(id, { description: f.description, messages: [{ role: "user", content: { type: "text", text: flowText(f) } }] });
  }
  if (method === "tools/call") {
    const tool = TOOL_BY_NAME[params.name];
    if (!tool) return rpcError(id, -32602, `Unknown tool ${params.name}`);
    const args = params.arguments ?? {};
    const started = Date.now();
    const entry = { agent: ctx.agent, tool: tool.name, at: new Date().toISOString() };
    const bad = validateArgs(tool.inputSchema, args);
    if (bad) {
      await logCall(deps, { ...entry, ok: false, error: "bad_request", ms: 0 });
      return rpcResult(id, toolError(new AgentToolError("bad_request", bad, "Fix the arguments and call again.")));
    }
    try {
      const out = await runTool(tool.name, args, ctx, deps);
      if (REMIND_TOOLS.has(tool.name) && out && typeof out === "object" && deps.withDb) {
        const reminder = await deps.withDb((db) => saveReminder(db, ctx.agent)).catch(() => null);
        if (reminder) out.save_conversation = reminder;
      }
      await logCall(deps, { ...entry, args: argSummary(tool.name, args), ok: true, ...(out?.reused ? { reused: true } : {}), ms: Date.now() - started });
      if (tool.name === "get_resume_pdf") {
        const content = [{ type: "text", text: JSON.stringify(out.result) }];
        if (out.file) content.push({ type: "resource", resource: out.file });
        return rpcResult(id, { content, structuredContent: out.result });
      }
      return rpcResult(id, { content: [{ type: "text", text: JSON.stringify(out) }], structuredContent: out });
    } catch (e) {
      const err = e instanceof AgentToolError ? e : new AgentToolError("server_error", "Atriveo had an error.", STOP);
      await logCall(deps, { ...entry, args: argSummary(tool.name, args), ok: false, error: err.code, message: err.message.slice(0, 300), ms: Date.now() - started });
      return rpcResult(id, toolError(err));
    }
  }
  return rpcError(id, -32601, `Method not found: ${method}`);
}

// Tools that mean an agent is in the middle of a conversation: their result reminds it to save the conversation when it hasn't lately.
const REMIND_TOOLS = new Set(["log_event", "ask_approval", "record_chat_approval", "mark_sent", "build_resume_from_jd", "pick_todays_jobs", "record_picks_approval", "add_loop", "update_loop", "propose_bullet", "record_fact", "link_person_to_job"]);

function toolError(err) {
  const body = { error: err.code, message: err.message, next: err.next };
  return { content: [{ type: "text", text: JSON.stringify(body) }], structuredContent: body, isError: true };
}

// Builds run one at a time (each is a LaTeX compile on this server).
let buildChain = Promise.resolve();
/** deps whose startPasted waits its turn: one build at a time, shared by the MCP door and the /agent page. */
export function serializeBuilds(deps) {
  const startPasted = deps.startPasted;
  return { ...deps, startPasted: (db, input) => { const run = buildChain.then(() => startPasted(db, input)); buildChain = run.catch(() => {}); return run; } };
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "private, no-store", ...headers });
  res.end(body == null ? "" : JSON.stringify(body));
}

/**
 * Called before the dashboard token gate (like the Muse bridge). Returns false for any other path.
 * deps: { keys, outRoot, generalResumes, pastedCollection, startPasted, listPasted, BuilderError, withDb, linkSecret, publicUrl, buildCap,
 *   oauthLookup?(authorizationHeader) → { agent } | null, resourceMetadataUrl? }.
 */
export async function handleAgentMcp(req, res, url, deps) {
  if (url.pathname.startsWith(FILE_PREFIX)) return serveFile(req, res, url, deps);
  if (url.pathname !== MCP_PATH) return false;
  // Agents call from servers. A browser page (it sends Origin) is never let in.
  if (req.headers.origin) { send(res, 403, rpcError(null, -32000, "Browsers can't call this endpoint")); return true; }
  // A key (Muse, Dots, your own agent) or a sign-in token (ChatGPT, claude.ai: scripts/agent-oauth.mjs).
  let agent = agentFor(req.headers.authorization, deps.keys);
  if (!agent && deps.oauthLookup) { try { agent = (await deps.oauthLookup(req.headers.authorization))?.agent || null; } catch { agent = null; } }
  if (!agent) {
    const challenge = deps.resourceMetadataUrl ? `Bearer resource_metadata="${deps.resourceMetadataUrl}", scope="resumes"` : 'Bearer realm="atriveo-agents"';
    send(res, 401, rpcError(null, -32001, "Unauthorized"), { "WWW-Authenticate": challenge });
    return true;
  }
  if (req.method !== "POST") { send(res, 405, rpcError(null, -32000, "Use POST"), { Allow: "POST" }); return true; }
  if (!(req.headers["content-type"] || "").startsWith("application/json")) { send(res, 415, rpcError(null, -32700, "Use application/json")); return true; }
  let raw = "";
  for await (const c of req) { raw += c; if (Buffer.byteLength(raw) > MAX_BODY) { send(res, 413, rpcError(null, -32600, "Request too large (1 MB at most). Send a long conversation in parts: save_conversation again with the same conversation_key.")); return true; } }
  let msg;
  try { msg = JSON.parse(raw); } catch { send(res, 400, rpcError(null, -32700, "Parse error")); return true; }
  if (Array.isArray(msg)) { send(res, 400, rpcError(null, -32600, "Batches aren't supported")); return true; }
  try {
    const reply = await handleRpc(msg, { agent }, serializeBuilds({ buildCap: 25, ...deps }));
    if (reply === null) { res.writeHead(202, { "Cache-Control": "no-store" }); res.end(); return true; }
    send(res, 200, reply);
  } catch {
    send(res, 500, rpcError(msg?.id, -32603, "Atriveo had an error"));
  }
  return true;
}

/** GET /integrations/agent/file/<token>/<name>: the PDF a get_resume_pdf link points at, while the link is valid. */
function serveFile(req, res, url, deps) {
  if (req.method !== "GET" && req.method !== "HEAD") { send(res, 405, { ok: false, error: "Use GET" }, { Allow: "GET" }); return true; }
  const token = url.pathname.slice(FILE_PREFIX.length).split("/")[0];
  const data = deps.linkSecret ? readFileLink({ secret: deps.linkSecret, token }) : null;
  if (!data) { send(res, 404, { ok: false, error: "This link expired or isn't valid. Ask Atriveo for the resume again." }); return true; }
  const root = path.resolve(deps.outRoot);
  const file = path.resolve(root, data.r);
  if (!file.startsWith(root + path.sep) || path.extname(file) !== ".pdf" || !exists(file)) { send(res, 404, { ok: false, error: "The resume is missing." }); return true; }
  const bytes = fs.readFileSync(file);
  if (crypto.createHash("sha256").update(bytes).digest("hex") !== data.s) { send(res, 409, { ok: false, error: "The resume changed since this link was made. Ask Atriveo for it again." }); return true; }
  res.writeHead(200, { "Content-Type": "application/pdf", "Content-Length": bytes.length, "Content-Disposition": `attachment; filename="${PDF}"`, "Cache-Control": "private, no-store" });
  res.end(req.method === "HEAD" ? undefined : bytes);
  return true;
}
