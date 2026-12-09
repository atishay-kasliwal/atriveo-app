// Sign-in for agents that can't send a key (ChatGPT, claude.ai): OAuth 2.1 with PKCE, on the dashboard server, in front
// of the agents' door (scripts/agent-mcp.mjs). docs/agent-access.md#sign-in-chatgpt.
//
//   ChatGPT → GET /oauth/authorize → (you) apply.atriveo.com/api/auth/agent: signed in with Google, Allow / Deny
//   → that page tells this server (POST /integrations/agent/oauth/decide, with the website's X-Tailor-Token)
//   → ChatGPT gets a one-time code at its redirect URI → POST /oauth/token → a 1-hour access token + a 30-day refresh token.
//
// Clients: ChatGPT's own client document (CIMD: client_id is an https URL on an allowed host) or Dynamic Client
// Registration. Either way only allowed redirect URIs (ChatGPT's and Claude's) ever get a code. Tokens are random
// strings; only their SHA-256 is stored (Mongo agent_oauth_tokens). Off unless AGENT_OAUTH=on.
import crypto from "node:crypto";

export const SCOPE = "resumes";
export const MCP_PATH = "/integrations/agent/mcp";
const REQUEST_TTL_MS = 10 * 60 * 1000;
const CODE_TTL_MS = 5 * 60 * 1000;
const ACCESS_TTL_S = 60 * 60;
const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const UNUSED_CLIENT_TTL_MS = 24 * 60 * 60 * 1000;
const USED_CLIENT_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const MAX_BODY = 20_000;

/** Redirect URIs a code may go to. An entry ending in "/" is a prefix (ChatGPT's per-connector callback). */
export const DEFAULT_REDIRECTS = [
  "https://chatgpt.com/connector_platform_oauth_redirect",
  "https://chatgpt.com/connector/oauth/",
  "https://claude.ai/api/mcp/auth_callback",
  "https://claude.com/api/mcp/auth_callback",
];
/** Hosts whose client documents (CIMD) are trusted, and the agent name each one gets in the call log. */
export const DEFAULT_CLIENT_HOSTS = { "chatgpt.com": "chatgpt", "claude.ai": "claude", "claude.com": "claude" };

const rand = (bytes = 32) => crypto.randomBytes(bytes).toString("base64url");
const sha = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
const s256 = (verifier) => crypto.createHash("sha256").update(verifier).digest("base64url");

/** The settings from the environment, or null when sign-in is off. */
export function oauthConfigFromEnv(env = process.env) {
  if (String(env.AGENT_OAUTH || "").toLowerCase() !== "on") return null;
  const issuer = String(env.AGENT_PUBLIC_URL || "").trim().replace(/\/$/, "");
  const tailorToken = String(env.TAILOR_TOKEN || "").trim();
  if (!/^https:\/\/[^/]+$/.test(issuer) || !tailorToken) return null;
  const list = (v) => String(v || "").split(",").map((s) => s.trim()).filter(Boolean);
  return makeConfig({
    issuer,
    approveUrl: String(env.AGENT_OAUTH_APPROVE_URL || "https://apply.atriveo.com/api/auth/agent").trim(),
    redirects: list(env.AGENT_OAUTH_REDIRECTS).length ? list(env.AGENT_OAUTH_REDIRECTS) : DEFAULT_REDIRECTS,
    tailorToken,
  });
}

export function makeConfig({ issuer, approveUrl, redirects = DEFAULT_REDIRECTS, clientHosts = DEFAULT_CLIENT_HOSTS, tailorToken }) {
  const resource = `${issuer}${MCP_PATH}`;
  return {
    issuer, approveUrl, redirects, clientHosts, tailorToken, resource,
    acceptedResources: [resource, issuer, `${issuer}/`],
    resourceMetadataUrl: `${issuer}/.well-known/oauth-protected-resource`,
  };
}

export const redirectAllowed = (cfg, uri) => typeof uri === "string" && uri.length <= 300 && /^https:\/\//.test(uri) &&
  cfg.redirects.some((r) => (r.endsWith("/") ? uri.startsWith(r) && /^[A-Za-z0-9_-]+$/.test(uri.slice(r.length)) : uri === r));

const agentForRedirect = (cfg, uri) => { try { return cfg.clientHosts[new URL(uri).host] || "oauth"; } catch { return "oauth"; } };

export function protectedResourceMetadata(cfg) {
  return { resource: cfg.resource, authorization_servers: [cfg.issuer], scopes_supported: [SCOPE], bearer_methods_supported: ["header"], resource_name: "Atriveo" };
}

export function authorizationServerMetadata(cfg) {
  return {
    issuer: cfg.issuer,
    authorization_endpoint: `${cfg.issuer}/oauth/authorize`,
    token_endpoint: `${cfg.issuer}/oauth/token`,
    registration_endpoint: `${cfg.issuer}/oauth/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    scopes_supported: [SCOPE],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  };
}

// ─── Clients ────────────────────────────────────────────────────────────────

class OAuthError extends Error {
  constructor(error, description, status = 400) { super(description); this.error = error; this.status = status; }
}

const docCache = new Map();
/** Forget cached client documents (tests). */
export const clearClientDocumentCache = () => docCache.clear();
/** A client document (CIMD) from an allowed host: https, no port, no redirects, small, and naming itself. */
async function fetchClientDocument(cfg, clientId, fetchImpl, now) {
  let url;
  try { url = new URL(clientId); } catch { throw new OAuthError("invalid_client", "client_id isn't a valid URL"); }
  if (url.protocol !== "https:" || url.port || url.username || url.password || url.hash || !cfg.clientHosts[url.hostname]) {
    throw new OAuthError("invalid_client", "That client isn't allowed to connect to Atriveo");
  }
  const hit = docCache.get(clientId);
  if (hit && hit.until > now) return hit.doc;
  let doc;
  try {
    const res = await fetchImpl(clientId, { redirect: "error", headers: { Accept: "application/json" }, signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(String(res.status));
    const text = await res.text();
    if (text.length > 32_000) throw new Error("too large");
    doc = JSON.parse(text);
  } catch {
    throw new OAuthError("invalid_client", "Couldn't read the client's metadata document");
  }
  if (!doc || doc.client_id !== clientId || !Array.isArray(doc.redirect_uris)) throw new OAuthError("invalid_client", "The client's metadata document doesn't match");
  docCache.set(clientId, { doc, until: now + 10 * 60 * 1000 });
  return doc;
}

async function resolveClient(cfg, db, clientId, deps) {
  if (typeof clientId !== "string" || !clientId || clientId.length > 300) throw new OAuthError("invalid_client", "client_id is required");
  if (clientId.startsWith("https://")) {
    const doc = await fetchClientDocument(cfg, clientId, deps.fetch || fetch, deps.now());
    return { id: clientId, kind: "document", name: String(doc.client_name || new URL(clientId).hostname).slice(0, 100), redirectUris: doc.redirect_uris.filter((u) => typeof u === "string"), agent: cfg.clientHosts[new URL(clientId).hostname], secretHash: null };
  }
  const c = await db.collection("agent_oauth_clients").findOne({ _id: clientId });
  if (!c) throw new OAuthError("invalid_client", "Unknown client");
  return { id: c._id, kind: "registered", name: c.client_name, redirectUris: c.redirect_uris, agent: c.agent, secretHash: c.secretHash || null };
}

async function register(cfg, db, body, deps) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new OAuthError("invalid_client_metadata", "Send the client metadata as JSON");
  const uris = body.redirect_uris;
  if (!Array.isArray(uris) || !uris.length || uris.length > 5) throw new OAuthError("invalid_redirect_uri", "redirect_uris must list 1 to 5 URIs");
  for (const u of uris) if (!redirectAllowed(cfg, u)) throw new OAuthError("invalid_redirect_uri", `Atriveo doesn't send sign-ins to ${String(u).slice(0, 120)}`);
  const method = body.token_endpoint_auth_method || "none";
  if (!["none", "client_secret_post", "client_secret_basic"].includes(method)) throw new OAuthError("invalid_client_metadata", `token_endpoint_auth_method ${method} isn't supported`);
  for (const g of body.grant_types || []) if (!["authorization_code", "refresh_token"].includes(g)) throw new OAuthError("invalid_client_metadata", `grant type ${g} isn't supported`);
  const now = deps.now();
  const clientId = `atr_${rand(16)}`;
  const secret = method === "none" ? null : rand(32);
  const doc = {
    _id: clientId, client_name: String(body.client_name || "Agent").slice(0, 100), redirect_uris: uris, auth_method: method,
    agent: agentForRedirect(cfg, uris[0]), ...(secret ? { secretHash: sha(secret) } : {}),
    createdAt: new Date(now), expireAt: new Date(now + UNUSED_CLIENT_TTL_MS),
  };
  await db.collection("agent_oauth_clients").insertOne(doc);
  return {
    client_id: clientId, client_id_issued_at: Math.floor(now / 1000), client_name: doc.client_name, redirect_uris: uris,
    token_endpoint_auth_method: method, grant_types: ["authorization_code", "refresh_token"], response_types: ["code"],
    ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
  };
}

// ─── Authorize → approve → code ─────────────────────────────────────────────

/** Where to send the browser for GET /oauth/authorize: the approval page, or back to the client with an error. */
async function authorize(cfg, db, q, deps) {
  const client = await resolveClient(cfg, db, q.get("client_id"), deps); // errors here are shown, never redirected
  const redirectUri = q.get("redirect_uri") || (client.redirectUris.length === 1 ? client.redirectUris[0] : "");
  if (!client.redirectUris.includes(redirectUri) || !redirectAllowed(cfg, redirectUri)) throw new OAuthError("invalid_request", "That redirect URI isn't registered for this client");
  const state = q.get("state");
  const back = (error, description) => ({ redirect: withParams(redirectUri, { error, error_description: description, state, iss: cfg.issuer }) });
  if (q.get("response_type") !== "code") return back("unsupported_response_type", "Only response_type=code");
  const challenge = q.get("code_challenge") || "";
  if (q.get("code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43,128}$/.test(challenge)) return back("invalid_request", "PKCE with S256 is required");
  const resource = q.get("resource");
  if (resource && !cfg.acceptedResources.includes(resource)) return back("invalid_target", "Unknown resource");
  if (state && state.length > 500) return back("invalid_request", "state is too long");
  const now = deps.now();
  const id = rand(24);
  await db.collection("agent_oauth_requests").insertOne({
    _id: id, status: "pending", clientId: client.id, clientName: client.name, agent: client.agent, redirectUri, state: state ?? null,
    challenge, resource: cfg.resource, scope: SCOPE, createdAt: new Date(now), expiresAt: new Date(now + REQUEST_TTL_MS),
  });
  return { redirect: withParams(cfg.approveUrl, { request: id }) };
}

function withParams(base, params) {
  const u = new URL(base);
  for (const [k, v] of Object.entries(params)) if (v != null && v !== "") u.searchParams.set(k, v);
  return u.toString();
}

/** What the approval page shows. */
async function pending(db, id, now) {
  const r = typeof id === "string" ? await db.collection("agent_oauth_requests").findOne({ _id: id, status: "pending", expiresAt: { $gt: new Date(now) } }) : null;
  if (!r) return null;
  return { clientName: r.clientName, agent: r.agent, redirectHost: new URL(r.redirectUri).host, scope: r.scope, expiresAt: r.expiresAt.toISOString() };
}

/** You chose Allow or Deny on the approval page: where the browser goes next. */
async function decide(cfg, db, body, now) {
  const { request, approve, email } = body || {};
  if (typeof request !== "string" || typeof approve !== "boolean" || typeof email !== "string" || !email.includes("@")) throw new OAuthError("invalid_request", "request, approve and email are required");
  const code = approve ? rand(32) : null;
  const r = await db.collection("agent_oauth_requests").findOneAndUpdate(
    { _id: request, status: "pending", expiresAt: { $gt: new Date(now) } },
    { $set: { status: approve ? "approved" : "denied", decidedAt: new Date(now), email: email.toLowerCase(), ...(code ? { codeHash: sha(code), codeExpiresAt: new Date(now + CODE_TTL_MS) } : {}) } },
    { returnDocument: "after" },
  );
  if (!r) throw new OAuthError("invalid_request", "This sign-in request expired or was already answered. Start again from the agent.", 404);
  return {
    redirect: approve
      ? withParams(r.redirectUri, { code, state: r.state, iss: cfg.issuer })
      : withParams(r.redirectUri, { error: "access_denied", error_description: "You chose Deny", state: r.state, iss: cfg.issuer }),
  };
}

// ─── Tokens ─────────────────────────────────────────────────────────────────

function clientCredentials(req, form) {
  const basic = /^Basic\s+(.+)$/i.exec(req.headers.authorization || "")?.[1];
  if (basic) {
    const [id, secret] = Buffer.from(basic, "base64").toString("utf8").split(":").map((s) => decodeURIComponent(s || ""));
    return { clientId: id, secret };
  }
  return { clientId: form.get("client_id"), secret: form.get("client_secret") };
}

async function issueTokens(db, grant, now) {
  const access = `atr_at_${rand(32)}`, refresh = `atr_rt_${rand(32)}`;
  const set = {
    accessHash: sha(access), accessExpiresAt: new Date(now + ACCESS_TTL_S * 1000),
    refreshHash: sha(refresh), refreshExpiresAt: new Date(now + REFRESH_TTL_MS), updatedAt: new Date(now),
  };
  return { set, body: { access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL_S, refresh_token: refresh, scope: grant.scope } };
}

async function token(cfg, db, req, form, deps) {
  const now = deps.now();
  const { clientId, secret } = clientCredentials(req, form);
  const client = await resolveClient(cfg, db, clientId, deps).catch(() => { throw new OAuthError("invalid_client", "Unknown client", 401); });
  if (client.secretHash && (typeof secret !== "string" || sha(secret) !== client.secretHash)) throw new OAuthError("invalid_client", "Wrong client secret", 401);
  const resource = form.get("resource");
  if (resource && !cfg.acceptedResources.includes(resource)) throw new OAuthError("invalid_target", "Unknown resource");
  const grants = db.collection("agent_oauth_tokens");
  const grantType = form.get("grant_type");

  if (grantType === "authorization_code") {
    const code = form.get("code") || "";
    const verifier = form.get("code_verifier") || "";
    const r = await db.collection("agent_oauth_requests").findOneAndUpdate({ codeHash: sha(code), status: "approved" }, { $set: { status: "used", usedAt: new Date(now) } }, { returnDocument: "before" });
    if (!r) {
      // A code used twice: whatever it got is cancelled (someone may have copied it).
      const used = code ? await db.collection("agent_oauth_requests").findOne({ codeHash: sha(code), status: "used" }) : null;
      if (used) await grants.updateMany({ grantId: used._id }, { $set: { revoked: true, revokedAt: new Date(now), revokedWhy: "code reused" } });
      throw new OAuthError("invalid_grant", "This code isn't valid (used, expired or unknown)");
    }
    if (r.clientId !== client.id) throw new OAuthError("invalid_grant", "This code belongs to another client");
    if (r.codeExpiresAt <= new Date(now)) throw new OAuthError("invalid_grant", "This code expired");
    if (form.get("redirect_uri") !== r.redirectUri) throw new OAuthError("invalid_grant", "redirect_uri doesn't match");
    if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) || s256(verifier) !== r.challenge) throw new OAuthError("invalid_grant", "PKCE check failed");
    const grant = { grantId: r._id, clientId: client.id, agent: r.agent || client.agent, email: r.email, scope: r.scope, resource: r.resource };
    const { set, body } = await issueTokens(db, grant, now);
    await grants.insertOne({ _id: r._id, ...grant, ...set, revoked: false, createdAt: new Date(now) });
    await touchClient(db, client, now);
    return body;
  }

  if (grantType === "refresh_token") {
    const refresh = form.get("refresh_token") || "";
    const g = await grants.findOne({ refreshHash: sha(refresh) });
    if (!g) {
      // An old refresh token used again after it was rotated: cancel that sign-in.
      const stale = refresh ? await grants.findOne({ prevRefreshHashes: sha(refresh) }) : null;
      if (stale) await grants.updateOne({ _id: stale._id }, { $set: { revoked: true, revokedAt: new Date(now), revokedWhy: "refresh token reused" } });
      throw new OAuthError("invalid_grant", "This refresh token isn't valid");
    }
    if (g.revoked || g.refreshExpiresAt <= new Date(now) || g.clientId !== client.id) throw new OAuthError("invalid_grant", "This refresh token isn't valid");
    const { set, body } = await issueTokens(db, g, now);
    const done = await grants.updateOne({ _id: g._id, refreshHash: g.refreshHash, revoked: false }, { $set: set, $push: { prevRefreshHashes: { $each: [g.refreshHash], $slice: -20 } } });
    if (!done.modifiedCount) throw new OAuthError("invalid_grant", "This refresh token isn't valid");
    await touchClient(db, client, now);
    return body;
  }
  throw new OAuthError("unsupported_grant_type", "Use authorization_code or refresh_token");
}

async function touchClient(db, client, now) {
  if (client.kind === "registered") await db.collection("agent_oauth_clients").updateOne({ _id: client.id }, { $set: { lastUsedAt: new Date(now), expireAt: new Date(now + USED_CLIENT_TTL_MS) } });
}

/** The agent an OAuth access token belongs to ({ agent, grantId }), or null. */
export async function agentForAccessToken(db, header, now = Date.now()) {
  const tok = /^Bearer\s+(atr_at_[A-Za-z0-9_-]{20,100})$/.exec(String(header || ""))?.[1];
  if (!tok) return null;
  const g = await db.collection("agent_oauth_tokens").findOne({ accessHash: sha(tok), revoked: false, accessExpiresAt: { $gt: new Date(now) } }, { projection: { agent: 1 } });
  if (!g) return null;
  db.collection("agent_oauth_tokens").updateOne({ _id: g._id }, { $set: { lastUsedAt: new Date(now) } }).catch(() => {});
  return { agent: g.agent, grantId: g._id };
}

/** Cancel sign-ins: one (its id), every one of an agent ("chatgpt"), or "all". */
export async function revokeGrants(db, which, now = Date.now()) {
  const filter = which === "all" ? {} : { $or: [{ _id: which }, { agent: which }] };
  const r = await db.collection("agent_oauth_tokens").updateMany({ ...filter, revoked: false }, { $set: { revoked: true, revokedAt: new Date(now), revokedWhy: "revoked by you" } });
  return r.modifiedCount;
}

let indexed = false;
async function ensureIndexes(db) {
  if (indexed) return;
  indexed = true;
  try {
    await db.collection("agent_oauth_requests").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 24 * 60 * 60 });
    await db.collection("agent_oauth_requests").createIndex({ codeHash: 1 }, { sparse: true });
    await db.collection("agent_oauth_clients").createIndex({ expireAt: 1 }, { expireAfterSeconds: 0 });
    await db.collection("agent_oauth_tokens").createIndex({ accessHash: 1 });
    await db.collection("agent_oauth_tokens").createIndex({ refreshHash: 1 });
    await db.collection("agent_oauth_tokens").createIndex({ refreshExpiresAt: 1 }, { expireAfterSeconds: 7 * 24 * 60 * 60 });
  } catch { indexed = false; }
}

// ─── HTTP ───────────────────────────────────────────────────────────────────

const json = (res, status, body, headers = {}) => { res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", Pragma: "no-cache", ...headers }); res.end(JSON.stringify(body)); };
const page = (res, status, text) => { res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }); res.end(text); };

async function readBody(req) {
  let raw = "";
  for await (const c of req) { raw += c; if (raw.length > MAX_BODY) throw new OAuthError("invalid_request", "Request too large", 413); }
  return raw;
}

const tokenEqual = (a, b) => typeof a === "string" && typeof b === "string" && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * The sign-in routes. Returns false for any other path (and for all of them when sign-in is off: cfg null).
 * deps: { cfg, withDb, now?, fetch? }.
 */
export async function handleAgentOAuth(req, res, url, deps) {
  const { cfg } = deps;
  const p = url.pathname;
  const ours = p.startsWith("/.well-known/oauth-") || p.startsWith("/oauth/") || p.startsWith("/integrations/agent/oauth/");
  if (!ours || !cfg || !deps.withDb) return false;
  const d = { now: Date.now, ...deps };
  try {
    if (req.method === "GET" && (p === "/.well-known/oauth-protected-resource" || p === `/.well-known/oauth-protected-resource${MCP_PATH}`)) {
      json(res, 200, protectedResourceMetadata(cfg), { "Access-Control-Allow-Origin": "*" }); return true;
    }
    if (req.method === "GET" && p === "/.well-known/oauth-authorization-server") {
      json(res, 200, authorizationServerMetadata(cfg), { "Access-Control-Allow-Origin": "*" }); return true;
    }
    if (p === "/oauth/register" && req.method === "POST") {
      let body; try { body = JSON.parse(await readBody(req)); } catch (e) { if (e instanceof OAuthError) throw e; throw new OAuthError("invalid_client_metadata", "Send JSON"); }
      const out = await d.withDb(async (db) => { await ensureIndexes(db); return register(cfg, db, body, d); });
      json(res, 201, out); return true;
    }
    if (p === "/oauth/authorize" && req.method === "GET") {
      try {
        const { redirect } = await d.withDb(async (db) => { await ensureIndexes(db); return authorize(cfg, db, url.searchParams, d); });
        res.writeHead(302, { Location: redirect, "Cache-Control": "no-store" }); res.end();
      } catch (e) {
        if (!(e instanceof OAuthError)) throw e;
        page(res, 400, `Atriveo couldn't start this sign-in: ${e.message}.`);
      }
      return true;
    }
    if (p === "/oauth/token" && req.method === "POST") {
      const raw = await readBody(req);
      const type = req.headers["content-type"] || "";
      let form;
      if (type.startsWith("application/json")) { try { form = new URLSearchParams(Object.entries(JSON.parse(raw)).map(([k, v]) => [k, String(v)])); } catch { throw new OAuthError("invalid_request", "Bad JSON"); } }
      else form = new URLSearchParams(raw);
      json(res, 200, await d.withDb((db) => token(cfg, db, req, form, d))); return true;
    }
    // The approval page on apply.atriveo.com calls these two with the website's server token; nothing else can.
    if (p === "/integrations/agent/oauth/pending" || p === "/integrations/agent/oauth/decide") {
      if (!tokenEqual(req.headers["x-tailor-token"], cfg.tailorToken)) { json(res, 401, { ok: false, error: "Unauthorized" }); return true; }
      if (p.endsWith("/pending") && req.method === "GET") {
        const r = await d.withDb((db) => pending(db, url.searchParams.get("request"), d.now()));
        json(res, r ? 200 : 404, r ? { ok: true, ...r } : { ok: false, error: "This sign-in request expired or was already answered." }); return true;
      }
      if (p.endsWith("/decide") && req.method === "POST") {
        let body; try { body = JSON.parse(await readBody(req)); } catch { throw new OAuthError("invalid_request", "Send JSON"); }
        json(res, 200, { ok: true, ...(await d.withDb((db) => decide(cfg, db, body, d.now()))) }); return true;
      }
    }
    json(res, 404, { error: "not_found" }); return true;
  } catch (e) {
    if (e instanceof OAuthError) {
      json(res, e.status, { error: e.error, error_description: e.message }, e.status === 401 ? { "WWW-Authenticate": 'Basic realm="atriveo"' } : {});
    } else {
      json(res, 500, { error: "server_error", error_description: "Atriveo had an error" });
    }
    return true;
  }
}
