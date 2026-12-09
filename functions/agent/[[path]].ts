// apply.atriveo.com/agent: Atriveo's resume tools as a plain page, for agents that work in a browser (Dots, ChatGPT agent
// mode, Claude in Chrome). docs/agent-access.md#the-agent-page
//
// Its own sign-in: you sign the agent's browser in once with Google (/agent/signin), and it gets an `atriveo_agent`
// cookie (90 days) that opens only these pages. That cookie has no email and is signed with a key of its own, so it can
// never stand in for the console's sign-in. Every action goes to the dashboard server (scripts/agent-web.mjs) with the
// website's server token and the session id, and runs the same tools, checks and call log as the MCP door.
import { type AdminEnv } from "../_lib/admin";
import { AGENT_NAME, AGENT_SESSION_DAYS as SESSION_DAYS, agentSessionOf, clearAgentCookie as clearCookie, type AgentSession as Session } from "../_lib/agentSession";

interface Env extends AdminEnv { JWT_SECRET: string; TAILOR_ORIGIN: string; TAILOR_TOKEN: string }
type ToolResult = { isError?: boolean; structuredContent?: Record<string, unknown>; content?: { type: string; resource?: { blob: string } }[] };

const PDF_NAME = "Atishay Kasliwal.pdf";
const sessionOf = (request: Request, env: Env) => agentSessionOf(request, env.JWT_SECRET);

async function hmac(secret: string, text: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text));
  return btoa(String.fromCharCode(...new Uint8Array(mac))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
const formToken = (env: Env, s: Session) => hmac(`agent-page:${env.JWT_SECRET}`, `agent-build:${s.sid}`);

const server = (env: Env, path: string, init: RequestInit = {}) =>
  fetch(new URL(path, env.TAILOR_ORIGIN.trim()), { ...init, headers: { ...(init.headers || {}), "X-Tailor-Token": env.TAILOR_TOKEN }, redirect: "manual", signal: AbortSignal.timeout(25000) });

class SessionEnded extends Error {}
async function call(env: Env, s: Session, tool: string, args: Record<string, unknown>): Promise<{ status: number; body: { ok?: boolean; result?: ToolResult; job?: string; message?: string } }> {
  const res = await server(env, "/integrations/agent/web/call", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sid: s.sid, tool, arguments: args }) });
  if (res.status === 401) throw new SessionEnded();
  return { status: res.status, body: await res.json() };
}

// ─── HTML ────────────────────────────────────────────────────────────────────

const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const HEADERS = {
  "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY",
  // form-action also covers the redirects after a submit: Sign in goes /agent/signin -> /api/auth/google -> Google, so
  // Google's sign-in page must be allowed or the browser silently stays on this page.
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://accounts.google.com; frame-ancestors 'none'; base-uri 'none'",
};
function html(title: string, body: string, { status = 200, refresh, cookie }: { status?: number; refresh?: number; cookie?: string } = {}) {
  const headers = new Headers(HEADERS);
  if (cookie) headers.append("Set-Cookie", cookie);
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${refresh ? `<meta http-equiv="refresh" content="${refresh}">` : ""}<title>${esc(title)}</title>
<style>body{margin:0;background:#fff;color:#16181d;font:16px/1.55 system-ui,sans-serif}main{max-width:820px;margin:0 auto;padding:28px 20px 60px}h1{font-size:24px;margin:0 0 4px}h2{font-size:19px;margin:32px 0 8px;padding-top:16px;border-top:1px solid #e3e5ea}.muted{color:#5c6370;font-size:14px}table{border-collapse:collapse;width:100%}td,th{text-align:left;padding:8px 6px;border-bottom:1px solid #eceef2;vertical-align:top}label{display:block;font-weight:600;margin:12px 0 4px}input[type=text],textarea,select{width:100%;box-sizing:border-box;font:inherit;padding:8px;border:1px solid #c9cdd4;border-radius:8px}textarea{min-height:220px}button,.button{display:inline-block;font:inherit;font-weight:600;padding:9px 16px;border-radius:8px;border:1px solid #2455e8;background:#2455e8;color:#fff;text-decoration:none;cursor:pointer;margin-top:12px}.ok{background:#eaf7ee;border:1px solid #9ed3ad;padding:12px;border-radius:8px}.stop{background:#fdecec;border:1px solid #e8a3a3;padding:12px;border-radius:8px}.pick{background:#eef3ff;border:1px solid #a9bdf5;padding:12px;border-radius:8px}ol{padding-left:22px}code{background:#f2f3f5;padding:1px 4px;border-radius:4px}</style>
<main>${body}</main></html>`, { status, headers });
}

const RULES = `<ol>
<li><strong>A recruiter asks for a resume and there is no job description:</strong> type the role in <em>Which general resume?</em>, press <em>Find</em>, and download the one marked <strong>Use this one</strong>. Attach it to the reply.</li>
<li><strong>They sent a job description:</strong> first look in <em>Resumes already built</em> for the same company and role. If none, paste the <strong>whole</strong> job description (never a summary) with the company and the exact role title under <em>Build a resume for a job description</em>, press <em>Build</em>, wait on the next page (it refreshes by itself, usually under a minute), then download it.</li>
<li><strong>If anything shows an error in red:</strong> do not send any resume, not even a general one. Tell the user what it said and stop.</li>
<li>Never invent a company or role title. Never change a resume's words.</li>
</ol>`;

function signInPage(note = "") {
  return html("Sign in an agent · Atriveo", `<h1>Sign in an agent</h1>
<p>This page gives an agent working in this browser (Dots, ChatGPT agent mode, Claude in Chrome) Atriveo's resumes, and nothing else in Atriveo.</p>
${note ? `<p class="stop">${esc(note)}</p>` : ""}
<p>The person who owns Atriveo signs in once with Google. The sign-in lasts ${SESSION_DAYS} days and only opens this page.</p>
<form method="get" action="/agent/signin"><label for="agent">Which agent is this?</label>
<input type="text" id="agent" name="agent" value="dots" pattern="[a-z][a-z0-9-]{0,30}" required>
<p class="muted">Lowercase letters, digits and dashes. It names the agent in the call log.</p>
<button type="submit">Sign in with Google</button></form>`, { status: note ? 401 : 200, cookie: note ? clearCookie : undefined });
}

function stopBox(sc: Record<string, unknown> | undefined) {
  // A form mistake can be fixed here; anything else means stop.
  const next = sc?.error === "bad_request" ? "Go back to the form on Atriveo resumes, fix it and press Build again." : sc?.next || "Do not send a resume. Tell the user what happened and wait.";
  return `<div class="stop" id="error"><strong>${esc(sc?.message || "Atriveo had an error.")}</strong><br>${esc(next)}</div>`;
}

async function mainPage(env: Env, s: Session, url: URL) {
  const role = (url.searchParams.get("role") || "").slice(0, 300);
  const company = (url.searchParams.get("company") || "").slice(0, 100);
  const title = (url.searchParams.get("title") || "").slice(0, 150);
  const [general, custom] = await Promise.all([
    call(env, s, "list_general_resumes", role ? { role } : {}),
    call(env, s, "list_custom_resumes", { ...(company ? { company } : {}), ...(title ? { title } : {}) }),
  ]);
  const g = general.body.result?.structuredContent as { resumes?: { track: string; title: string; available: boolean; updatedAt?: string }[]; suggested?: { track: string; title: string; why: string } } | undefined;
  const c = custom.body.result?.structuredContent as { resumes?: { custom_id: string; company: string; title: string; location: string | null; available: boolean; createdAt: string }[] } | undefined;
  const suggested = g?.suggested?.track;
  const generalRows = (g?.resumes || []).map((r) => `<tr${r.track === suggested ? ' class="pick"' : ""}><td>${esc(r.title)}${r.track === suggested ? " <strong>← Use this one</strong>" : ""}</td>
<td>${r.available ? `<a class="button" href="/agent/pdf?track=${esc(r.track)}">Download PDF</a>` : '<span class="stop">Missing: do not send a resume, tell the user</span>'}</td></tr>`).join("");
  const customRows = (c?.resumes || []).map((r) => `<tr><td>${esc(r.company)}</td><td>${esc(r.title)}</td><td>${esc(r.location || "")}</td><td class="muted">${esc(r.createdAt.slice(0, 10))}</td>
<td>${r.available ? `<a class="button" href="/agent/pdf?custom=${esc(r.custom_id)}">Download PDF</a>` : '<span class="muted">file missing</span>'}</td></tr>`).join("");
  const token = await formToken(env, s);
  return html("Atriveo resumes for agents", `<h1>Atriveo resumes</h1>
<p class="muted">Signed in as agent <strong>${esc(s.agent)}</strong>. Everything you do here is logged under that name.</p>
<h2>How to use this page</h2>${RULES}

<h2 id="general">Which general resume?</h2>
<form method="get" action="/agent#general"><label for="role">The role the conversation is about</label>
<input type="text" id="role" name="role" value="${esc(role)}" placeholder="e.g. Backend Engineer, Payments"><button type="submit">Find</button></form>
${g?.suggested ? `<p class="pick" id="suggested">Use <strong>${esc(g.suggested.title)}</strong>. ${esc(g.suggested.why)}</p>` : ""}
${general.body.result?.isError ? stopBox(general.body.result.structuredContent) : `<table><tbody>${generalRows}</tbody></table>`}

<h2 id="custom">Resumes already built</h2>
<form method="get" action="/agent#custom"><label for="company">Company</label><input type="text" id="company" name="company" value="${esc(company)}">
<label for="title">Role title</label><input type="text" id="title" name="title" value="${esc(title)}"><button type="submit">Search</button></form>
${custom.body.result?.isError ? stopBox(custom.body.result.structuredContent) : customRows ? `<table><thead><tr><th>Company</th><th>Role</th><th>Location</th><th>Built</th><th></th></tr></thead><tbody>${customRows}</tbody></table>` : '<p class="muted" id="none">None found.</p>'}

<h2 id="build">Build a resume for a job description</h2>
<form method="post" action="/agent/build"><input type="hidden" name="token" value="${esc(token)}">
<label for="jd">The whole job description</label><textarea id="jd" name="jd" required minlength="300" maxlength="30000"></textarea>
<label for="b-company">Company</label><input type="text" id="b-company" name="company" required maxlength="60">
<label for="b-title">Role title, exactly as the posting says</label><input type="text" id="b-title" name="title" required maxlength="90">
<label for="b-location">Location (if the posting says)</label><input type="text" id="b-location" name="location" maxlength="60">
<button type="submit">Build</button></form>
<form method="post" action="/agent/signout"><button type="submit" style="background:#fff;color:#16181d;border-color:#c9cdd4">Sign this agent out</button></form>`);
}

function jobPage(job: string, status: { status?: string; result?: Record<string, unknown>; message?: string; next?: string; error?: string }) {
  if (status.status === "running") {
    return html("Building… · Atriveo", `<h1>Building the resume…</h1><p id="building">This usually takes under a minute. This page checks again every 5 seconds by itself; wait here.</p><p class="muted">Build ${esc(job)}</p>`, { refresh: 5 });
  }
  if (status.status === "done" && status.result) {
    const r = status.result;
    return html("Resume ready · Atriveo", `<h1>Resume ready</h1><div class="ok" id="ready">${esc(r.company)}, ${esc(r.title)}${r.reused ? " (already built before, reused)" : ""}</div>
<p><a class="button" id="download" href="/agent/pdf?custom=${esc(r.custom_id)}">Download PDF</a></p><p><a href="/agent">Back to Atriveo resumes</a></p>`);
  }
  return html("Couldn't build it · Atriveo", `<h1>Couldn't build the resume</h1>${stopBox(status as Record<string, unknown>)}<p><a href="/agent">Back to Atriveo resumes</a></p>`, { status: 200 });
}

// ─── Routes ─────────────────────────────────────────────────────────────────

export const onRequest: PagesFunction<Env> = async ({ request, env }) => {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";

  if (path === "/agent/signin" && request.method === "GET") {
    const agent = url.searchParams.get("agent") || "";
    if (!AGENT_NAME.test(agent)) return signInPage("Use lowercase letters, digits and dashes for the agent's name.");
    return new Response(null, { status: 302, headers: { Location: "/api/auth/google", "Set-Cookie": `agent_signin=${agent}; HttpOnly; Secure; SameSite=Lax; Path=/api/auth; Max-Age=600` } });
  }
  if (path === "/agent/signout" && request.method === "POST") {
    return new Response(null, { status: 303, headers: { Location: "/agent", "Set-Cookie": clearCookie } });
  }

  const s = await sessionOf(request, env);
  if (!s) return signInPage();

  try {
    if (path === "/agent" && request.method === "GET") return await mainPage(env, s, url);

    if (path === "/agent/build" && request.method === "POST") {
      const form = await request.formData();
      if (String(form.get("token") || "") !== (await formToken(env, s))) return html("Bad request", `<h1>This form isn't valid</h1><p><a href="/agent">Open Atriveo resumes again</a></p>`, { status: 403 });
      const args: Record<string, string> = {};
      for (const k of ["jd", "company", "title", "location"]) { const v = String(form.get(k) || "").trim(); if (v) args[k] = v; }
      const { body } = await call(env, s, "build_resume_from_jd", args);
      if (!body.job) return html("Couldn't build it · Atriveo", `<h1>Couldn't start the build</h1>${stopBox(undefined)}`);
      return new Response(null, { status: 303, headers: { Location: `/agent/job/${body.job}`, "Cache-Control": "no-store" } });
    }

    const jobMatch = /^\/agent\/job\/(job_[A-Za-z0-9_-]{24})$/.exec(path);
    if (jobMatch && request.method === "GET") {
      const res = await server(env, `/integrations/agent/web/job?sid=${encodeURIComponent(s.sid)}&job=${jobMatch[1]}`);
      if (res.status === 401) throw new SessionEnded();
      if (res.status === 404) return html("Unknown build · Atriveo", `<h1>No such build</h1><p>Start it again from <a href="/agent#build">Atriveo resumes</a>.</p>`, { status: 404 });
      return jobPage(jobMatch[1], await res.json());
    }

    if (path === "/agent/pdf" && request.method === "GET") {
      const track = url.searchParams.get("track"), custom = url.searchParams.get("custom");
      const { body } = await call(env, s, "get_resume_pdf", { ...(track ? { track } : {}), ...(custom ? { custom_id: custom } : {}) });
      const r = body.result;
      const blob = r?.content?.find((x) => x.type === "resource")?.resource?.blob;
      if (!r || r.isError || !blob) return html("No resume · Atriveo", `<h1>No resume to send</h1>${stopBox(r?.structuredContent)}<p><a href="/agent">Back</a></p>`, { status: 404 });
      const bytes = Uint8Array.from(atob(blob), (ch) => ch.charCodeAt(0));
      return new Response(bytes, { headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${PDF_NAME}"`, "Cache-Control": "no-store", "Content-Length": String(bytes.length) } });
    }
    return html("Not found", `<h1>Not found</h1><p><a href="/agent">Atriveo resumes</a></p>`, { status: 404 });
  } catch (e) {
    if (e instanceof SessionEnded) return signInPage("This agent's sign-in ended or was cancelled. Sign it in again.");
    return html("Atriveo unreachable", `<h1>Atriveo's server didn't answer</h1>${stopBox(undefined)}<p>Try again in a minute.</p>`, { status: 502 });
  }
};
