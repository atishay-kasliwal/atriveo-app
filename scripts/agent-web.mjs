// The server side of the /agent page (functions/agent/[[path]].ts), for agents that work in a browser (Dots, ChatGPT
// agent mode, Claude in Chrome). The page calls these routes with the website's X-Tailor-Token and the agent's session id;
// they run the same tools as the MCP door (scripts/agent-mcp.mjs: same checks, same call log, same build queue).
// docs/agent-access.md#the-agent-page
//
//   POST /integrations/agent/web/session  {email, agent}          → {sid, expiresAt}   (after you sign the browser in)
//   POST /integrations/agent/web/call     {sid, tool, arguments}  → the tool's result; a build starts in the background
//                                                                    and returns {job} (a build can outlast a request)
//   GET  /integrations/agent/web/job?sid=&job=                    → {status: running | done | failed, ...}
//
// Sessions are rows in agent_oauth_tokens with kind "web", so agent-oauth-admin.mjs lists and cancels them too.
import crypto from "node:crypto";
import { handleRpc, serializeBuilds } from "./agent-mcp.mjs";

export const WEB_PREFIX = "/integrations/agent/web/";
const SESSION_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const JOB_STALE_MS = 10 * 60 * 1000;
const MAX_BODY = 1_000_000; // a long conversation goes in parts (save_conversation with the same conversation_key)
const AGENT_NAME = /^[a-z][a-z0-9-]{0,30}$/;

const rand = (bytes = 24) => crypto.randomBytes(bytes).toString("base64url");
const json = (res, status, body) => { res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "private, no-store" }); res.end(JSON.stringify(body)); };
const tokenEqual = (a, b) => typeof a === "string" && typeof b === "string" && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

async function readJson(req) {
  let raw = "";
  for await (const c of req) { raw += c; if (raw.length > MAX_BODY) return { tooLarge: true }; }
  try { return { body: JSON.parse(raw) }; } catch { return { bad: true }; }
}

/** An active browser session ({ agent, email }) or null. */
async function session(db, sid, now) {
  if (typeof sid !== "string" || !/^web_[A-Za-z0-9_-]{32}$/.test(sid)) return null;
  const s = await db.collection("agent_oauth_tokens").findOne({ _id: sid, kind: "web", revoked: false, refreshExpiresAt: { $gt: new Date(now) } }, { projection: { agent: 1, email: 1 } });
  if (s) db.collection("agent_oauth_tokens").updateOne({ _id: sid }, { $set: { lastUsedAt: new Date(now) } }).catch(() => {});
  return s;
}

/** The tool result of one call, through the MCP handler (validation, the call log, the shared build queue). */
async function callTool(agent, name, args, deps) {
  const reply = await handleRpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, { agent }, deps);
  if (reply.error) return { isError: true, structuredContent: { error: "bad_request", message: reply.error.message, next: "Fix the request and try again." } };
  return reply.result;
}

/**
 * deps: the MCP door's deps ({ withDb, outRoot, generalResumes, startPasted, ... }) plus { tailorToken, now? }.
 * Returns false for any other path.
 */
export async function handleAgentWeb(req, res, url, deps) {
  if (!url.pathname.startsWith(WEB_PREFIX)) return false;
  if (!deps.tailorToken || !deps.withDb || !tokenEqual(req.headers["x-tailor-token"], deps.tailorToken)) { json(res, 401, { ok: false, error: "Unauthorized" }); return true; }
  const now = (deps.now || Date.now)();
  const op = url.pathname.slice(WEB_PREFIX.length);
  await deps.withDb(ensureWebIndexes).catch(() => {});
  const toolDeps = serializeBuilds({ buildCap: 25, ...deps });
  try {
    if (op === "session" && req.method === "POST") {
      const { body, bad, tooLarge } = await readJson(req);
      if (bad || tooLarge) { json(res, 400, { ok: false, error: "Send JSON" }); return true; }
      const { email, agent } = body || {};
      if (typeof email !== "string" || !email.includes("@") || !AGENT_NAME.test(agent || "")) { json(res, 400, { ok: false, error: "email and agent are required" }); return true; }
      const sid = `web_${rand(24)}`;
      const expiresAt = new Date(now + SESSION_TTL_MS);
      await deps.withDb((db) => db.collection("agent_oauth_tokens").insertOne({ _id: sid, kind: "web", agent, email: email.toLowerCase(), revoked: false, createdAt: new Date(now), refreshExpiresAt: expiresAt }));
      json(res, 200, { ok: true, sid, expiresAt: expiresAt.toISOString() });
      return true;
    }

    if (op === "call" && req.method === "POST") {
      const { body, bad, tooLarge } = await readJson(req);
      if (tooLarge) { json(res, 413, { ok: false, error: "Request too large", message: "1 MB at most. Send a long conversation in parts: save_conversation again with the same conversation_key." }); return true; }
      if (bad) { json(res, 400, { ok: false, error: "Send JSON" }); return true; }
      const s = await deps.withDb((db) => session(db, body?.sid, now));
      if (!s) { json(res, 401, { ok: false, error: "session", message: "This agent's sign-in ended. Sign it in again." }); return true; }
      const name = String(body.tool || "");
      const args = body.arguments ?? {};
      if (name === "build_resume_from_jd") {
        // Started here, finished in the background: the page checks back on the job.
        const job = `job_${rand(18)}`;
        await deps.withDb((db) => db.collection("agent_web_jobs").insertOne({ _id: job, sid: s._id, agent: s.agent, status: "running", createdAt: new Date(now) }));
        callTool(s.agent, name, args, toolDeps)
          .then((r) => deps.withDb((db) => db.collection("agent_web_jobs").updateOne({ _id: job }, { $set: r.isError ? { status: "failed", ...pick(r.structuredContent), doneAt: new Date() } : { status: "done", result: r.structuredContent, doneAt: new Date() } })))
          .catch(() => deps.withDb((db) => db.collection("agent_web_jobs").updateOne({ _id: job }, { $set: { status: "failed", error: "server_error", message: "Atriveo had an error.", next: "Do not send a resume. Tell the user what happened and wait.", doneAt: new Date() } })).catch(() => {}));
        json(res, 202, { ok: true, job });
        return true;
      }
      json(res, 200, { ok: true, agent: s.agent, result: await callTool(s.agent, name, args, toolDeps) });
      return true;
    }

    if (op === "job" && req.method === "GET") {
      const out = await deps.withDb(async (db) => {
        const s = await session(db, url.searchParams.get("sid"), now);
        if (!s) return { status: 401, body: { ok: false, error: "session", message: "This agent's sign-in ended. Sign it in again." } };
        const j = await db.collection("agent_web_jobs").findOne({ _id: String(url.searchParams.get("job") || ""), sid: s._id });
        if (!j) return { status: 404, body: { ok: false, error: "unknown_job", message: "No such build. Start it again." } };
        if (j.status === "running" && now - j.createdAt.getTime() > JOB_STALE_MS) {
          return { status: 200, body: { ok: true, status: "failed", error: "build_failed", message: "The build took too long.", next: "Do not send a resume. Tell the user what happened and wait." } };
        }
        return { status: 200, body: { ok: true, status: j.status, ...(j.result ? { result: j.result } : {}), ...(j.status === "failed" ? pick(j) : {}) } };
      });
      json(res, out.status, out.body);
      return true;
    }
    json(res, 404, { ok: false, error: "Unknown agent page request" });
  } catch {
    json(res, 500, { ok: false, error: "server_error", message: "Atriveo had an error." });
  }
  return true;
}

const pick = (o) => ({ error: o?.error, message: o?.message, next: o?.next });

let indexed = false;
/** The jobs collection forgets finished builds after a day. */
export async function ensureWebIndexes(db) {
  if (indexed) return;
  indexed = true;
  try { await db.collection("agent_web_jobs").createIndex({ createdAt: 1 }, { expireAfterSeconds: 24 * 60 * 60 }); } catch { indexed = false; }
}
