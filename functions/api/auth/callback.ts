import { SignJWT } from "jose";
import { emailAllowed, type AdminEnv } from "../../_lib/admin";
import { AGENT_NAME, agentCookie } from "../../_lib/agentSession";

interface Env extends AdminEnv {
  atriveo_auth: D1Database;
  JWT_SECRET: string;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  TAILOR_ORIGIN?: string;
  TAILOR_TOKEN?: string;
}

interface GoogleTokenResponse {
  access_token: string;
  id_token: string;
  error?: string;
}

interface GoogleUserInfo {
  sub: string;
  email: string;
  name: string;
  picture: string;
  email_verified: boolean;
}

export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const errorParam = url.searchParams.get("error");

  if (errorParam) {
    return Response.redirect(new URL("/login?error=google_denied", url.origin).toString(), 302);
  }

  if (!code || !state) {
    return Response.redirect(new URL("/login?error=invalid_callback", url.origin).toString(), 302);
  }

  // Validate CSRF state
  const savedState = await env.atriveo_auth
    .prepare("SELECT state FROM oauth_state WHERE state = ?")
    .bind(state)
    .first<{ state: string }>();

  if (!savedState) {
    return Response.redirect(new URL("/login?error=invalid_state", url.origin).toString(), 302);
  }

  // Delete used state
  await env.atriveo_auth
    .prepare("DELETE FROM oauth_state WHERE state = ?")
    .bind(state)
    .run();

  // Exchange code for tokens
  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      redirect_uri: `${url.origin}/api/auth/callback`,
      grant_type: "authorization_code",
    }),
  });

  const tokens = (await tokenRes.json()) as GoogleTokenResponse;
  if (tokens.error || !tokens.access_token) {
    return Response.redirect(new URL("/login?error=token_exchange", url.origin).toString(), 302);
  }

  // Fetch user profile
  const profileRes = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
    headers: { Authorization: `Bearer ${tokens.access_token}` },
  });
  const profile = (await profileRes.json()) as GoogleUserInfo;

  if (!profile.email_verified) {
    return Response.redirect(new URL("/login?error=unverified_email", url.origin).toString(), 302);
  }
  if (!emailAllowed(env, profile.email)) {
    return Response.redirect(new URL("/login?error=not_allowed", url.origin).toString(), 302);
  }

  // Upsert user — link google_id to existing account if email matches
  await env.atriveo_auth
    .prepare(`
      INSERT INTO users (email, name, google_id, avatar_url, password_hash, created_at)
      VALUES (?, ?, ?, ?, '', datetime('now'))
      ON CONFLICT(email) DO UPDATE SET
        google_id   = excluded.google_id,
        avatar_url  = excluded.avatar_url,
        name        = CASE WHEN users.name = '' THEN excluded.name ELSE users.name END
    `)
    .bind(profile.email.toLowerCase(), profile.name, profile.sub, profile.picture)
    .run();

  // Signing in an agent's browser for the /agent page (functions/agent/[[path]].ts): that browser gets the agent's own
  // cookie, which opens only /agent, and never the console's sign-in below.
  const agentSignin = (request.headers.get("cookie") || "").match(/(?:^|;\s*)agent_signin=([a-z][a-z0-9-]{0,30})(?:;|$)/)?.[1];
  if (agentSignin && AGENT_NAME.test(agentSignin)) {
    const done = new Headers({ "Cache-Control": "no-store" });
    done.append("Set-Cookie", "agent_signin=; HttpOnly; Secure; SameSite=Lax; Path=/api/auth; Max-Age=0");
    try {
      const res = await fetch(new URL("/integrations/agent/web/session", String(env.TAILOR_ORIGIN || "").trim()), {
        method: "POST", headers: { "Content-Type": "application/json", "X-Tailor-Token": String(env.TAILOR_TOKEN || "") },
        body: JSON.stringify({ email: profile.email.toLowerCase(), agent: agentSignin }), redirect: "manual", signal: AbortSignal.timeout(15000),
      });
      const body = (await res.json()) as { sid?: string };
      if (!res.ok || !body.sid) throw new Error(String(res.status));
      done.append("Set-Cookie", await agentCookie(env.JWT_SECRET, body.sid, agentSignin));
      done.set("Location", "/agent");
    } catch {
      done.set("Location", "/agent?signin=failed");
    }
    return new Response(null, { status: 302, headers: done });
  }

  // Check if user has any connectors — determines where to send them
  const connectorCount = await env.atriveo_auth
    .prepare("SELECT COUNT(*) as cnt FROM connectors WHERE user_email = ?")
    .bind(profile.email.toLowerCase())
    .first<{ cnt: number }>();

  const hasConnectors = (connectorCount?.cnt ?? 0) > 0;

  // Issue JWT
  const secret = new TextEncoder().encode(env.JWT_SECRET);
  const token = await new SignJWT({
    email: profile.email.toLowerCase(),
    name: profile.name,
    avatar: profile.picture,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("7d")
    .sign(secret);

  // The Mac app started this sign-in (functions/api/auth/mac.ts): finish by handing it back.
  const macChallenge = (request.headers.get("cookie") || "").match(/(?:^|;\s*)mac_challenge=([A-Za-z0-9_-]{43})/)?.[1];
  // An agent's sign-in started this (functions/api/auth/agent.ts): back to its Allow / Deny page.
  const agentRequest = macChallenge ? undefined : (request.headers.get("cookie") || "").match(/(?:^|;\s*)agent_request=([A-Za-z0-9_-]{32})(?:;|$)/)?.[1];
  const destination = macChallenge ? `/api/auth/mac?challenge=${macChallenge}` : agentRequest ? `/api/auth/agent?request=${agentRequest}` : hasConnectors ? "/" : "/onboarding";

  const headers = new Headers({ Location: destination });
  headers.append("Set-Cookie", `atriveo_token=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=604800`);
  if (macChallenge) headers.append("Set-Cookie", "mac_challenge=; HttpOnly; Secure; SameSite=Lax; Path=/api/auth; Max-Age=0");
  return new Response(null, { status: 302, headers });
};
