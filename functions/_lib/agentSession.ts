// The /agent page's own sign-in (functions/agent/[[path]].ts): an `atriveo_agent` cookie for an agent's browser.
// It carries no email and is signed with a key of its own, so it never opens anything the console's sign-in opens.
import { SignJWT, jwtVerify } from "jose";

export interface AgentSession { sid: string; agent: string }
export const AGENT_COOKIE = "atriveo_agent";
export const AGENT_NAME = /^[a-z][a-z0-9-]{0,30}$/;
export const AGENT_SESSION_DAYS = 90;

/** The agent cookie's signing key: derived, never the console's JWT_SECRET itself. */
export const agentKey = (jwtSecret: string) => new TextEncoder().encode(`agent-page:${jwtSecret}`);

export async function agentCookie(jwtSecret: string, sid: string, agent: string): Promise<string> {
  const jwt = await new SignJWT({ sid, agent, scope: "agent" }).setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime(`${AGENT_SESSION_DAYS}d`).sign(agentKey(jwtSecret));
  return `${AGENT_COOKIE}=${jwt}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${AGENT_SESSION_DAYS * 86400}`;
}
export const clearAgentCookie = `${AGENT_COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`;

export async function agentSessionOf(request: Request, jwtSecret: string): Promise<AgentSession | null> {
  const raw = (request.headers.get("cookie") || "").match(new RegExp(`(?:^|;\\s*)${AGENT_COOKIE}=([^;]+)`))?.[1];
  if (!raw) return null;
  try {
    const { payload } = await jwtVerify(raw, agentKey(jwtSecret));
    return payload.scope === "agent" && typeof payload.sid === "string" && typeof payload.agent === "string" ? { sid: payload.sid, agent: payload.agent } : null;
  } catch { return null; }
}
