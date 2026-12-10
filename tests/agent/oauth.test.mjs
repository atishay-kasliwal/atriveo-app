import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { SignJWT } from 'jose';
import { MongoClient } from 'mongodb';
import { TOOLS, handleAgentMcp, parseAgentKeys } from '../../scripts/agent-mcp.mjs';
import { agentForAccessToken, clearClientDocumentCache, handleAgentOAuth, makeConfig, oauthConfigFromEnv, redirectAllowed, revokeGrants } from '../../scripts/agent-oauth.mjs';

// ChatGPT's sign-in, end to end: the dashboard server's OAuth routes and the agents' door on one test server, and the
// real Allow / Deny page (functions/api/auth/agent.ts, bundled) calling that server the way the website does.
const requireEngine = createRequire(path.join(process.env.PLAYATRIVEO_DIR || path.join(os.homedir(), 'playatriveo'), 'package.json'));
const { MongoMemoryServer } = requireEngine('mongodb-memory-server');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-oauth-'));
const bundle = async (rel) => { const out = path.join(dir, `${path.basename(rel)}.mjs`); await build({ entryPoints: [path.resolve(rel)], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' }); return import(out); };
const approvePage = await bundle('functions/api/auth/agent.ts');

const TAILOR_TOKEN = 'tailor-test-token';
const JWT_SECRET = 'j'.repeat(40);
const ME = 'me@example.test';
const CHATGPT_ID = 'https://chatgpt.com/oauth/client.json';
const CHATGPT_REDIRECT = 'https://chatgpt.com/connector_platform_oauth_redirect';
const b64url = (b) => Buffer.from(b).toString('base64url');
const pkce = () => { const verifier = b64url(crypto.randomBytes(32)); return { verifier, challenge: b64url(crypto.createHash('sha256').update(verifier).digest()) }; };
const session = (email = ME) => new SignJWT({ email, name: 'Me' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('7d').sign(new TextEncoder().encode(JWT_SECRET));

async function setup(t, { clientDoc } = {}) {
  clearClientDocumentCache();
  const mongo = await MongoMemoryServer.create();
  const client = await MongoClient.connect(mongo.getUri());
  const db = client.db('t');
  let issuer = '';
  const clock = { offset: 0 };
  const deps = {};
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (await handleAgentOAuth(req, res, url, deps)) return;
    if (await handleAgentMcp(req, res, url, {
      keys: parseAgentKeys(''), outRoot: dir, generalResumes: {}, pastedCollection: 'builder_resumes', withDb: (fn) => fn(db), buildCap: 1,
      oauthLookup: (h) => agentForAccessToken(db, h, Date.now() + clock.offset), resourceMetadataUrl: deps.cfg?.resourceMetadataUrl,
    })) return;
    res.writeHead(401); res.end('dashboard credential required');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  issuer = `http://127.0.0.1:${server.address().port}`;
  // makeConfig is given the test server's own http address as the issuer (production requires https via the env).
  Object.assign(deps, {
    cfg: makeConfig({ issuer, approveUrl: 'https://apply.atriveo.com/api/auth/agent', tailorToken: TAILOR_TOKEN }),
    withDb: (fn) => fn(db),
    now: () => Date.now() + clock.offset,
    fetch: async (u) => (u === CHATGPT_ID ? new Response(JSON.stringify(clientDoc ?? { client_id: CHATGPT_ID, client_name: 'ChatGPT', redirect_uris: [CHATGPT_REDIRECT], token_endpoint_auth_method: 'none' })) : new Response('nope', { status: 404 })),
  });
  const env = { JWT_SECRET, SITE: 'apply', ADMIN_EMAILS: ME, TAILOR_ORIGIN: issuer, TAILOR_TOKEN };
  t.after(async () => { await new Promise((r) => server.close(r)); await client.close(); await mongo.stop(); });

  const get = (p, headers = {}) => fetch(issuer + p, { headers, redirect: 'manual' });
  const tokenCall = (form) => fetch(`${issuer}/oauth/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form) });
  const mcp = (accessToken) => fetch(`${issuer}/integrations/agent/mcp`, { method: 'POST', headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
  const page = {
    get: async (id, cookie) => approvePage.onRequestGet({ request: new Request(`https://apply.atriveo.com/api/auth/agent?request=${id}`, { headers: cookie ? { cookie } : {} }), env }),
    post: async (fields, cookie) => approvePage.onRequestPost({ request: new Request('https://apply.atriveo.com/api/auth/agent', { method: 'POST', headers: { cookie, 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields) }), env }),
  };
  /** ChatGPT asks to connect: the approval-page request id. */
  const start = async ({ clientId = CHATGPT_ID, redirectUri = CHATGPT_REDIRECT, challenge = pkce().challenge, extra = {} } = {}) => {
    const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: redirectUri, code_challenge: challenge, code_challenge_method: 'S256', state: 'st-123', scope: 'resumes', resource: `${issuer}/integrations/agent/mcp`, ...extra });
    return get(`/oauth/authorize?${q}`);
  };
  /** You, signed in, answer on the page: where the browser lands (the agent's redirect URI with a code or an error). */
  const answer = async (location, decision = 'allow') => {
    const id = new URL(location).searchParams.get('request');
    const cookie = `atriveo_token=${await session()}`;
    const html = await (await page.get(id, cookie)).text();
    const csrf = /name="csrf" value="([^"]+)"/.exec(html)[1];
    const res = await page.post({ request: id, csrf, decision }, cookie);
    assert.equal(res.status, 303);
    return new URL(res.headers.get('location'));
  };
  return { db, issuer, clock, deps, env, get, tokenCall, mcp, page, start, answer };
}

test('off unless AGENT_OAUTH=on with an https address and the server token', () => {
  assert.equal(oauthConfigFromEnv({}), null);
  assert.equal(oauthConfigFromEnv({ AGENT_OAUTH: 'on', AGENT_PUBLIC_URL: 'http://x.test', TAILOR_TOKEN: 't' }), null);
  assert.equal(oauthConfigFromEnv({ AGENT_OAUTH: 'on', AGENT_PUBLIC_URL: 'https://x.test' }), null);
  const cfg = oauthConfigFromEnv({ AGENT_OAUTH: 'on', AGENT_PUBLIC_URL: 'https://x.test/', TAILOR_TOKEN: 't' });
  assert.equal(cfg.issuer, 'https://x.test');
  assert.equal(cfg.resource, 'https://x.test/integrations/agent/mcp');
  assert.equal(cfg.approveUrl, 'https://apply.atriveo.com/api/auth/agent');
});

test('only ChatGPT\'s and Claude\'s redirect URIs ever get a code', () => {
  const cfg = makeConfig({ issuer: 'https://x.test', approveUrl: 'https://a.test', tailorToken: 't' });
  for (const ok of [CHATGPT_REDIRECT, 'https://chatgpt.com/connector/oauth/abc_123', 'https://claude.ai/api/mcp/auth_callback']) assert.ok(redirectAllowed(cfg, ok), ok);
  for (const bad of ['https://evil.test/cb', 'https://chatgpt.com/connector/oauth/../../x', 'https://chatgpt.com/connector/oauth/', `${CHATGPT_REDIRECT}?x=1`, 'http://chatgpt.com/connector_platform_oauth_redirect', 'https://chatgpt.com.evil.test/connector_platform_oauth_redirect']) assert.ok(!redirectAllowed(cfg, bad), bad);
});

test('discovery: the door\'s 401 points at the metadata; both documents say what ChatGPT needs', async (t) => {
  const { issuer, get, mcp } = await setup(t);
  const unauth = await mcp('nope');
  assert.equal(unauth.status, 401);
  assert.equal(unauth.headers.get('www-authenticate'), `Bearer resource_metadata="${issuer}/.well-known/oauth-protected-resource", scope="resumes"`);
  for (const p of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/integrations/agent/mcp']) {
    const prm = await (await get(p)).json();
    assert.deepEqual([prm.resource, prm.authorization_servers], [`${issuer}/integrations/agent/mcp`, [issuer]]);
  }
  const as = await (await get('/.well-known/oauth-authorization-server')).json();
  assert.equal(as.issuer, issuer);
  assert.deepEqual(as.code_challenge_methods_supported, ['S256']);
  assert.ok(as.token_endpoint_auth_methods_supported.includes('none'));
  assert.equal(as.client_id_metadata_document_supported, true);
  assert.equal(as.authorization_response_iss_parameter_supported, true);
  assert.deepEqual(as.grant_types_supported, ['authorization_code', 'refresh_token']);
});

test('ChatGPT end to end: authorize → sign in → Allow → code → tokens → the door; refresh rotates; an old refresh token cancels it', async (t) => {
  const { db, issuer, tokenCall, mcp, page, start, answer } = await setup(t);
  const { verifier, challenge } = pkce();
  const auth = await start({ challenge });
  assert.equal(auth.status, 302);
  const approve = new URL(auth.headers.get('location'));
  assert.equal(approve.origin + approve.pathname, 'https://apply.atriveo.com/api/auth/agent');
  const id = approve.searchParams.get('request');

  // Signed out: Google sign-in first, the request remembered in a short cookie.
  const out = await page.get(id);
  assert.equal(out.status, 302);
  assert.equal(out.headers.get('location'), '/api/auth/google');
  assert.match(out.headers.get('set-cookie'), new RegExp(`agent_request=${id};.*HttpOnly.*Max-Age=600`));
  // Signed in: the page names ChatGPT and what it can do, and can't be framed.
  const shown = await page.get(id, `atriveo_token=${await session()}`);
  assert.equal(shown.status, 200);
  assert.equal(shown.headers.get('x-frame-options'), 'DENY');
  const html = await shown.text();
  assert.match(html, /Connect ChatGPT to Atriveo\?/);
  assert.match(html, /can't change or delete resumes/);
  assert.match(html, /sends you back to chatgpt\.com/);

  const back = await answer(auth.headers.get('location'));
  assert.equal(back.origin + back.pathname, CHATGPT_REDIRECT);
  assert.equal(back.searchParams.get('state'), 'st-123');
  assert.equal(back.searchParams.get('iss'), issuer);
  const code = back.searchParams.get('code');
  assert.ok(code);

  const tok = await tokenCall({ grant_type: 'authorization_code', code, redirect_uri: CHATGPT_REDIRECT, client_id: CHATGPT_ID, code_verifier: verifier, resource: `${issuer}/integrations/agent/mcp` });
  assert.equal(tok.status, 200);
  assert.equal(tok.headers.get('cache-control'), 'no-store');
  const t1 = await tok.json();
  assert.deepEqual([t1.token_type, t1.expires_in, t1.scope], ['Bearer', 3600, 'resumes']);
  const list = await mcp(t1.access_token);
  assert.equal(list.status, 200);
  assert.equal((await list.json()).result.tools.length, TOOLS.length);
  const grant = await db.collection('agent_oauth_tokens').findOne({});
  assert.deepEqual([grant.agent, grant.email, grant.clientId], ['chatgpt', ME, CHATGPT_ID]);
  assert.equal(JSON.stringify(grant).includes(t1.access_token), false, 'only hashes are stored');

  const t2 = await (await tokenCall({ grant_type: 'refresh_token', refresh_token: t1.refresh_token, client_id: CHATGPT_ID })).json();
  assert.ok(t2.access_token && t2.refresh_token && t2.refresh_token !== t1.refresh_token);
  assert.equal((await mcp(t1.access_token)).status, 401, 'the old access token is replaced');
  assert.equal((await mcp(t2.access_token)).status, 200);
  // The rotated-out refresh token again: someone copied it, so the whole sign-in is cancelled.
  assert.equal((await tokenCall({ grant_type: 'refresh_token', refresh_token: t1.refresh_token, client_id: CHATGPT_ID })).status, 400);
  assert.equal((await mcp(t2.access_token)).status, 401);
  assert.equal((await tokenCall({ grant_type: 'refresh_token', refresh_token: t2.refresh_token, client_id: CHATGPT_ID })).status, 400);
});

test('Deny sends ChatGPT access_denied; the request can\'t be answered twice', async (t) => {
  const { issuer, page, start, answer } = await setup(t);
  const auth = await start();
  const back = await answer(auth.headers.get('location'), 'deny');
  assert.deepEqual([back.searchParams.get('error'), back.searchParams.get('state'), back.searchParams.get('iss'), back.searchParams.get('code')], ['access_denied', 'st-123', issuer, null]);
  const id = new URL(auth.headers.get('location')).searchParams.get('request');
  assert.equal((await page.get(id, `atriveo_token=${await session()}`)).status, 410);
});

test('a code works once, only with its verifier, client and redirect URI; reuse cancels what it got', async (t) => {
  const { tokenCall, mcp, start, answer } = await setup(t);
  const run = async () => { const p = pkce(); const auth = await start({ challenge: p.challenge }); return { ...p, code: (await answer(auth.headers.get('location'))).searchParams.get('code') }; };
  const base = (c) => ({ grant_type: 'authorization_code', code: c.code, redirect_uri: CHATGPT_REDIRECT, client_id: CHATGPT_ID, code_verifier: c.verifier });

  const a = await run();
  assert.equal((await tokenCall({ ...base(a), code_verifier: pkce().verifier })).status, 400, 'wrong verifier');
  assert.equal((await tokenCall(base(a))).status, 400, 'a failed try burns the code');

  const b = await run();
  assert.equal((await tokenCall({ ...base(b), redirect_uri: 'https://chatgpt.com/connector/oauth/other' })).status, 400);
  const c = await run();
  assert.equal((await tokenCall({ ...base(c), resource: 'https://elsewhere.test/mcp' })).status, 400, 'another resource');

  const d = await run();
  const ok = await (await tokenCall(base(d))).json();
  assert.equal((await mcp(ok.access_token)).status, 200);
  assert.equal((await tokenCall(base(d))).status, 400);
  assert.equal((await mcp(ok.access_token)).status, 401, 'code reuse cancels the tokens it got');
});

test('timeouts: an unanswered request after 10 minutes, a code after 5, an access token after an hour', async (t) => {
  const { clock, page, tokenCall, mcp, start, answer } = await setup(t);
  const auth = await start();
  clock.offset = 11 * 60 * 1000;
  assert.equal((await page.get(new URL(auth.headers.get('location')).searchParams.get('request'), `atriveo_token=${await session()}`)).status, 410);
  clock.offset = 0;
  const p = pkce();
  const code = (await answer((await start({ challenge: p.challenge })).headers.get('location'))).searchParams.get('code');
  clock.offset = 6 * 60 * 1000;
  assert.equal((await tokenCall({ grant_type: 'authorization_code', code, redirect_uri: CHATGPT_REDIRECT, client_id: CHATGPT_ID, code_verifier: p.verifier })).status, 400);
  clock.offset = 0;
  const q = pkce();
  const code2 = (await answer((await start({ challenge: q.challenge })).headers.get('location'))).searchParams.get('code');
  const tok = await (await tokenCall({ grant_type: 'authorization_code', code: code2, redirect_uri: CHATGPT_REDIRECT, client_id: CHATGPT_ID, code_verifier: q.verifier })).json();
  clock.offset = 61 * 60 * 1000;
  assert.equal((await mcp(tok.access_token)).status, 401);
});

test('authorize refuses: unknown client and other redirect URIs on the page itself; missing PKCE or a wrong resource back to ChatGPT', async (t) => {
  const { issuer, start } = await setup(t);
  for (const r of [await start({ clientId: 'https://evil.test/client.json' }), await start({ clientId: 'atr_unknown' }), await start({ redirectUri: 'https://evil.test/cb' })]) {
    assert.equal(r.status, 400);
    assert.equal(r.headers.get('location'), null);
  }
  const noPkce = await start({ challenge: '' });
  const plain = await start({ extra: { code_challenge_method: 'plain' } });
  const wrongResource = await start({ extra: { resource: 'https://elsewhere.test/mcp' } });
  const wrongType = await start({ extra: { response_type: 'token' } });
  for (const [r, err] of [[noPkce, 'invalid_request'], [plain, 'invalid_request'], [wrongResource, 'invalid_target'], [wrongType, 'unsupported_response_type']]) {
    assert.equal(r.status, 302);
    const u = new URL(r.headers.get('location'));
    assert.equal(u.origin + u.pathname, CHATGPT_REDIRECT);
    assert.deepEqual([u.searchParams.get('error'), u.searchParams.get('iss'), u.searchParams.get('state')], [err, issuer, 'st-123']);
  }
});

test('a client document that doesn\'t name itself is refused', async (t) => {
  const { start } = await setup(t, { clientDoc: { client_id: 'https://chatgpt.com/other.json', redirect_uris: [CHATGPT_REDIRECT] } });
  assert.equal((await start()).status, 400);
});

test('registration (DCR): allowed redirect URIs only; a confidential client must send its secret', async (t) => {
  const { issuer, tokenCall, start, answer } = await setup(t);
  const reg = (body) => fetch(`${issuer}/oauth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await reg({ redirect_uris: ['https://evil.test/cb'] })).status, 400);
  assert.equal((await reg({ redirect_uris: [] })).status, 400);
  assert.equal((await reg({ redirect_uris: ['https://claude.ai/api/mcp/auth_callback'], grant_types: ['client_credentials'] })).status, 400);
  const pub = await reg({ client_name: 'Claude', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] });
  assert.equal(pub.status, 201);
  const pubBody = await pub.json();
  assert.deepEqual([pubBody.token_endpoint_auth_method, pubBody.client_secret], ['none', undefined]);

  const conf = await (await reg({ client_name: 'ChatGPT', redirect_uris: [CHATGPT_REDIRECT], token_endpoint_auth_method: 'client_secret_post' })).json();
  assert.ok(conf.client_secret);
  const p = pkce();
  const code = (await answer((await start({ clientId: conf.client_id, challenge: p.challenge })).headers.get('location'))).searchParams.get('code');
  const form = { grant_type: 'authorization_code', code, redirect_uri: CHATGPT_REDIRECT, client_id: conf.client_id, code_verifier: p.verifier };
  assert.equal((await tokenCall({ ...form, client_secret: 'wrong' })).status, 401);
  const basic = Buffer.from(`${conf.client_id}:${conf.client_secret}`).toString('base64');
  const ok = await fetch(`${issuer}/oauth/token`, { method: 'POST', headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ ...form, client_id: '' }) });
  assert.equal(ok.status, 200, 'client_secret_basic works too');
});

test('the approval page: only you, only with its own form, and the server routes need the website\'s token', async (t) => {
  const { issuer, page, start } = await setup(t);
  const id = new URL((await start()).headers.get('location')).searchParams.get('request');
  // Someone else signed in (not on the allowlist) is treated as signed out.
  assert.equal((await page.get(id, `atriveo_token=${await session('other@example.test')}`)).status, 302);
  assert.equal((await page.post({ request: id, csrf: 'x', decision: 'allow' }, '')).status, 401);
  assert.equal((await page.post({ request: id, csrf: 'forged', decision: 'allow' }, `atriveo_token=${await session()}`)).status, 403);
  assert.equal((await page.get('short', `atriveo_token=${await session()}`)).status, 400);
  assert.equal((await fetch(`${issuer}/integrations/agent/oauth/pending?request=${id}`)).status, 401);
  assert.equal((await fetch(`${issuer}/integrations/agent/oauth/decide`, { method: 'POST', headers: { 'X-Tailor-Token': 'wrong', 'Content-Type': 'application/json' }, body: JSON.stringify({ request: id, approve: true, email: ME }) })).status, 401);
});

test('you can cancel ChatGPT\'s sign-in; it stops working at once', async (t) => {
  const { db, tokenCall, mcp, start, answer } = await setup(t);
  const p = pkce();
  const code = (await answer((await start({ challenge: p.challenge })).headers.get('location'))).searchParams.get('code');
  const tok = await (await tokenCall({ grant_type: 'authorization_code', code, redirect_uri: CHATGPT_REDIRECT, client_id: CHATGPT_ID, code_verifier: p.verifier })).json();
  assert.equal((await mcp(tok.access_token)).status, 200);
  assert.equal(await revokeGrants(db, 'chatgpt'), 1);
  assert.equal((await mcp(tok.access_token)).status, 401);
  assert.equal((await tokenCall({ grant_type: 'refresh_token', refresh_token: tok.refresh_token, client_id: CHATGPT_ID })).status, 400);
});

test('the Google sign-in comes back to the Allow / Deny page', async () => {
  const cb = await bundle('functions/api/auth/callback.ts');
  const id = 'A'.repeat(32);
  const d1 = { prepare: () => ({ bind: () => ({ first: async (q) => (q === undefined ? { state: 's', cnt: 1 } : null), run: async () => ({}) }), first: async () => ({ state: 's' }), run: async () => ({}) }) };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (u) => new Response(JSON.stringify(String(u).includes('token') ? { access_token: 'g', id_token: 'i' } : { sub: '1', email: ME, name: 'Me', picture: '', email_verified: true }));
  try {
    const res = await cb.onRequestGet({ request: new Request('https://apply.atriveo.com/api/auth/callback?code=c&state=s', { headers: { cookie: `agent_request=${id}` } }), env: { atriveo_auth: d1, JWT_SECRET, SITE: 'apply', ADMIN_EMAILS: ME, GOOGLE_CLIENT_ID: 'x', GOOGLE_CLIENT_SECRET: 'y' } });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), `/api/auth/agent?request=${id}`);
  } finally { globalThis.fetch = realFetch; }
});
