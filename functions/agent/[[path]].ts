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
const ICON = {
  download: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M5 20h14"/></svg>',
  search: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/></svg>',
  spark: '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2.5 13.9 9a1.6 1.6 0 0 0 1.1 1.1l6.5 1.9-6.5 1.9a1.6 1.6 0 0 0-1.1 1.1L12 21.5 10.1 15A1.6 1.6 0 0 0 9 13.9L2.5 12 9 10.1A1.6 1.6 0 0 0 10.1 9Z"/></svg>',
};
function topBar(agent?: string, app = false) {
  const who = agent ? `<div class="who"><span class="pill"><i></i>${esc(agent)}</span><form method="post" action="/agent/signout"><button type="submit" class="ghost sm">Sign this agent out</button></form></div>` : "";
  const name = app ? "<h1>Atriveo resumes</h1>" : "<b>Atriveo</b>";
  return `<header class="top"><a class="brand" href="/agent"><span class="mark">A</span>${name}<small>Agent desk</small></a>${who}</header>`;
}
function html(title: string, body: string, { status = 200, refresh, cookie, agent, app }: { status?: number; refresh?: number; cookie?: string; agent?: string; app?: boolean } = {}) {
  const headers = new Headers(HEADERS);
  if (cookie) headers.append("Set-Cookie", cookie);
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${refresh ? `<meta http-equiv="refresh" content="${refresh}">` : ""}<title>${esc(title)}</title>
<style>
:root{color-scheme:dark;--bg:#09090b;--panel:#111113;--raise:#18181b;--field:#0c0c0e;--line:#1f1f23;--line2:#2e2e33;--edge:rgb(255 255 255/.06);--fg:#fafafa;--fg2:#d4d4d8;--muted:#a1a1aa;--faint:#71717a;--blue:#5b9bff;--blue-bg:rgb(91 155 255/.1);--blue-line:rgb(91 155 255/.34);--ok:#4ade80;--ok-bg:rgb(74 222 128/.08);--ok-line:rgb(74 222 128/.3);--bad:#f87171;--bad-bg:rgb(248 113 113/.08);--bad-line:rgb(248 113 113/.34);--mono:"Geist Mono",ui-monospace,SFMono-Regular,Menlo,monospace}
*{box-sizing:border-box}
html,body{height:100%}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.5 Geist,"Inter",ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased;letter-spacing:-.003em}
a{color:var(--fg);text-underline-offset:3px;text-decoration-color:var(--line2)}
strong{font-weight:600}
svg{flex:none}
.shell{height:100dvh;display:flex;flex-direction:column;overflow:hidden}
.top{flex:none;display:flex;align-items:center;justify-content:space-between;gap:12px;height:56px;padding:0 20px;border-bottom:1px solid var(--line)}
.brand{display:flex;align-items:center;gap:10px;text-decoration:none}
.mark{display:inline-grid;place-items:center;width:26px;height:26px;border-radius:8px;background:var(--fg);color:var(--bg);font-weight:700;font-size:14px}
.brand h1,.brand b{margin:0;font-size:15px;font-weight:600;letter-spacing:-.01em}
.brand small{color:var(--faint);font-size:13px;padding-left:10px;border-left:1px solid var(--line2)}
.who{display:flex;align-items:center;gap:8px}
.pill{display:inline-flex;align-items:center;gap:8px;height:30px;padding:0 12px;border-radius:999px;background:var(--raise);box-shadow:inset 0 0 0 1px var(--edge);font:500 12px var(--mono);color:var(--fg2)}
.pill i{width:7px;height:7px;border-radius:50%;background:var(--ok);box-shadow:0 0 0 3px var(--ok-bg)}
.desk{flex:1;min-height:0;display:grid;grid-template-columns:minmax(250px,.85fr) 1fr 1.15fr 1.25fr;gap:12px;padding:12px}
.panel{min-height:0;display:flex;flex-direction:column;background:var(--panel);border-radius:14px;box-shadow:inset 0 0 0 1px var(--edge),0 1px 2px rgb(0 0 0/.4)}
.ph{flex:none;display:flex;align-items:flex-start;gap:12px;padding:16px 18px 14px;border-bottom:1px solid var(--line)}
.ph h2{margin:0;font-size:15px;font-weight:600;letter-spacing:-.01em}
.ph p{margin:2px 0 0;color:var(--muted);font-size:13px;line-height:1.4}
.num{display:inline-grid;place-items:center;flex:none;width:26px;height:26px;border-radius:8px;background:var(--raise);box-shadow:inset 0 0 0 1px var(--edge);color:var(--fg2);font:600 12px/1 var(--mono)}
.pb{flex:1;min-height:0;overflow:auto;padding:16px 18px 18px;scrollbar-width:thin;scrollbar-color:#3f3f46 transparent}
.pb.fill{display:flex;flex-direction:column}
.guide .pb{display:flex;flex-direction:column;gap:16px}
.rules{list-style:none;counter-reset:r;margin:0;padding:0;display:grid;gap:12px}
.rules li{counter-increment:r;position:relative;padding-left:32px;color:var(--fg2);font-size:13px;line-height:1.5}
.rules li::before{content:counter(r);position:absolute;left:0;top:0;width:22px;height:22px;border-radius:6px;display:grid;place-items:center;background:var(--raise);box-shadow:inset 0 0 0 1px var(--edge);font:600 11px/1 var(--mono);color:var(--muted)}
.rules strong,.rules em{color:var(--fg);font-style:normal}
.whoami{margin-top:auto;padding:12px;border-radius:10px;background:var(--raise);color:var(--muted);font-size:12px}
.whoami strong{color:var(--fg)}
label{display:block;font-size:12px;font-weight:500;color:var(--muted);margin:0 0 6px}
input[type=text],textarea{width:100%;background:var(--field);color:var(--fg);border:1px solid var(--line2);border-radius:9px;padding:8px 11px;font:inherit}
input[type=text]{height:36px}
input::placeholder,textarea::placeholder{color:var(--faint)}
input:focus,textarea:focus{outline:none;border-color:#52525b;box-shadow:0 0 0 3px var(--blue-bg)}
textarea{flex:1;min-height:140px;resize:none;line-height:1.5}
.field{margin-bottom:12px}
.fillfield{flex:1;min-height:160px;display:flex;flex-direction:column}
.bar{display:flex;gap:8px;align-items:flex-end}
.bar .field{flex:1;margin:0}
.two{display:grid;grid-template-columns:1fr 1fr;gap:8px;align-items:end}
.two .field{margin:0}
button,.button{display:inline-flex;align-items:center;justify-content:center;gap:7px;height:36px;padding:0 14px;border:0;border-radius:9px;background:var(--fg);color:var(--bg);font:inherit;font-size:13px;font-weight:500;text-decoration:none;cursor:pointer;white-space:nowrap;transition:background .15s,transform .05s}
button:hover,.button:hover{background:#e4e4e7}
button:active,.button:active{transform:translateY(1px)}
button:focus-visible,.button:focus-visible,a:focus-visible{outline:2px solid var(--blue);outline-offset:2px}
.ghost{background:transparent;color:var(--fg2);box-shadow:inset 0 0 0 1px var(--line2)}
.ghost:hover{background:var(--raise)}
.sm{height:30px;padding:0 11px;font-size:12px;border-radius:8px}
.wide{width:100%;margin-top:12px}
.list{list-style:none;margin:14px 0 0;padding:0;display:grid;gap:6px}
.list li{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 10px 10px 12px;border-radius:10px;background:var(--raise);box-shadow:inset 0 0 0 1px var(--edge)}
.list .meta{min-width:0;display:grid;gap:1px}
.list .meta span{color:var(--muted);font-size:12px}
.list li.pick{background:var(--blue-bg);box-shadow:inset 0 0 0 1px var(--blue-line)}
.list li>span:first-child:not(.meta){display:flex;flex-wrap:wrap;align-items:center;gap:4px 6px}.list .meta span span{white-space:nowrap}
.list li.pick strong{display:inline-block;white-space:nowrap;padding:0 8px;border-radius:999px;background:var(--blue-line);color:#dbe7ff;font-size:11px;font-weight:600;line-height:20px}
.ok,.stop,.pick{border-radius:10px;padding:11px 13px;font-size:13px}
.ok{background:var(--ok-bg);box-shadow:inset 0 0 0 1px var(--ok-line);color:#d9fbe5}
.stop{background:var(--bad-bg);box-shadow:inset 0 0 0 1px var(--bad-line);color:#fde2e2}
.stop strong{color:#fff}
p.pick{background:var(--blue-bg);box-shadow:inset 0 0 0 1px var(--blue-line);color:#dbe7ff;margin:14px 0 0}
li .stop{padding:4px 9px;font-size:12px}
.gap{margin-top:14px}
.empty{margin:14px 0 0;padding:22px 12px;border-radius:10px;border:1px dashed var(--line2);text-align:center;color:var(--muted);font-size:13px}
.muted{color:var(--muted);font-size:13px}
.tabs{display:none}
.solo{flex:1;min-height:0;overflow:auto;display:grid;place-items:center;padding:24px 16px}
.center{width:100%;max-width:420px}
.center h1{font-size:24px;letter-spacing:-.02em;font-weight:600;margin:0 0 6px}
.center .lead{color:var(--muted);margin:0 0 16px}
.card{background:var(--panel);border-radius:14px;box-shadow:inset 0 0 0 1px var(--edge),0 1px 2px rgb(0 0 0/.4);padding:20px;margin:0 0 14px}
.status{display:flex;align-items:center;gap:12px}
.spin{flex:none;width:20px;height:20px;border-radius:50%;border:2px solid var(--line2);border-top-color:var(--fg);animation:spin .9s linear infinite}
@keyframes spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.spin{animation:none;border-top-color:var(--line2)}button,.button{transition:none}}
.back{display:inline-block;font-size:13px;color:var(--muted)}
/* Narrow screens: one panel at a time, picked with the tabs (no script: the links target the panels). */
@media (max-width:1100px){
.desk{grid-template-columns:1fr;padding:10px 10px 0}
.desk>.panel{display:none}
.desk>.panel:target,.desk:not(:has(.panel:target))>#general{display:flex}
.tabs{flex:none;display:grid;grid-template-columns:repeat(4,1fr);gap:4px;padding:8px 10px calc(8px + env(safe-area-inset-bottom))}
.tabs a{display:grid;place-items:center;height:38px;border-radius:9px;color:var(--muted);text-decoration:none;font-size:13px;font-weight:500;background:var(--panel);box-shadow:inset 0 0 0 1px var(--edge)}
.brand small{display:none}
.tabs a:is([href="#general"]){color:var(--fg);box-shadow:inset 0 0 0 1px var(--line2);background:var(--raise)}
.shell:has(.panel:target) .tabs a[href="#general"]{color:var(--muted);background:var(--panel);box-shadow:inset 0 0 0 1px var(--edge)}
.shell:has(#guide:target) .tabs a[href="#guide"],.shell:has(#general:target) .tabs a[href="#general"],.shell:has(#custom:target) .tabs a[href="#custom"],.shell:has(#build:target) .tabs a[href="#build"]{color:var(--fg);background:var(--raise);box-shadow:inset 0 0 0 1px var(--line2)}
}
@media (max-width:520px){.top{padding:0 12px}.who .ghost{padding:0 9px}.two{grid-template-columns:1fr}}
</style>
<body><main class="shell">${topBar(agent, app)}${app ? body : `<div class="solo">${body}</div>`}</main></body></html>`, { status, headers });
}

const RULES = `<ol class="rules">
<li><strong>A recruiter asks for a resume and there is no job description:</strong> type the role in <em>Which general resume?</em>, press <em>Find</em>, and download the one marked <strong>Use this one</strong>. Attach it to the reply.</li>
<li><strong>They sent a job description:</strong> first look in <em>Resumes already built</em> for the same company and role. If none, paste the <strong>whole</strong> job description (never a summary) with the company and the exact role title under <em>Build a resume for a job description</em>, press <em>Build</em>, wait on the next page (it refreshes by itself, usually under a minute), then download it.</li>
<li><strong>If anything shows an error in red:</strong> do not send any resume, not even a general one. Tell the user what it said and stop.</li>
<li>Never invent a company or role title. Never change a resume's words.</li>
</ol>`;

function signInPage(note = "") {
  return html("Sign in an agent · Atriveo", `<div class="center"><h1>Sign in an agent</h1>
<p class="lead">This page gives an agent working in this browser (Dots, ChatGPT agent mode, Claude in Chrome) Atriveo's resumes, and nothing else in Atriveo.</p>
${note ? `<p class="stop">${esc(note)}</p>` : ""}
<div class="card"><form method="get" action="/agent/signin"><div class="field"><label for="agent">Which agent is this?</label>
<input type="text" id="agent" name="agent" value="dots" pattern="[a-z][a-z0-9-]{0,30}" required>
<p class="muted" style="margin:6px 0 0;font-size:12px">Lowercase letters, digits and dashes. It names the agent in the call log.</p></div>
<button type="submit" class="wide">Sign in with Google</button></form></div>
<p class="muted">The person who owns Atriveo signs in once with Google. The sign-in lasts ${SESSION_DAYS} days and only opens this page.</p></div>`, { status: note ? 401 : 200, cookie: note ? clearCookie : undefined });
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
  const dl = (href: string) => `<a class="button sm" href="${href}">${ICON.download}Download PDF</a>`;
  const generalRows = (g?.resumes || []).map((r) => `<li${r.track === suggested ? ' class="pick"' : ""}><span>${esc(r.title)}${r.track === suggested ? " <strong>← Use this one</strong>" : ""}</span>
${r.available ? dl(`/agent/pdf?track=${esc(r.track)}`) : '<span class="stop">Missing: do not send a resume, tell the user</span>'}</li>`).join("");
  const customRows = (c?.resumes || []).map((r) => `<li><span class="meta"><strong>${esc(r.company)}</strong>${esc(r.title)}<span>${[r.location, r.createdAt.slice(0, 10)].filter(Boolean).map((v) => `<span>${esc(v)}</span>`).join(" · ")}</span></span>
${r.available ? dl(`/agent/pdf?custom=${esc(r.custom_id)}`) : '<span class="muted">file missing</span>'}</li>`).join("");
  const token = await formToken(env, s);
  return html("Atriveo resumes for agents", `<div class="desk">
<aside class="panel guide" id="guide"><div class="ph"><div><h2>How to use this page</h2><p>Read this first, every time.</p></div></div>
<div class="pb">${RULES}<p class="whoami">Signed in as agent <strong>${esc(s.agent)}</strong>. Everything you do here is logged under that name.</p></div></aside>

<section class="panel" id="general"><div class="ph"><span class="num">1</span><div><h2>Which general resume?</h2><p>A recruiter asked for a resume, no job description.</p></div></div>
<div class="pb"><form method="get" action="/agent#general" class="bar"><div class="field"><label for="role">The role the conversation is about</label>
<input type="text" id="role" name="role" value="${esc(role)}" placeholder="e.g. Backend Engineer, Payments"></div><button type="submit">${ICON.search}Find</button></form>
${g?.suggested ? `<p class="pick" id="suggested">Use <strong>${esc(g.suggested.title)}</strong>. ${esc(g.suggested.why)}</p>` : ""}
${general.body.result?.isError ? `<div class="gap">${stopBox(general.body.result.structuredContent)}</div>` : `<ul class="list">${generalRows}</ul>`}</div></section>

<section class="panel" id="custom"><div class="ph"><span class="num">2</span><div><h2>Resumes already built</h2><p>There is a job description: look here first.</p></div></div>
<div class="pb"><form method="get" action="/agent#custom"><div class="two"><div class="field"><label for="company">Company</label><input type="text" id="company" name="company" value="${esc(company)}"></div>
<div class="field"><label for="title">Role title</label><input type="text" id="title" name="title" value="${esc(title)}"></div></div><button type="submit" class="ghost wide">${ICON.search}Search</button></form>
${custom.body.result?.isError ? `<div class="gap">${stopBox(custom.body.result.structuredContent)}</div>` : customRows ? `<ul class="list">${customRows}</ul>` : '<p class="empty" id="none">None found.</p>'}</div></section>

<section class="panel" id="build"><div class="ph"><span class="num">3</span><div><h2>Build a resume for a job description</h2><p>Only when step 2 found nothing.</p></div></div>
<form method="post" action="/agent/build" class="pb fill"><input type="hidden" name="token" value="${esc(token)}">
<div class="field fillfield"><label for="jd">The whole job description (never a summary)</label><textarea id="jd" name="jd" required minlength="300" maxlength="30000"></textarea></div>
<div class="two"><div class="field"><label for="b-company">Company</label><input type="text" id="b-company" name="company" required maxlength="60"></div>
<div class="field"><label for="b-location">Location (if the posting says)</label><input type="text" id="b-location" name="location" maxlength="60"></div></div>
<div class="field" style="margin:8px 0 0"><label for="b-title">Role title, exactly as the posting says</label><input type="text" id="b-title" name="title" required maxlength="90"></div>
<button type="submit" class="wide">${ICON.spark}Build</button></form></section>
</div>
<nav class="tabs" aria-label="Sections"><a href="#guide">Guide</a><a href="#general">1 General</a><a href="#custom">2 Built</a><a href="#build">3 New</a></nav>`, { agent: s.agent, app: true });
}

function jobPage(job: string, status: { status?: string; result?: Record<string, unknown>; message?: string; next?: string; error?: string }, agent: string) {
  if (status.status === "running") {
    return html("Building… · Atriveo", `<div class="center"><div class="card"><div class="status"><span class="spin"></span><h1 style="margin:0;font-size:20px">Building the resume…</h1></div>
<p id="building" style="margin:14px 0 0">This usually takes under a minute. This page checks again every 5 seconds by itself; wait here.</p></div><p class="muted">Build ${esc(job)}</p></div>`, { refresh: 5, agent });
  }
  if (status.status === "done" && status.result) {
    const r = status.result;
    return html("Resume ready · Atriveo", `<div class="center"><h1>Resume ready</h1><div class="card"><div class="ok" id="ready">${esc(r.company)}, ${esc(r.title)}${r.reused ? " (already built before, reused)" : ""}</div>
<a class="button wide" id="download" href="/agent/pdf?custom=${esc(r.custom_id)}">${ICON.download}Download PDF</a></div><a class="back" href="/agent">← Back to Atriveo resumes</a></div>`, { agent });
  }
  return html("Couldn't build it · Atriveo", `<div class="center"><h1>Couldn't build the resume</h1>${stopBox(status as Record<string, unknown>)}<a class="back" href="/agent">← Back to Atriveo resumes</a></div>`, { status: 200, agent });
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
      return jobPage(jobMatch[1], await res.json(), s.agent);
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
