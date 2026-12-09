// The Agent workflow page's data (scripts/agent-workflow.mjs, docs/agent-workflow.md): drafts from Dots and Muse waiting
// for your tap, who they are waiting on, and everything they did.
import { fetchJson, getJson, type ApiBody } from "./engine";
import { getTailorServerBase } from "../utils/tailorServer";

export interface WfPerson { id: string; name: string; role: string; initials: string; photoId: string | null; color: string | null }
export interface WfMessage { from: "them" | "you"; text: string; at: string | null }
export type WfStatus = "pending" | "approved" | "skipped" | "sent" | "replaced";
export interface WfDraft {
  id: string; agent: string; status: WfStatus; channel: "linkedin" | "gmail"; why: string; subject: string | null; text: string; original: string | null; edited: boolean;
  attach: { label: string } | null; approvedVia: "atriveo" | "chat" | null; userWords: string | null; createdAt: string; decidedAt: string | null; sentAt: string | null; person: WfPerson; thread: WfMessage[];
}
export interface WfWaiting { person: WfPerson; channel: "linkedin" | "gmail"; agent: string; sentAt: string; hours: number; elapsedHours: number }
export interface WfEvent { id: string; at: string; agent: string; kind: string; text: string; draftId: string | null; person: WfPerson | null }
export interface WfAgent { agent: string; lastAt: string; calls: number }
export interface WfBoard { now: string; drafts: WfDraft[]; waiting: WfWaiting[]; activity: WfEvent[]; agents: WfAgent[] }

export const loadBoard = () => getJson<WfBoard & ApiBody>("/agent-workflow");

export async function decide(id: string, action: "approve" | "skip" | "undo", edit?: { text?: string; subject?: string }): Promise<{ id: string; status: WfStatus }> {
  const { res, json } = await fetchJson<ApiBody & { id: string; status: WfStatus }>(`${getTailorServerBase()}/agent-workflow/decide`, {
    method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, action, ...(edit ?? {}) }),
  });
  if (!res.ok || json.ok === false) throw new Error(json.error || `HTTP ${res.status}`);
  return json;
}

const TZ = "America/New_York";
/** "Wed, Dec 9 · 10:44 AM": every time on the page carries its date (the year too when it isn't this year). */
export function stamp(iso: string | null | undefined, now = new Date()): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const sameYear = d.toLocaleString("en-US", { timeZone: TZ, year: "numeric" }) === now.toLocaleString("en-US", { timeZone: TZ, year: "numeric" });
  const day = d.toLocaleDateString("en-US", { timeZone: TZ, weekday: "short", month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) });
  const time = d.toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" });
  return `${day} · ${time}`;
}
/** "Today", "Yesterday" or "Mon, Dec 7" (New York), to group the activity. */
export function dayGroup(iso: string, now = new Date()): string {
  const key = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: TZ });
  const d = new Date(iso), today = key(now), yesterday = key(new Date(now.getTime() - 86_400_000));
  const label = d.toLocaleDateString("en-US", { timeZone: TZ, weekday: "long", month: "short", day: "numeric" });
  return key(d) === today ? `Today · ${label}` : key(d) === yesterday ? `Yesterday · ${label}` : label;
}
