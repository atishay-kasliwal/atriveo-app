// "Allow ChatGPT to use Atriveo?" The page an agent's sign-in (scripts/agent-oauth.mjs on the dashboard server) sends you to.
// Not signed in: the usual Google sign-in first, coming back here (the request id rides in a short-lived cookie, like the
// Mac app's challenge). Signed in: the request's details from the dashboard server, and Allow / Deny. Your answer goes to
// the dashboard server with the website's server token; it answers with where your browser goes next (back to the agent).
// docs/agent-access.md#sign-in-chatgpt
import { jwtVerify } from "jose";
import { emailAllowed, type AdminEnv } from "../../_lib/admin";

interface Env extends AdminEnv { JWT_SECRET: string; TAILOR_ORIGIN: string; TAILOR_TOKEN: string }
export const REQUEST_ID = /^[A-Za-z0-9_-]{32}$/;

interface Pending { clientName: string; agent: string; redirectHost: string; scope: string; expiresAt: string }

const SECURITY_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https:; frame-ancestors 'none'; base-uri 'none'",
};
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const shell = (title: string, body: string, status = 200) => new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0f1013;color:#eceef2;font:16px/1.5 system-ui,sans-serif}main{max-width:420px;padding:32px}h1{font-size:22px;margin:0 0 12px}p,li{color:#b4bac5}ul{padding-left:20px;margin:0 0 18px}.who{font-size:14px;color:#8a919d;margin:18px 0}form{display:flex;gap:12px}button{flex:1;font:inherit;font-weight:600;padding:12px;border-radius:10px;border:1px solid #3a3f48;cursor:pointer}.allow{background:#2455e8;border-color:#2455e8;color:#fff}.deny{background:transparent;color:#eceef2}</style>
<main>${body}</main>`, { status, headers: SECURITY_HEADERS });

async function signedInEmail(request: Request, env: Env): Promise<string | null> {
  const session = (request.headers.get("cookie") || "").match(/(?:^|;\s*)atriveo_token=([^;]+)/)?.[1];
  if (!session) return null;
  try {
    const { payload } = await jwtVerify(session, new TextEncoder().encode(env.JWT_SECRET));
    return typeof payload.email === "string" && emailAllowed(env, payload.email) ? payload.email.toLowerCase() : null;
  } catch { return null; }
}

/** Ties the Allow / Deny form to this request and this signed-in person. */
export async function consentToken(secret: string, request: string, email: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`agent-consent:${request}:${email}`));
  return btoa(String.fromCharCode(...new Uint8Array(mac))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const server = (env: Env, path: string, init: RequestInit = {}) =>
  fetch(new URL(path, env.TAILOR_ORIGIN.trim()), { ...init, headers: { ...(init.headers || {}), "X-Tailor-Token": env.TAILOR_TOKEN }, redirect: "manual", signal: AbortSignal.timeout(15000) });

const clearCookie = "agent_request=; HttpOnly; Secure; SameSite=Lax; Path=/api/auth; Max-Age=0";
const expired = () => shell("Sign-in expired", `<h1>This sign-in expired</h1><p>It was already answered, or more than 10 minutes passed. Start connecting again from the agent.</p>`, 410);

export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const id = new URL(request.url).searchParams.get("request") || "";
  if (!REQUEST_ID.test(id)) return shell("Bad request", "<h1>Something's wrong with this link</h1><p>Start connecting again from the agent.</p>", 400);
  const email = await signedInEmail(request, env);
  if (!email) {
    return new Response(null, { status: 302, headers: { Location: "/api/auth/google", "Set-Cookie": `agent_request=${id}; HttpOnly; Secure; SameSite=Lax; Path=/api/auth; Max-Age=600` } });
  }
  let res: Response;
  try { res = await server(env, `/integrations/agent/oauth/pending?request=${encodeURIComponent(id)}`); } catch { return shell("Atriveo unreachable", "<h1>Atriveo's server didn't answer</h1><p>Try again in a minute.</p>", 502); }
  if (res.status === 404) return expired();
  if (!res.ok) return shell("Atriveo error", "<h1>Atriveo's server had an error</h1><p>Try again in a minute.</p>", 502);
  const p = (await res.json()) as Pending;
  const name = p.agent === "chatgpt" ? "ChatGPT" : p.agent === "claude" ? "Claude" : p.clientName;
  const csrf = await consentToken(env.JWT_SECRET, id, email);
  const html = shell(`Connect ${name} to Atriveo`, `<h1>Connect ${esc(name)} to Atriveo?</h1>
<p>${esc(name)} will be able to:</p>
<ul><li>see your general and custom resumes</li><li>build a resume from a job description</li><li>get resume PDFs to attach to replies</li></ul>
<p>It can't change or delete resumes, or see anything else in Atriveo. You can disconnect it any time.</p>
<p class="who">Signed in as ${esc(email)} · sends you back to ${esc(p.redirectHost)}</p>
<form method="post" action="/api/auth/agent"><input type="hidden" name="request" value="${esc(id)}"><input type="hidden" name="csrf" value="${esc(csrf)}">
<button class="deny" name="decision" value="deny">Deny</button><button class="allow" name="decision" value="allow">Allow</button></form>`);
  html.headers.append("Set-Cookie", clearCookie);
  return html;
};

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const email = await signedInEmail(request, env);
  if (!email) return shell("Not signed in", "<h1>You're not signed in</h1><p>Start connecting again from the agent.</p>", 401);
  let form: FormData;
  try { form = await request.formData(); } catch { return shell("Bad request", "<h1>Bad request</h1>", 400); }
  const id = String(form.get("request") || ""), csrf = String(form.get("csrf") || ""), decision = String(form.get("decision") || "");
  if (!REQUEST_ID.test(id) || !["allow", "deny"].includes(decision)) return shell("Bad request", "<h1>Bad request</h1>", 400);
  const want = await consentToken(env.JWT_SECRET, id, email);
  if (csrf.length !== want.length || csrf !== want) return shell("Bad request", "<h1>This form isn't valid</h1><p>Start connecting again from the agent.</p>", 403);
  let res: Response;
  try {
    res = await server(env, "/integrations/agent/oauth/decide", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ request: id, approve: decision === "allow", email }) });
  } catch { return shell("Atriveo unreachable", "<h1>Atriveo's server didn't answer</h1><p>Try again in a minute.</p>", 502); }
  if (res.status === 404) return expired();
  const body = (await res.json().catch(() => null)) as { redirect?: string } | null;
  if (!res.ok || !body?.redirect || !/^https:\/\//.test(body.redirect)) return shell("Atriveo error", "<h1>Atriveo's server had an error</h1><p>Try again in a minute.</p>", 502);
  return new Response(null, { status: 303, headers: { Location: body.redirect, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
};
