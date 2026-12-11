// The Agent workflow page's data (scripts/agent-workflow.mjs, docs/agent-workflow.md): drafts from Dots and Muse waiting
// for your tap, who they are waiting on, and everything they did.
import { fetchJson, getJson, type ApiBody } from "./engine";
import { getTailorServerBase } from "../utils/tailorServer";

export interface WfPerson { id: string; name: string; role: string; initials: string; photoId: string | null; color: string | null }
export interface WfMessage { from: "them" | "you"; text: string; at: string | null }
export type WfStatus = "pending" | "approved" | "skipped" | "sent" | "replaced";
/** The job a first message is about: what you applied to, and how many people at that company were written to this week. */
export interface WfJob { title: string; company: string; url: string | null; appliedAt: string | null; companyWeek: { used: number; limit: number } }
export interface WfDraft {
  id: string; agent: string; status: WfStatus; channel: "linkedin" | "gmail"; why: string; subject: string | null; text: string; original: string | null; edited: boolean;
  attach: { label: string } | null; approvedVia: "atriveo" | "chat" | null; userWords: string | null; createdAt: string; decidedAt: string | null; sentAt: string | null; person: WfPerson; thread: WfMessage[];
  /** "first": nobody has written to this person yet; "reply": an answer or a follow-up in a conversation. */
  kind: "first" | "reply";
  /** A LinkedIn invite note (a short note sent with the connection request), a message, or an email. */
  form: "invite" | "message" | "email";
  /** The most characters this message may have (LinkedIn invite notes), or null. */
  charLimit: number | null;
  job: WfJob | null;
  /** Who sends it once approved: Atriveo from your Gmail, or the agent that wrote it. */
  sendBy: "atriveo" | "agent";
  /** Atriveo sends it at this time (approved with Atriveo sending; Undo works until then). */
  sendingUntil: string | null;
  /** Gmail didn't confirm it, or Atriveo couldn't send it and the agent sends it instead. */
  sendNote: string | null;
}
export interface WfWaiting { person: WfPerson; channel: "linkedin" | "gmail"; agent: string; sentAt: string; hours: number; elapsedHours: number }
export interface WfEvent { id: string; at: string; agent: string; kind: string; text: string; draftId: string | null; loopId?: string; person: WfPerson | null }
export interface WfAgent { agent: string; lastAt: string; calls: number }
/** A saved conversation in a list: an agent's chat with you (with "user") or a Gmail/LinkedIn thread (with "others"). */
export interface WfConvRow {
  id: string; agents: string[]; with: "user" | "others"; channel: "chat" | "gmail" | "linkedin" | "other"; title: string; summary: string;
  messageCount: number; startedAt: string | null; lastAt: string; people: WfPerson[]; companies: string[];
}
export interface WfConvMessage { i: number; from: string; role: "user" | "agent" | "them"; agent: string | null; text: string; at: string | null }
export interface WfConvDraft { id: string; agent: string; status: WfStatus; channel: "linkedin" | "gmail"; why: string; text: string; subject: string | null; createdAt: string; person: WfPerson | null }
export interface WfConversation extends WfConvRow {
  messages: WfConvMessage[]; earlier: number;
  links: { people: WfPerson[]; jobs: { url: string; title: string | null; company: string | null }[]; companies: string[]; resumes: { label: string }[]; drafts: WfConvDraft[] };
  also: WfConvRow[];
}
/** Per agent: tool calls and conversations saved today; `reminded` when it works without saving. */
export interface WfSaving { agent: string; callsToday: number; savedToday: number; lastSaveAt: string | null; reminded: boolean }
/** One job in a list of picks (scripts/agent-picks.mjs): `id` is Today's card id (an application id or a LinkedIn job link). */
export interface WfPickItem { id: string; kind: string; stage: string | null; company: string; title: string; location: string | null; track: string | null; score: number | null; url: string | null; why: string; removed: boolean; applied?: boolean; appliedAt?: string | null }
export type WfPickStatus = "pending" | "approved" | "skipped" | "replaced";
export interface WfPickList {
  id: string; agent: string; day: string; status: WfPickStatus; note: string | null; createdAt: string; decidedAt: string | null;
  approvedVia: "page" | "chat" | null; userWords: string | null; picks: WfPickItem[]; skips: WfPickItem[];
}
/** Today's picks: the list waiting for you, today's approved lists, and the picks on Today (with which you applied to). */
export interface WfPicks {
  goal: number; day: string; pending: WfPickList | null; approved: WfPickList[];
  today: (WfPickItem & { agent: string; listId: string; applied: boolean; appliedAt: string | null })[]; skipped: number;
  /** Batches: about `size` jobs every `hours` hours; when the last came today and when the next is due. */
  batch?: { size: number; hours: number; lastAt: string | null; nextAt: string | null; due: boolean };
}
/** One day of picks (the pop-up's Today and History): its batches newest first, and what you applied to. */
export interface WfPicksDay { day: string; lists: WfPickList[]; picked: number; applied: number }
export interface WfBoard {
  now: string; drafts: WfDraft[]; waiting: WfWaiting[]; activity: WfEvent[]; agents: WfAgent[]; gmail: { connected: boolean; from: string };
  conversations: { week: number; recent: WfConvRow[] }; peopleWeek: { person: WfPerson; conversations: number; drafts: number }[]; saving: WfSaving[];
  picks: WfPicks;
  bank?: WfBankProposals;
  jobPeople?: WfJobPeople;
}

/** People for your jobs (scripts/agent-job-people.mjs): recent picks and applications, each with the people agents linked to it. */
export interface WfJobPerson {
  linkId: string; why: string; agent: string; at: string; removed: boolean; person: WfPerson; linkedin: string | null; email: string | null;
  /** The latest message draft to this person, if any: waiting for you, approved or sent. */
  draft: { id: string; status: "pending" | "approved" | "sent"; at: string } | null;
}
export interface WfJobWithPeople {
  id: string; title: string; company: string; url: string | null;
  picked: { agent: string; at: string; why: string | null } | null; appliedAt: string | null; people: WfJobPerson[];
}
export interface WfJobPeople { jobs: WfJobWithPeople[]; perJob: number; pickDays: number; appliedDays: number; withPeople: number; people: number }

export const loadBoard = () => getJson<WfBoard & ApiBody>("/agent-workflow");

/** One person's whole story, for the history pop-up. */
export interface WfHistoryItem {
  id: string; at: string; type: "them" | "you" | "note" | "draft" | "event"; text: string; label?: string; channel?: "linkedin" | "gmail" | null;
  agent?: string; status?: WfStatus; subject?: string | null; why?: string; draftId?: string | null; decidedAt?: string | null;
}
export interface WfHistory {
  person: WfPerson & { email: string | null; linkedin: string | null; company: string | null; createdAt: string | null; nextFollowUp: string | null };
  counts: { sent: number; replies: number; drafts: number; firstContact: string | null; lastContact: string | null };
  items: WfHistoryItem[];
  conversations: WfConvRow[];
}
export const listConversations = (f: { q?: string; with?: "user" | "others"; agent?: string; person?: string } = {}) => {
  const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v) as [string, string][]).toString();
  return getJson<{ conversations: WfConvRow[] } & ApiBody>(`/agent-workflow/conversations${qs ? `?${qs}` : ""}`);
};
export const loadConversation = (id: string) => getJson<{ conversation: WfConversation } & ApiBody>(`/agent-workflow/conversation?id=${encodeURIComponent(id)}`);
export const loadHistory = (id: string) => getJson<WfHistory & ApiBody>(`/agent-workflow/person?id=${encodeURIComponent(id)}`);

export async function decide(id: string, action: "approve" | "skip" | "undo", edit?: { text?: string; subject?: string; sendBy?: "atriveo" | "agent" }): Promise<{ id: string; status: WfStatus }> {
  const { res, json } = await fetchJson<ApiBody & { id: string; status: WfStatus }>(`${getTailorServerBase()}/agent-workflow/decide`, {
    method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, action, ...(edit ?? {}) }),
  });
  if (!res.ok || json.ok === false) throw new Error(json.error || `HTTP ${res.status}`);
  return json;
}

/** Approve a list of picks (minus the jobs you unticked), say no to it, or undo today's decision. */
/** Take a person off a job (agents never link them to it again), or put them back. */
export async function decideJobPerson(id: string, action: "remove" | "undo"): Promise<{ id: string; removed: boolean }> {
  const { res, json } = await fetchJson<ApiBody & { id: string; removed: boolean }>(`${getTailorServerBase()}/agent-workflow/job-people`, {
    method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, action }),
  });
  if (!res.ok || json.ok === false) throw new Error(json.error || `HTTP ${res.status}`);
  return json;
}

export async function decidePicks(id: string, action: "approve" | "skip" | "undo", drop: string[] = []): Promise<{ id: string; status: WfPickStatus }> {
  const { res, json } = await fetchJson<ApiBody & { id: string; status: WfPickStatus }>(`${getTailorServerBase()}/agent-workflow/picks`, {
    method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, action, drop }),
  });
  if (!res.ok || json.ok === false) throw new Error(json.error || `HTTP ${res.status}`);
  return json;
}
/** Today's order: approved picks (first on Today, with their reason) and approved skips (hidden behind a switch). */
export interface TodayPick { id: string; url: string | null; agent: string; why: string }
export const loadPicksHistory = () => getJson<{ history: WfPicksDay[] } & ApiBody>("/agent-workflow/picks/history");
export const loadTodaysPicks = () => getJson<{ day: string; picks: TodayPick[]; skips: TodayPick[] } & ApiBody>("/agent-workflow/picks");
/** Where a pick opens: Matching on that job, with its resume and Apply (null without a posting link). */
export const matchingHref = (x: { url: string | null }) => (x.url ? `/job-matching?job=${encodeURIComponent(x.url)}&from=picks` : null);

/** A new wording for one resume bank bullet, proposed by an agent; nothing changes until you use it. */
export interface WfBankProposal {
  id: string; agent: string; acId: string; facet: string; employer: string; oldText: string; oldScore: number | null; text: string; why: string;
  score: number; skill: string | null; status: "pending" | "using" | "approved" | "skipped" | "replaced"; createdAt: string; decidedAt: string | null; error: string | null;
}
export interface WfBankProposals { pending: WfBankProposal[]; decided: WfBankProposal[] }
export const loadBankProposals = () => getJson<{ bank: WfBankProposals } & ApiBody>("/agent-workflow/bank");
/** Use a proposed wording (the Bank page's own save, checked again) or pass on it. */
export async function decideBankProposal(id: string, action: "use" | "skip"): Promise<{ id: string; status: string }> {
  const { res, json } = await fetchJson<ApiBody & { id: string; status: string }>(`${getTailorServerBase()}/agent-workflow/bank`, {
    method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, action }),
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
