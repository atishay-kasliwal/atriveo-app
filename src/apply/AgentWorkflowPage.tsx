import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { dayGroup, decide, decideJobPerson, decidePicks, loadPicksHistory, matchingHref, listConversations, loadBoard, loadConversation, loadHistory, stamp, type WfBoard, type WfConvRow, type WfConversation, type WfDraft, type WfHistory, type WfPerson, type WfJobPeople, type WfJobWithPeople, type WfPickItem, type WfPickList, type WfPicks, type WfPicksDay } from "./agentWorkflow";
import { Link, useNavigate } from "react-router-dom";
import { listLoops, loopDone, loopNotDone, type Loop } from "./loops";
import { imageUrl, PALETTE } from "./network";
import { AgentMark } from "./AgentMark";
import CompanyLogo from "../components/CompanyLogo";
import { agentColor, hash } from "./agentColors";
import BankProposal from "./BankProposal";
import "./agent-workflow.css";

// Agents (docs/agent-workflow.md, docs/agent-conversations.md): one screen of widgets (your turn, today's picks, loops,
// the resume bank, conversations, activity, waiting on them, people this week), and everything opens in a pop-up: the drafts four side by side, the
// agent's picks for today, a conversation word for word with what it is linked to, a person's whole history. Nothing is
// sent and nothing changes on Today until you approve, and then only what you approved.
const PER_PAGE = 4;
const WORDS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"];
const count = (n: number) => WORDS[n] ?? String(n);
const name = (agent: string) => (agent === "you" ? "You" : agent.replace(/^./, (c) => c.toUpperCase()));
const firstName = (p: WfPerson) => p.name.split(/\s+/)[0] || p.name;
/** A person's photo from Network, or their initials on their colour; the agent's mark in the corner when given. */
function Avatar({ person, size, agent }: { person: WfPerson; size: number; agent?: string }) {
  const [broken, setBroken] = useState(false);
  const bg = person.color ?? PALETTE[hash(person.id) % PALETTE.length]!;
  return (
    <span className="aw-avatar" style={{ width: size, height: size }}>
      {person.photoId && !broken
        ? <img src={imageUrl(person.photoId)} alt="" width={size} height={size} onError={() => setBroken(true)} />
        : <span className="aw-initials" style={{ background: bg, fontSize: Math.round(size * 0.36) }} aria-hidden="true">{person.initials}</span>}
      {agent ? <span className="aw-avatar-badge"><AgentMark agent={agent} size={Math.max(14, Math.round(size * 0.42))} /></span> : null}
    </span>
  );
}

const CHANNEL = { linkedin: "LinkedIn", gmail: "Gmail" } as const;
const FORM = { invite: "LinkedIn invite", message: "LinkedIn", email: "Gmail" } as const;
const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric" });

const CONV_CHANNEL = { chat: "Chat", gmail: "Gmail", linkedin: "LinkedIn", other: "Other" } as const;
/** "LinkedIn · Dots, Muse · 4 messages · Thu, Dec 10 · 11:06 AM" */
const convMeta = (c: WfConvRow, now: Date) => `${c.with === "user" ? `Chat with ${c.agents.map(name).join(", ")}` : `${CONV_CHANNEL[c.channel]} · ${c.agents.map(name).join(", ")}`} · ${c.messageCount} ${c.messageCount === 1 ? "message" : "messages"} · ${stamp(c.lastAt, now)}`;

const DRAFT_STATE: Record<string, string> = { pending: "Waiting for you", approved: "Approved", skipped: "Skipped", replaced: "Replaced by a newer draft", sent: "Sent" };
type HistoryShow = "all" | "messages" | "agents";

/** Everything with one person in one place: every message both ways, notes, drafts and what each agent did, oldest first. */
function HistoryDialog({ id, onClose, onShowDraft, onOpenConversation }: { id: string; onClose: () => void; onShowDraft: (draftId: string) => void; onOpenConversation: (id: string) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const feed = useRef<HTMLDivElement>(null);
  const [data, setData] = useState<WfHistory | null>(null);
  const [error, setError] = useState("");
  const [show, setShow] = useState<HistoryShow>("all");
  const now = useMemo(() => new Date(), []);
  useEffect(() => { const d = ref.current; if (d && !d.open) d.showModal(); }, []);
  useEffect(() => {
    let live = true;
    loadHistory(id).then((h) => { if (live) setData(h); }).catch((e) => { if (live) setError(e instanceof Error ? e.message : "The history could not be loaded."); });
    return () => { live = false; };
  }, [id]);
  // Newest at the bottom, like a chat: open scrolled to the end.
  useEffect(() => { const f = feed.current; if (f) f.scrollTop = f.scrollHeight; }, [data, show]);
  const items = (data?.items ?? []).filter((it) => show === "all" || (show === "messages" ? it.type === "them" || it.type === "you" : it.type === "draft" || it.type === "event"));
  const groups = items.reduce<{ day: string; items: typeof items }[]>((acc, it) => {
    const day = dayGroup(it.at, now), last = acc[acc.length - 1];
    if (last && last.day === day) last.items.push(it); else acc.push({ day, items: [it] });
    return acc;
  }, []);
  const p = data?.person, c = data?.counts;
  return (
    <dialog ref={ref} className="aw-history" aria-labelledby="aw-history-title" onClose={onClose} onClick={(e) => { if (e.target === ref.current) ref.current?.close(); }}>
      <div className="aw-history-box">
        <header className="aw-history-head">
          {p ? <Avatar person={p} size={52} /> : <span className="aw-history-ph" aria-hidden="true" />}
          <div className="aw-history-who">
            <h2 id="aw-history-title">{p?.name ?? "History"}</h2>
            {p?.role ? <span>{p.role}</span> : null}
            {p && (p.linkedin || p.email) ? (
              <span className="aw-history-links">
                {p.linkedin ? <a href={p.linkedin} target="_blank" rel="noreferrer">LinkedIn ↗</a> : null}
                {p.email ? <a href={`mailto:${p.email}`}>{p.email}</a> : null}
              </span>
            ) : null}
          </div>
          <button type="button" className="aw-history-close" aria-label="Close" onClick={() => ref.current?.close()}>×</button>
        </header>
        {c ? (
          <div className="aw-history-stats">
            <span><b>{c.sent}</b> sent</span><span><b>{c.replies}</b> {c.replies === 1 ? "reply" : "replies"}</span><span><b>{c.drafts}</b> {c.drafts === 1 ? "draft" : "drafts"}</span>
            {c.firstContact ? <span>First contact <b>{stamp(c.firstContact, now)}</b></span> : <span>No messages yet</span>}
            {p?.nextFollowUp ? <span>Next follow-up <b>{new Date(`${p.nextFollowUp}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })}</b></span> : null}
          </div>
        ) : null}
        {data?.conversations.length ? (
          <div className="aw-history-convs" aria-label="Conversations">
            <span>Conversations</span>
            {data.conversations.map((c) => (
              <button key={c.id} type="button" onClick={() => onOpenConversation(c.id)}><b>{c.title}</b><i>{convMeta(c, now)}</i></button>
            ))}
          </div>
        ) : null}
        <div className="aw-filter aw-history-filter" role="group" aria-label="Show in the history">
          {(["all", "messages", "agents"] as const).map((k) => <button key={k} type="button" aria-pressed={show === k} onClick={() => setShow(k)}>{k === "all" ? "Everything" : k === "messages" ? "Messages" : "Drafts & agents"}</button>)}
        </div>
        <div className="aw-history-feed" ref={feed}>
          {error ? <p className="aw-error" role="alert">{error}</p> : !data ? <p className="aw-empty">Loading…</p> : !groups.length ? <p className="aw-empty">Nothing here yet.</p> : groups.map((g) => (
            <section key={g.day} aria-label={g.day}>
              <h3>{g.day}</h3>
              {g.items.map((it) => {
                if (it.type === "event") return (
                  <div key={it.id} className="aw-h-event"><AgentMark agent={it.agent ?? "you"} size={16} /><span><b style={{ color: agentColor(it.agent ?? "you") }}>{name(it.agent ?? "you")}</b> {it.text}</span><time dateTime={it.at}>{stamp(it.at, now)}</time></div>
                );
                if (it.type === "note") return <div key={it.id} className="aw-h-note"><span>{it.text}</span><time dateTime={it.at}>{stamp(it.at, now)}</time></div>;
                if (it.type === "draft") return (
                  <div key={it.id} className={`aw-h-draft is-${it.status}`} style={{ ["--agent" as string]: agentColor(it.agent ?? "dots") }}>
                    <div className="aw-h-draft-top"><AgentMark agent={it.agent ?? "dots"} size={16} /><span><b>{name(it.agent ?? "")}</b> drafted · {it.label}{it.why ? ` · ${it.why}` : ""}</span><i>{DRAFT_STATE[it.status ?? "pending"]}</i></div>
                    {it.subject ? <div className="aw-subject">Subject <b>{it.subject}</b></div> : null}
                    <p>{it.text}</p>
                    <div className="aw-h-draft-foot"><time dateTime={it.at}>{stamp(it.at, now)}</time>{it.status === "pending" && it.draftId ? <button type="button" className="aw-ghost" onClick={() => onShowDraft(it.draftId!)}>Show the card</button> : null}</div>
                  </div>
                );
                return (
                  <div key={it.id} className={`aw-msg is-${it.type}`}>
                    <p>{it.text}</p>
                    <span>{it.type === "you" ? "You" : p ? firstName(p) : "Them"}{it.label ? ` · ${it.label}` : ""} · {stamp(it.at, now)}</span>
                  </div>
                );
              })}
            </section>
          ))}
        </div>
      </div>
    </dialog>
  );
}

/** Seconds left until `until`, ticking every second while it is in the future. */
function useSecondsLeft(until: string | null) {
  const [now, setNow] = useState(() => Date.now());
  const end = until ? Date.parse(until) : NaN;
  useEffect(() => {
    if (!Number.isFinite(end) || end <= Date.now()) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [end]);
  return Number.isFinite(end) ? Math.max(0, Math.ceil((end - now) / 1000)) : 0;
}

function DraftCard({ d, now, editing, edit, busy, gmail, sendBy, onSendBy, onHistory, onEdit, onType, onDecide }: {
  d: WfDraft; now: Date; editing: boolean; edit?: { text: string; subject: string }; busy: boolean; gmail: WfBoard["gmail"] | undefined;
  sendBy: "atriveo" | "agent"; onSendBy: (s: "atriveo" | "agent") => void; onHistory: () => void;
  onEdit: () => void; onType: (e: { text: string; subject: string }) => void; onDecide: (action: "approve" | "skip" | "undo") => void;
}) {
  const open = d.status === "pending";
  const text = edit?.text ?? d.text, subject = edit?.subject ?? d.subject ?? "";
  const over = d.charLimit != null && text.length > d.charLimit;
  const left = useSecondsLeft(d.status === "approved" && d.sendBy === "atriveo" ? d.sendingUntil : null);
  const byAtriveo = d.channel === "gmail" && (open ? sendBy : d.sendBy) === "atriveo";
  const how = d.approvedVia === "chat" ? "Approved in chat" : "Approved";
  const result = d.status === "approved" ? (byAtriveo ? (left > 0 ? `${how} · Atriveo sends it from your Gmail in ${left} s` : `${how} · sending from your Gmail…`) : `${how} · ${name(d.agent)} sends exactly this on ${CHANNEL[d.channel]}`)
    : d.status === "sent" ? `Sent ${byAtriveo ? "from your Gmail" : `on ${CHANNEL[d.channel]}`} · ${stamp(d.sentAt, now)}` : d.status === "skipped" ? "Skipped · not sent" : d.status === "replaced" ? `${name(d.agent)} wrote a newer draft` : "";
  const canUndo = d.status === "skipped" || (d.status === "approved" && (!byAtriveo || left > 0));
  return (
    <article className={`aw-card is-${d.status}`} aria-label={`Draft for ${d.person.name}`} style={{ ["--agent" as string]: agentColor(d.agent) }}>
      <header className="aw-card-head">
        <button type="button" className="aw-who-btn" onClick={onHistory} title={`Everything with ${d.person.name}`}>
          <Avatar person={d.person} size={44} agent={d.agent} />
          <span className="aw-card-who"><b>{d.person.name}</b>{d.person.role ? <span>{d.person.role}</span> : null}</span>
        </button>
      </header>
      <div className="aw-chips">
        {d.kind === "first" ? <span className="aw-chip is-first">First message</span> : null}
        <span className={`aw-chip is-${d.channel}`}>{FORM[d.form]}</span><span className="aw-chip is-why">{d.why}</span>
      </div>
      {d.job ? (
        <a className="aw-job" href={d.job.url ?? undefined} target="_blank" rel="noreferrer" aria-label={`The job: ${d.job.title} at ${d.job.company}`}>
          <span className="aw-job-tile" aria-hidden="true">{d.job.company.slice(0, 1).toUpperCase()}</span>
          <span className="aw-job-text">
            <b>{d.job.title}</b>
            <span>{d.job.company}{d.job.appliedAt ? ` · Applied ${day(d.job.appliedAt)}` : ""}</span>
            <span className="aw-job-week" title={`People at ${d.job.company} written to in the last 7 days; at most ${d.job.companyWeek.limit}`}>{d.job.companyWeek.used} of {d.job.companyWeek.limit} people here this week</span>
          </span>
        </a>
      ) : null}
      <div className="aw-card-body">
        {d.thread.length ? d.thread.map((m, i) => (
          <div key={i} className={`aw-msg is-${m.from}`}>
            <p>{m.text}</p>
            <span>{m.from === "you" ? "You" : firstName(d.person)}{m.at ? ` · ${stamp(m.at, now)}` : ""}</span>
          </div>
        )) : d.kind === "first" ? null : <p className="aw-first">First message to {firstName(d.person)}</p>}
        <div className="aw-draft-label"><AgentMark agent={d.agent} size={18} /><span><b style={{ color: agentColor(d.agent) }}>{name(d.agent)}</b> drafted · {stamp(d.createdAt, now)}</span></div>
        <div className="aw-draft">
          {d.channel === "gmail" && (editing ? <label className="aw-subject-edit">Subject<input value={subject} onChange={(e) => onType({ text, subject: e.target.value })} /></label>
            : subject ? <div className="aw-subject">Subject <b>{subject}</b></div> : null)}
          {editing ? <textarea aria-label={`Edit the message to ${d.person.name}`} value={text} onChange={(e) => onType({ text: e.target.value, subject })} autoFocus />
            : <p className="aw-draft-text">{text}</p>}
          {d.charLimit != null ? <span className={`aw-count${over ? " is-over" : ""}`} aria-live="polite">{text.length} / {d.charLimit}{over ? " · too long for an invite note" : ""}</span> : null}
          {d.edited && !open ? <span className="aw-edited">{d.approvedVia === "chat" ? "Changed in chat" : "You edited this"}</span> : null}
          {d.attach ? <div className="aw-file"><span aria-hidden="true">PDF</span><b>{d.attach.label}</b></div> : null}
        </div>
      </div>
      <footer className="aw-card-foot">
        {open ? (
          <>
            {d.channel === "gmail" ? (
              <div className="aw-sendby" role="group" aria-label="Who sends it">
                <span>Sent by</span>
                <button type="button" aria-pressed={sendBy === "atriveo"} disabled={!gmail?.connected} title={gmail?.connected ? `From ${gmail.from}` : "Connect Gmail in Settings first"} onClick={() => onSendBy("atriveo")}>Atriveo</button>
                <button type="button" aria-pressed={sendBy === "agent"} onClick={() => onSendBy("agent")}>{name(d.agent)}</button>
              </div>
            ) : null}
            <button type="button" className="aw-approve" disabled={busy || !text.trim() || over} onClick={() => onDecide("approve")}>{busy ? "Saving…" : byAtriveo ? "Approve & send" : "Approve"}</button>
            <div className="aw-two">
              <button type="button" className="aw-ghost" disabled={busy} onClick={() => onDecide("skip")}>Skip</button>
              <button type="button" className="aw-ghost" disabled={busy} onClick={onEdit} aria-pressed={editing}>{editing ? "Done" : "Edit"}</button>
            </div>
          </>
        ) : (
          <>
            {d.approvedVia === "chat" && d.userWords && (d.status === "approved" || d.status === "sent") ? <div className="aw-chat-ok"><AgentMark agent={d.agent} size={16} /><span>You told {name(d.agent)}: <q>{d.userWords}</q></span></div> : null}
            <div className="aw-result" role="status"><span aria-hidden="true">{d.status === "skipped" || d.status === "replaced" ? "–" : "✓"}</span>{result}</div>
            {d.sendNote ? <p className="aw-send-note" role="alert">{d.sendNote}</p> : null}
            {canUndo ? <button type="button" className="aw-ghost" disabled={busy} onClick={() => onDecide("undo")}>Undo</button> : null}
          </>
        )}
      </footer>
    </article>
  );
}

/** A pop-up over the widgets. It scrolls inside; the page stays put. Esc, the × or a click outside closes it. */
function Popup({ label, className = "", onClose, children }: { label: string; className?: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current; if (d && !d.open) d.showModal(); }, []);
  return (
    <dialog ref={ref} className={`aw-pop ${className}`} aria-label={label} onClose={onClose} onClick={(e) => { if (e.target === ref.current) ref.current?.close(); }}>
      <div className="aw-pop-box">
        <button type="button" className="aw-history-close aw-pop-close" aria-label="Close" onClick={() => ref.current?.close()}>×</button>
        {children}
      </div>
    </dialog>
  );
}

/** A conversation's picture: the agent's mark for a chat with you, the person's photo for a thread. */
function ConvIcon({ c, size }: { c: WfConvRow; size: number }) {
  if (c.with === "user" || !c.people.length) return <AgentMark agent={c.agents[0] ?? "dots"} size={size} />;
  return <Avatar person={c.people[0]!} size={size} agent={c.agents[0]} />;
}

type ConvKind = "all" | "user" | "others";
const KIND_LABEL: Record<ConvKind, string> = { all: "All", user: "With you", others: "Gmail & LinkedIn" };

/** Saved conversations: search on the left, one conversation word for word in the middle, what it is linked to on the right. */
function ConversationDialog({ id, now, onClose, onPick, onPerson, onDraft, busy }: {
  id: string; now: Date; onClose: () => void; onPick: (id: string) => void; onPerson: (personId: string) => void;
  onDraft: (draftId: string, action: "approve" | "skip" | "edit") => Promise<void> | void; busy: Set<string>;
}) {
  const [q, setQ] = useState("");
  const [kind, setKind] = useState<ConvKind>("all");
  const [list, setList] = useState<WfConvRow[] | null>(null);
  const [conv, setConv] = useState<WfConversation | null>(null);
  const [error, setError] = useState("");
  const feed = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    const t = window.setTimeout(() => {
      listConversations({ q: q.trim() || undefined, with: kind === "all" ? undefined : kind })
        .then((r) => { if (live) setList(r.conversations); }).catch((e) => { if (live) setError(e instanceof Error ? e.message : "The conversations could not be loaded."); });
    }, q ? 250 : 0);
    return () => { live = false; window.clearTimeout(t); };
  }, [q, kind]);
  const reload = useCallback(() => loadConversation(id).then((r) => setConv(r.conversation)).catch((e) => setError(e instanceof Error ? e.message : "This conversation could not be loaded.")), [id]);
  useEffect(() => { void reload(); }, [reload]); // keyed by id in the page, so another conversation starts fresh
  useEffect(() => { const f = feed.current; if (f) f.scrollTop = f.scrollHeight; }, [conv]);

  const groups = (conv?.messages ?? []).reduce<{ day: string; items: WfConversation["messages"] }[]>((acc, m) => {
    const day = m.at ? dayGroup(m.at, now) : "", last = acc[acc.length - 1];
    if (last && (last.day === day || !day)) last.items.push(m); else acc.push({ day, items: [m] });
    return acc;
  }, []);
  const waitingDrafts = (conv?.links.drafts ?? []).filter((d) => d.status === "pending");
  const who = (m: WfConversation["messages"][number]) => (m.role === "user" ? "You" : m.role === "agent" ? name(m.agent ?? conv?.agents[0] ?? "agent") : m.from);
  return (
    <Popup label={conv ? conv.title : "Conversation"} className="aw-pop-conv" onClose={onClose}>
      <div className="aw-conv">
        <nav className="aw-conv-list" aria-label="Conversations">
          <h2>Conversations</h2>
          <label className="aw-search"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search people, jobs, words" aria-label="Search conversations" /></label>
          <div className="aw-filter" role="group" aria-label="Show conversations">
            {(["all", "user", "others"] as const).map((k) => <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)}>{KIND_LABEL[k]}</button>)}
          </div>
          <div className="aw-conv-rows">
            {list == null ? <p className="aw-empty">Loading…</p> : list.length ? list.map((c) => (
              <button key={c.id} type="button" className={`aw-conv-row${c.id === id ? " is-on" : ""}`} aria-current={c.id === id ? "true" : undefined} onClick={() => onPick(c.id)}>
                <b>{c.title}</b><i>{convMeta(c, now)}</i>
              </button>
            )) : <p className="aw-empty">Nothing matches.</p>}
          </div>
        </nav>

        <section className="aw-conv-read" aria-label="The conversation">
          {error ? <p className="aw-error" role="alert">{error}</p> : null}
          {!conv ? <p className="aw-empty">Loading…</p> : (
            <>
              <header className="aw-conv-head">
                <div className="aw-chips-row">
                  <span className={`aw-chip is-${conv.channel === "gmail" ? "gmail" : "linkedin"}`}>{conv.with === "user" ? "Chat with you" : `${CONV_CHANNEL[conv.channel]} thread`}</span>
                  {conv.agents.map((a) => <span key={a} className="aw-chip" style={{ background: "var(--accent-bg)", color: agentColor(a) }}>Saved by {name(a)}</span>)}
                </div>
                <h2>{conv.title}</h2>
                <p className="aw-summary"><b>Summary</b> · {conv.summary}</p>
              </header>
              <div className="aw-conv-feed" ref={feed}>
                {conv.earlier ? <p className="aw-first">{conv.earlier} earlier messages are kept but not shown</p> : null}
                {groups.map((g, gi) => (
                  <section key={gi} aria-label={g.day || "Messages"}>
                    {g.day ? <h3>{g.day}</h3> : null}
                    {g.items.map((m) => (
                      <div key={m.i} className={`aw-msg is-${m.role === "user" ? "you" : "them"}${m.role === "agent" ? " is-agent" : ""}`} style={m.role === "agent" ? { ["--agent" as string]: agentColor(m.agent ?? "dots") } : undefined}>
                        <p>{m.text}</p>
                        <span>{who(m)}{m.at ? ` · ${stamp(m.at, now)}` : ""}</span>
                      </div>
                    ))}
                  </section>
                ))}
                {waitingDrafts.map((d) => (
                  <div key={d.id} className="aw-h-draft is-pending aw-conv-draft" style={{ ["--agent" as string]: agentColor(d.agent) }}>
                    <div className="aw-h-draft-top"><AgentMark agent={d.agent} size={16} /><span><b>{name(d.agent)}</b> drafted · {d.why}</span><i>Waiting for you</i></div>
                    {d.subject ? <div className="aw-subject">Subject <b>{d.subject}</b></div> : null}
                    <p>{d.text}</p>
                    <div className="aw-h-draft-foot">
                      <time dateTime={d.createdAt}>{stamp(d.createdAt, now)}</time>
                      <span className="aw-conv-draft-actions">
                        <button type="button" className="aw-approve" disabled={busy.has(d.id)} onClick={async () => { await onDraft(d.id, "approve"); void reload(); }}>{busy.has(d.id) ? "Saving…" : "Approve"}</button>
                        <button type="button" className="aw-ghost" disabled={busy.has(d.id)} onClick={() => onDraft(d.id, "edit")}>Edit</button>
                        <button type="button" className="aw-ghost" disabled={busy.has(d.id)} onClick={async () => { await onDraft(d.id, "skip"); void reload(); }}>Skip</button>
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </section>

        <aside className="aw-conv-side" aria-label="Linked to">
          {conv ? (
            <>
              <h4>Linked to</h4>
              {conv.links.people.map((p) => (
                <button key={p.id} type="button" className="aw-link-person" onClick={() => onPerson(p.id)} title={`Everything with ${p.name}`}>
                  <Avatar person={p} size={36} /><span><b>{p.name}</b>{p.role ? <i>{p.role}</i> : null}</span>
                </button>
              ))}
              {conv.links.jobs.map((j) => (
                <a key={j.url} className="aw-link-job" href={j.url} target="_blank" rel="noreferrer"><b>{j.title ?? "A job"}</b><i>{j.company ?? new URL(j.url).hostname}</i><span>Open the posting ↗</span></a>
              ))}
              {conv.links.companies.length || conv.links.resumes.length || conv.links.drafts.length ? (
                <div className="aw-link-chips">
                  {conv.links.companies.map((c) => <span key={c}>{c}</span>)}
                  {conv.links.resumes.map((r) => <span key={r.label}>{r.label}</span>)}
                  {conv.links.drafts.length ? <span className={waitingDrafts.length ? "is-wait" : ""}>{waitingDrafts.length ? `${waitingDrafts.length} draft${waitingDrafts.length === 1 ? "" : "s"} waiting` : `${conv.links.drafts.length} draft${conv.links.drafts.length === 1 ? "" : "s"}`}</span> : null}
                </div>
              ) : null}
              {!conv.links.people.length && !conv.links.jobs.length && !conv.links.companies.length ? <p className="aw-empty">Not linked to anyone or any job yet.</p> : null}
              {conv.also.length ? (
                <>
                  <h4>Also about {conv.links.people.length === 1 ? firstName(conv.links.people[0]!) : "them"}</h4>
                  {conv.also.map((c) => <button key={c.id} type="button" className="aw-conv-row" onClick={() => onPick(c.id)}><b>{c.title}</b><i>{convMeta(c, now)}</i></button>)}
                </>
              ) : null}
              <p className="aw-conv-facts">{conv.messageCount} {conv.messageCount === 1 ? "message" : "messages"}, word for word{conv.startedAt ? ` · started ${stamp(conv.startedAt, now)}` : ""} · last {stamp(conv.lastAt, now)}</p>
            </>
          ) : null}
        </aside>
      </div>
    </Popup>
  );
}

type PicksTab = "batch" | "today" | "history";
const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });
const decidedWords = (l: WfPickList) => l.status === "approved" ? (l.approvedVia === "chat" ? `Approved in ${name(l.agent)}'s chat` : "Approved") : l.status === "skipped" ? "You said no" : "Waiting for you";

/** One picked job as a card: logo, company and title, fit, the agent's reason, and what you can do with it now. */
function PickCard({ x, agent, mode, on, now, onToggle, onOpen }: {
  x: WfPickItem; agent: string; mode: "review" | "approved"; on: boolean; now: Date; onToggle?: () => void; onOpen?: () => void;
}) {
  const href = !x.applied && !x.removed && on ? matchingHref(x) : null;
  return (
    <article className={`aw-pc ${x.applied ? "is-applied" : ""} ${on ? "" : "is-off"}`} aria-label={`${x.company}, ${x.title}`}>
      <div className="aw-pc-head">
        <CompanyLogo company={x.company} size="md" />
        <span className="aw-pc-id"><b>{x.company}</b><span>{x.title}</span></span>
        {x.score != null ? <span className="aw-pc-fit" title="Bank fit">{x.score}</span> : null}
      </div>
      <p className="aw-pc-why" style={{ "--agent": agentColor(agent) } as CSSProperties}>{x.why}</p>
      <p className="aw-pc-meta">{[x.stage, x.location].filter(Boolean).join(" · ")}</p>
      <div className="aw-pc-foot">
        {x.applied ? <span className="aw-pc-done">✓ Applied{x.appliedAt ? ` · ${stamp(x.appliedAt, now)}` : ""}</span>
          : mode === "review" && !on ? <span className="aw-pc-left"><span className="aw-pc-muted">Left out</span><button type="button" className="aw-pc-leave" onClick={onToggle}>Put back</button></span>
          : x.removed ? <span className="aw-pc-muted">You left it out</span>
          : href ? <span className="aw-pc-left"><Link to={href} target="_blank" rel="noopener" className="aw-pc-apply" onClick={onOpen}>Open in Matching ↗</Link>{mode === "review" ? <button type="button" className="aw-pc-leave" onClick={onToggle}>Leave out</button> : null}</span>
          : <span className="aw-pc-muted">No posting link</span>}
        {x.url ? <a className="aw-pc-posting" href={x.url} target="_blank" rel="noreferrer" aria-label={`${x.company} posting`}>Posting ↗</a> : null}
      </div>
    </article>
  );
}

/**
 * Opens each job in its own Matching tab, to apply one after another. A browser lets one click open only one tab unless
 * pop-ups are allowed for this site, so when it blocked some, it says how to allow them; then the same click opens all.
 */
function OpenTabs({ items, className = "aw-next", onOpened }: { items: { url: string | null }[]; className?: string; onOpened?: () => void }) {
  const [blocked, setBlocked] = useState(0);
  const hrefs = items.map(matchingHref).filter((h): h is string => Boolean(h));
  if (!hrefs.length) return null;
  const go = () => {
    let b = 0;
    for (const h of hrefs) { const w = window.open(h, "_blank"); if (w) w.opener = null; else b += 1; }
    setBlocked(b);
    onOpened?.();
  };
  return (
    <span className="aw-tabs-open">
      <button type="button" className={className} onClick={go}>{hrefs.length === 1 ? "Open in Matching ↗" : `Open all ${hrefs.length} in Matching ↗`}</button>
      {blocked ? <span className="aw-tabs-note" role="status">Your browser blocked {blocked} of {hrefs.length} tabs. Allow pop-ups for this site (the blocked pop-up icon at the right of the address bar → Always allow), then press it again.</span> : null}
    </span>
  );
}

/** A compact row for Today and History: logo, company and title, and applied or a link to apply. */
function PickLine({ x, live }: { x: WfPickItem; live: boolean }) {
  const href = live && !x.applied && !x.removed ? matchingHref(x) : null;
  const inner = <>
    <CompanyLogo company={x.company} size="sm" />
    <span className="aw-pl-id"><b>{x.company}</b><span>{x.title}</span></span>
    <span className={`aw-pl-state ${x.applied ? "is-done" : ""}`}>{x.applied ? `✓ Applied${x.appliedAt ? ` · ${fmtTime(x.appliedAt)}` : ""}` : x.removed ? "Left out" : href ? "Open ↗" : "Not applied"}</span>
  </>;
  return href ? <Link to={href} target="_blank" rel="noopener" className="aw-pl is-link" title={x.why}>{inner}</Link> : <div className={`aw-pl ${x.applied ? "is-applied" : ""}`} title={x.why}>{inner}</div>;
}

/**
 * Picks (docs/agent-workflow.md#todays-picks): Dots or Muse pick about 10 jobs every 3 hours. Batch is the one waiting
 * (tick off what you don't want, then Approve) or the latest approved, as cards that open Matching to apply. Today is
 * every batch of today; History the last 14 days, with what you applied to. Applied jobs are done: greyed, a green tick.
 */
function PicksDialog({ picks, now, busy, onClose, onDecide }: {
  picks: WfPicks; now: Date; busy: boolean; onClose: () => void; onDecide: (list: WfPickList, action: "approve" | "skip" | "undo", drop: string[], keepOpen?: boolean) => void;
}) {
  const list = picks.pending ?? picks.approved.at(-1) ?? null;
  const [tab, setTab] = useState<PicksTab>("batch");
  const [drop, setDrop] = useState<Set<string>>(() => new Set());
  const [history, setHistory] = useState<WfPicksDay[] | null>(null);
  const [historyError, setHistoryError] = useState("");
  useEffect(() => { loadPicksHistory().then((r) => setHistory(r.history), (e) => setHistoryError(e instanceof Error ? e.message : "Couldn't load the history.")); }, []);
  const open = list?.status === "pending";
  const toggle = (id: string) => setDrop((d) => { const n = new Set(d); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  // Opening a waiting batch's jobs in Matching approves it (Dec 11: open, not approve), without the ones left out.
  const openWaiting = () => { if (list && open) onDecide(list, "approve", [...drop], true); };
  const ordered = list ? [...list.picks].sort((a, b) => Number(!!a.applied) - Number(!!b.applied)) : [];
  const appliedToday = picks.today.filter((p) => p.applied).length;
  const todayLists = history?.find((d) => d.day === picks.day)?.lists ?? [];
  const pastDays = (history ?? []).filter((d) => d.day !== picks.day);
  const next = picks.batch?.nextAt && !picks.batch.due ? fmtTime(picks.batch.nextAt) : null;
  return (
    <Popup label="Picks" className="aw-pop-picks" onClose={onClose}>
      <div className="aw-pk-pop">
        <header className="aw-pk-top">
          <div className="aw-pk-title">
            <h2>Picks</h2>
            <p>{appliedToday} of {picks.goal} applied today{next ? ` · next batch around ${next}` : picks.batch ? " · a new batch is due" : ""}</p>
          </div>
          <div className="aw-pk-tabs" role="tablist" aria-label="Picks">
            {(["batch", "today", "history"] as PicksTab[]).map((t) => (
              <button key={t} type="button" role="tab" aria-selected={tab === t} className={tab === t ? "is-on" : ""} onClick={() => setTab(t)}>
                {t === "batch" ? (open ? `Waiting · ${list!.picks.length}` : "Latest batch") : t === "today" ? `Today · ${picks.today.length}` : "History"}
              </button>
            ))}
          </div>
        </header>

        {tab === "batch" ? (list ? <>
          <div className="aw-pk-bar">
            <AgentMark agent={list.agent} size={22} />
            <div className="aw-pk-bar-text">
              <b>{name(list.agent)} picked {list.picks.length}{list.skips.length ? ` · suggests skipping ${list.skips.length}` : ""}</b>
              <span>{stamp(list.createdAt, now)}{list.note ? ` · “${list.note}”` : ""}{open ? " · opening a job approves the batch" : ""}</span>
            </div>
            <div className="aw-pk-actions">
              {open ? <>
                <button type="button" className="aw-ghost" disabled={busy} onClick={() => onDecide(list, "skip", [])}>Not now</button>
                <OpenTabs items={list.picks.filter((x) => !drop.has(x.id) && !x.applied)} className="aw-approve" onOpened={openWaiting} />
              </> : <>
                {list.status === "approved" ? <OpenTabs items={list.picks.filter((x) => !x.applied && !x.removed)} /> : null}
                <span className="aw-picks-state">{decidedWords(list)}{list.userWords ? `: “${list.userWords}”` : ""}{list.decidedAt ? ` · ${stamp(list.decidedAt, now)}` : ""}</span>
                <button type="button" className="aw-ghost" disabled={busy || list.day !== picks.day} onClick={() => onDecide(list, "undo", [])}>Undo</button>
              </>}
            </div>
          </div>
          <div className="aw-pk-scroll">
            <div className="aw-pk-grid">
              {ordered.map((x) => <PickCard key={x.id} x={x} agent={list.agent} mode={open ? "review" : "approved"} on={open ? !drop.has(x.id) : !x.removed} now={now} onToggle={() => toggle(x.id)} onOpen={openWaiting} />)}
            </div>
            {list.skips.length ? (
              <details className="aw-pk-skips">
                <summary>Hide on Today · {list.skips.length} <span>Approved skips only move behind “Skipped by {name(list.agent)}” on Today. Nothing is discarded.</span></summary>
                <ul>{list.skips.map((x) => (
                  <li key={x.id} className={(open ? drop.has(x.id) : x.removed) ? "is-off" : ""}>
                    {open ? <input type="checkbox" checked={!drop.has(x.id)} onChange={() => toggle(x.id)} aria-label={`Hide ${x.company}, ${x.title}`} /> : null}
                    <b>{x.company}</b><span>{x.title}</span><em>{x.why}</em>
                  </li>
                ))}</ul>
              </details>
            ) : null}
          </div>
        </> : (
          <div className="aw-done"><div className="aw-done-check" aria-hidden="true">✓</div><b>No picks yet</b><p>Dots and Muse pick about 10 jobs every 3 hours. You approve a batch here or in their chat; each job then opens in Matching to apply.</p></div>
        )) : null}

        {tab === "today" ? (
          <div className="aw-pk-scroll">
            {history == null ? <p className="aw-empty">{historyError || "Loading…"}</p> : todayLists.length ? todayLists.map((l) => (
              <section key={l.id} className="aw-pk-day">
                <h3><AgentMark agent={l.agent} size={16} /> {fmtTime(l.createdAt)} · {name(l.agent)} · {l.picks.length} picks <span className={`aw-pk-chip is-${l.status}`}>{decidedWords(l)}</span>{l.status === "approved" ? <span className="aw-pk-count">{l.picks.filter((p) => p.applied).length} applied</span> : null}</h3>
                <div className="aw-pl-list">{[...l.picks].sort((a, b) => Number(!!a.applied) - Number(!!b.applied)).map((x) => <PickLine key={x.id} x={x} live={l.status === "approved"} />)}</div>
                {l.status === "approved" ? <OpenTabs items={l.picks.filter((x) => !x.applied && !x.removed)} className="aw-ghost" /> : null}
              </section>
            )) : <p className="aw-empty">No batches today yet.</p>}
          </div>
        ) : null}

        {tab === "history" ? (
          <div className="aw-pk-scroll">
            {history == null ? <p className="aw-empty">{historyError || "Loading…"}</p> : pastDays.length ? pastDays.map((d) => (
              <details key={d.day} className="aw-pk-hday">
                <summary>
                  <b>{day(`${d.day}T12:00:00-05:00`)}</b>
                  <span className="aw-pk-meter" aria-hidden="true"><i style={{ width: `${d.picked ? Math.round((d.applied / d.picked) * 100) : 0}%` }} /></span>
                  <span>{d.applied} of {d.picked} applied · {d.lists.length} {d.lists.length === 1 ? "batch" : "batches"}</span>
                </summary>
                {d.lists.map((l) => (
                  <section key={l.id} className="aw-pk-day">
                    <h3><AgentMark agent={l.agent} size={16} /> {fmtTime(l.createdAt)} · {name(l.agent)} <span className={`aw-pk-chip is-${l.status}`}>{decidedWords(l)}</span></h3>
                    <div className="aw-pl-list">{l.picks.map((x) => <PickLine key={x.id} x={x} live={false} />)}</div>
                  </section>
                ))}
              </details>
            )) : <p className="aw-empty">Nothing before today yet. The last 14 days show here.</p>}
          </div>
        ) : null}
      </div>
    </Popup>
  );
}

type JobPeopleTab = "all" | "missing" | "linked";
const DRAFT_CHIP = { pending: "Draft waiting", approved: "Approved", sent: "Messaged" } as const;
/** Where a job came from: picked by an agent, applied to, or both, with dates. */
const jobLine = (j: WfJobWithPeople, now: Date) => [j.picked ? `Picked by ${name(j.picked.agent)} · ${stamp(j.picked.at, now)}` : "", j.appliedAt ? `Applied ${stamp(j.appliedAt, now)}` : ""].filter(Boolean).join(" · ");

/**
 * People for your jobs, all of them (scripts/agent-job-people.mjs): one card per recent pick or application, with the people
 * Dots and Muse linked to it (photo, who they are for this job, LinkedIn). Remove takes someone off a job for good (Undo for a day).
 */
function JobPeopleDialog({ data, focus, now, busy, onClose, onDecide, onPerson, onDraft }: {
  data: WfJobPeople; focus: string | null; now: Date; busy: Set<string>; onClose: () => void;
  onDecide: (linkId: string, action: "remove" | "undo") => void; onPerson: (id: string) => void; onDraft: (id: string) => void;
}) {
  const live = (j: WfJobWithPeople) => j.people.filter((x) => !x.removed).length;
  const [tab, setTab] = useState<JobPeopleTab>(() => (focus ? "all" : data.jobs.some((j) => !live(j)) ? "missing" : "all"));
  const counts = { all: data.jobs.length, missing: data.jobs.filter((j) => !live(j)).length, linked: data.jobs.filter((j) => live(j)).length };
  const jobs = data.jobs.filter((j) => tab === "all" || (tab === "missing" ? !live(j) : live(j)));
  useEffect(() => { if (focus) document.getElementById(`jp-${focus}`)?.scrollIntoView({ block: "center" }); }, [focus]);
  return (
    <Popup label="People for your jobs" className="aw-pop-picks" onClose={onClose}>
      <div className="aw-pk-pop">
        <header className="aw-pk-top">
          <div className="aw-pk-title"><h2>People for your jobs</h2><p>{data.people} {data.people === 1 ? "person" : "people"} linked to {data.withPeople} of {data.jobs.length} jobs · picks from the last {data.pickDays} days, applications from the last {data.appliedDays}</p></div>
          <div className="aw-pk-tabs" role="group" aria-label="Show jobs">
            {(["all", "missing", "linked"] as const).map((k) => <button key={k} type="button" className={tab === k ? "is-on" : ""} aria-pressed={tab === k} onClick={() => setTab(k)}>{k === "all" ? "All" : k === "missing" ? "Nobody yet" : "With people"} {counts[k]}</button>)}
          </div>
        </header>
        <div className="aw-pk-scroll">
          {jobs.length ? (
            <div className="aw-pk-grid">
              {jobs.map((j) => (
                <article key={j.id} id={`jp-${j.id}`} className={`aw-pc aw-jp-card${focus === j.id ? " is-focus" : ""}`}>
                  <div className="aw-pc-head">
                    <CompanyLogo company={j.company} size="md" />
                    <span className="aw-pc-id"><b title={j.title}>{j.title}</b><span>{j.company}</span></span>
                    <span className="aw-jp-count" title={`${live(j)} of ${data.perJob} people`}>{live(j)}/{data.perJob}</span>
                  </div>
                  <p className="aw-pc-meta">{jobLine(j, now)}</p>
                  {j.people.length ? (
                    <ul className="aw-jp-people">
                      {j.people.map((x) => (
                        <li key={x.linkId} className={x.removed ? "is-removed" : ""}>
                          <button type="button" className="aw-jp-who" onClick={() => onPerson(x.person.id)} title={`Everything with ${x.person.name}`}>
                            <Avatar person={x.person} size={34} agent={x.agent} />
                            <span className="aw-jp-id"><b>{x.person.name}</b><span>{x.person.role}</span></span>
                          </button>
                          <p className="aw-jp-why">{x.why}<span> · {name(x.agent)} · {stamp(x.at, now)}</span></p>
                          <div className="aw-jp-acts">
                            {x.removed ? <>
                              <span className="aw-pc-muted">Removed</span>
                              <button type="button" className="aw-ghost" disabled={busy.has(x.linkId)} onClick={() => onDecide(x.linkId, "undo")}>Undo</button>
                            </> : <>
                              {x.linkedin ? <a className="aw-jp-link" href={x.linkedin} target="_blank" rel="noopener noreferrer">LinkedIn ↗</a> : x.email ? <a className="aw-jp-link" href={`mailto:${x.email}`}>Email</a> : null}
                              {x.draft ? <button type="button" className={`aw-jp-chip is-${x.draft.status}`} onClick={() => onDraft(x.draft!.id)} title={stamp(x.draft.at, now)}>{DRAFT_CHIP[x.draft.status]}</button> : null}
                              <button type="button" className="aw-jp-remove" aria-label={`Take ${x.person.name} off this job`} title="Take off this job (agents won't link them to it again)" disabled={busy.has(x.linkId)} onClick={() => onDecide(x.linkId, "remove")}>×</button>
                            </>}
                          </div>
                        </li>
                      ))}
                    </ul>
                  ) : <p className="aw-jp-empty">Nobody yet. Dots and Muse look for the recruiter, the hiring manager and the team on the posting and LinkedIn.</p>}
                  <div className="aw-pc-foot">
                    {j.url ? <a className="aw-pc-posting" href={j.url} target="_blank" rel="noopener noreferrer">Posting ↗</a> : <span />}
                    {j.picked?.why ? <span className="aw-pc-muted aw-jp-pickwhy" title={j.picked.why}>{j.picked.why}</span> : null}
                  </div>
                </article>
              ))}
            </div>
          ) : <div className="aw-done"><div className="aw-done-check" aria-hidden="true">✓</div><b>{tab === "missing" ? "Every job has someone" : "No jobs here"}</b><p>Approved picks and the jobs you apply to show up here. Dots and Muse link the people behind each one.</p></div>}
        </div>
      </div>
    </Popup>
  );
}

/**
 * The widgets on the Agents page, in order. To add one later (today's jobs, loops, the resume bank): add its id here
 * with a title, its width in columns of the 12-column grid (`cols`) and `tall` to span two rows, and its inside to `widget`
 * in the page. A row should add up to 12. Rows share the screen's height; past what fits, the widgets scroll inside the
 * page instead of squeezing. Below 1180 px wide every widget is half the width, below 900 px the full width.
 */
/**
 * The pieces every box is built from (the Picks box's look, Dec 10): a line with a thin bar saying where you stand, one amber
 * card for what waits on you (it opens where you decide), then compact rows with a picture, a name over one line, and one action.
 */
function WSum({ pct, children }: { pct?: number | null; children: ReactNode }) {
  return (
    <div className="aw-pk-goal">
      {pct != null ? <span className="aw-pk-meter" aria-hidden="true"><i style={{ width: `${Math.max(0, Math.min(100, Math.round(pct)))}%` }} /></span> : null}
      <span className="aw-pk-goal-text">{children}</span>
    </div>
  );
}
function WWait({ lead, title, sub, faces, onClick, children }: { lead: ReactNode; title: ReactNode; sub: ReactNode; faces?: ReactNode[]; onClick?: () => void; children?: ReactNode }) {
  const end = children ?? (faces?.length ? <span className="aw-pk-logos" aria-hidden="true">{faces.slice(0, 4)}{faces.length > 4 ? <i>+{faces.length - 4}</i> : null}</span> : null);
  const body = <>{lead}<span className="aw-pk-wait-text"><b>{title}</b><span>{sub}</span></span>{end}</>;
  return onClick ? <button type="button" className="aw-pk-wait" onClick={onClick}>{body}</button> : <div className={`aw-pk-wait is-static${children ? " has-acts" : ""}`}>{body}</div>;
}
function WLine({ lead, title, sub, meta, act, to, onClick, tip, wrap }: {
  lead: ReactNode; title: ReactNode; sub?: ReactNode; meta?: ReactNode; act?: string; to?: string; onClick?: () => void; tip?: string; wrap?: boolean;
}) {
  const inner = <>{lead}<span className="aw-pl-id"><b>{title}</b>{sub ? <span>{sub}</span> : null}</span>{meta != null ? <span className="aw-pl-meta">{meta}</span> : <span />}{act ? <span className="aw-pl-state">{act}</span> : <span />}</>;
  const cls = `aw-pl is-stack${to || onClick ? " is-link" : ""}${wrap ? " is-wrap" : ""}`;
  if (to) return <Link to={to} className={cls} title={tip}>{inner}</Link>;
  if (onClick) return <button type="button" className={`${cls} aw-pl-btn`} onClick={onClick} title={tip}>{inner}</button>;
  return <div className={cls} title={tip}>{inner}</div>;
}
function Marks({ agents }: { agents: string[] }) {
  return <span className="aw-marks">{agents.map((a) => <AgentMark key={a} agent={a} size={20} />)}</span>;
}

type WidgetId = "turn" | "picks" | "loops" | "bank" | "activity" | "conversations" | "waiting" | "people" | "jobPeople";
const WIDGETS: { id: WidgetId; title: string; cols: number; tall?: boolean }[] = [
  { id: "turn", title: "Your turn", cols: 6 },
  { id: "picks", title: "Picks", cols: 3 },
  { id: "loops", title: "Loops", cols: 3 },
  { id: "bank", title: "Resume bank", cols: 6 },
  { id: "conversations", title: "Conversations", cols: 3 },
  { id: "activity", title: "Activity", cols: 3, tall: true },
  { id: "jobPeople", title: "People for your jobs", cols: 3 },
  { id: "waiting", title: "Waiting on them", cols: 3 },
  { id: "people", title: "People this week", cols: 3 },
];

/** How long a loop has waited: "3 h", "2 d". */
const waited = (iso: string, now: Date) => { const h = Math.max(0, (+now - Date.parse(iso)) / 3_600_000); return h < 1 ? "under 1 h" : h < 48 ? `${Math.round(h)} h` : `${Math.round(h / 24)} d`; };
const loopTitle = (c: Loop) => c.view?.summary ?? c.tasks.find((t) => !t.done)?.title ?? (c.text ?? "A loop").slice(0, 80);

export default function AgentWorkflowPage({ header }: { header: ReactNode }) {
  const [board, setBoard] = useState<WfBoard | null>(null);
  const [error, setError] = useState("");
  const [order, setOrder] = useState<string[]>([]);   // the drafts shown this visit, in place even after you decide
  const [page, setPage] = useState(0);
  const [editing, setEditing] = useState<string | null>(null);
  const [edits, setEdits] = useState<Record<string, { text: string; subject: string }>>({});
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState("all");
  const [kind, setKind] = useState<"all" | "first" | "reply">("all");
  const [senders, setSenders] = useState<Record<string, "atriveo" | "agent">>({});
  const [historyId, setHistoryId] = useState<string | null>(null);
  const [convId, setConvId] = useState<string | null>(null);
  const [turnOpen, setTurnOpen] = useState(false);
  const [picksOpen, setPicksOpen] = useState(false);
  const [bankOpen, setBankOpen] = useState(false);
  const [jobPeopleOpen, setJobPeopleOpen] = useState<{ focus: string | null } | null>(null);
  const [convKind, setConvKind] = useState<ConvKind>("all");
  const [now, setNow] = useState(() => new Date());
  const first = useRef(true);
  const navigate = useNavigate();
  // Loops come from the Loops API (your sign-in), apart from the board, so one never waits on the other.
  const [loops, setLoops] = useState<{ open: Loop[]; review: Loop[] } | null>(null);
  const [loopBusy, setLoopBusy] = useState<string | null>(null);
  const [loopError, setLoopError] = useState("");
  const loadLoops = useCallback(async () => {
    try {
      const [open, review] = await Promise.all([listLoops({ section: "NEEDS_ACTION" }), listLoops({ section: "NEEDS_REVIEW" })]);
      setLoops({ open: open.captures, review: review.captures }); setLoopError("");
    } catch (e) { setLoopError(e instanceof Error ? e.message : "Loops could not be reached."); setLoops((l) => l ?? { open: [], review: [] }); }
  }, []);
  useEffect(() => { void loadLoops(); const t = window.setInterval(() => { if (document.visibilityState === "visible") void loadLoops(); }, 60_000); return () => window.clearInterval(t); }, [loadLoops]);
  // An agent's "looks done" answered here: Done finishes the loop (or that task), Not yet clears the suggestion.
  const answerLoop = async (c: Loop, yes: boolean) => {
    setLoopBusy(c.id); setLoopError("");
    try { await (yes ? loopDone(c.id, c.proposedDone?.taskId ?? undefined) : loopNotDone(c.id)); await loadLoops(); void load(); }
    catch (e) { setLoopError(e instanceof Error ? e.message : "That didn't work. Try again."); }
    finally { setLoopBusy(null); }
  };

  const load = useCallback(async () => {
    try {
      const b = await loadBoard();
      setBoard(b); setError(""); setNow(new Date());
      setOrder((cur) => {
        const known = new Set(b.drafts.map((d) => d.id));
        const kept = cur.filter((id) => known.has(id) && b.drafts.find((d) => d.id === id)!.status !== "replaced");
        const fresh = b.drafts.filter((d) => d.status === "pending" && !kept.includes(d.id)).map((d) => d.id);
        // The first visit also shows what was decided in the last day when nothing waits, so the pop-up isn't blank.
        if (first.current && !kept.length && !fresh.length) return b.drafts.filter((d) => d.status !== "replaced").slice(-PER_PAGE).map((d) => d.id);
        return [...kept, ...fresh];
      });
      first.current = false;
    } catch (e) { setError(e instanceof Error ? e.message : "The agents page could not be loaded."); }
  }, []);
  useEffect(() => { void load(); const t = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, 30_000); return () => window.clearInterval(t); }, [load]);

  const byId = useMemo(() => new Map((board?.drafts ?? []).map((d) => [d.id, d])), [board]);
  const cards = order.map((id) => byId.get(id)).filter((d): d is WfDraft => Boolean(d) && (kind === "all" || d!.kind === kind));
  const pages = Math.max(1, Math.ceil(cards.length / PER_PAGE));
  const at = Math.min(page, pages - 1);
  const shown = cards.slice(at * PER_PAGE, at * PER_PAGE + PER_PAGE);
  const pendingAll = (board?.drafts ?? []).filter((d) => d.status === "pending");
  const kindCount = { all: pendingAll.length, first: pendingAll.filter((d) => d.kind === "first").length, reply: pendingAll.filter((d) => d.kind === "reply").length };
  // An approved email is sent by the agent (Dec 10), unless the card says Atriveo sends it from your Gmail.
  const senderOf = (d: WfDraft) => senders[d.id] ?? (d.channel === "gmail" && board?.gmail.connected ? d.sendBy : "agent");
  const openHere = shown.filter((d) => d.status === "pending");
  const nextOpen = cards.slice((at + 1) * PER_PAGE).concat(cards.slice(0, at * PER_PAGE)).filter((d) => d.status === "pending").length;

  const setStatus = (id: string, status: WfDraft["status"], extra: Partial<WfDraft> = {}) => setBoard((b) => b && { ...b, drafts: b.drafts.map((d) => (d.id === id ? { ...d, status, ...extra } : d)) });
  const run = async (d: WfDraft, action: "approve" | "skip" | "undo") => {
    setBusy((s) => new Set(s).add(d.id));
    try {
      const e = edits[d.id];
      const changed = action === "approve" && e ? { text: e.text, subject: d.channel === "gmail" ? e.subject : undefined } : {};
      const r = await decide(d.id, action, action === "approve" && d.channel === "gmail" ? { ...changed, sendBy: senderOf(d) } : changed);
      setStatus(d.id, r.status, action === "approve" && e && e.text.trim() !== d.text.trim() ? { text: e.text, edited: true, subject: e.subject || d.subject } : action === "undo" ? { edited: false } : {});
      if (action !== "undo") { setEditing((x) => (x === d.id ? null : x)); }
      setError("");
      // Activity and "Waiting on them" catch up with your tap.
      void load();
    } catch (err) { setError(err instanceof Error ? err.message : "That didn't save."); void load(); }
    finally { setBusy((s) => { const n = new Set(s); n.delete(d.id); return n; }); }
  };
  const approveAll = async () => { for (const d of openHere) await run(d, "approve"); };
  const runPicks = async (list: WfPickList, action: "approve" | "skip" | "undo", drop: string[], keepOpen = false) => {
    setBusy((s) => new Set(s).add(list.id));
    try { await decidePicks(list.id, action, drop); setError(""); if (action !== "undo" && !keepOpen) setPicksOpen(false); }
    catch (err) { setError(err instanceof Error ? err.message : "That didn't save."); }
    finally { setBusy((s) => { const n = new Set(s); n.delete(list.id); return n; }); void load(); }
  };
  const runJobPerson = async (linkId: string, action: "remove" | "undo") => {
    setBusy((s) => new Set(s).add(linkId));
    try { await decideJobPerson(linkId, action); setError(""); }
    catch (err) { setError(err instanceof Error ? err.message : "That didn't save."); }
    finally { setBusy((s) => { const n = new Set(s); n.delete(linkId); return n; }); void load(); }
  };
  const proposed = (loops?.open ?? []).filter((c) => c.proposedDone).sort((a, b) => Date.parse(b.proposedDone!.at) - Date.parse(a.proposedDone!.at));
  const openLoops = (loops?.open ?? []).filter((c) => !c.proposedDone).sort((a, b) => Date.parse(a.confirmedAt ?? a.createdAt) - Date.parse(b.confirmedAt ?? b.createdAt));
  const toConfirm = loops?.review ?? [];
  const bankWaiting = board?.bank?.pending ?? [];
  const bankDone = board?.bank?.decided ?? [];
  const picks = board?.picks;
  const pickedToday = picks?.today ?? [];
  const appliedToday = pickedToday.filter((p) => p.applied).length;
  // The box opens a waiting batch's jobs straight away (opening approves it), then approved picks not applied yet.
  const waiting = new Set((picks?.pending?.picks ?? []).filter((x) => !x.applied).map((x) => x.id));
  const toOpen = [...(picks?.pending?.picks ?? []).filter((x) => !x.applied), ...pickedToday.filter((x) => !x.applied && !waiting.has(x.id))];
  const openPending = () => { if (picks?.pending) void runPicks(picks.pending, "approve", [], true); };
  // Drafts you approved or skipped today (New York), for Your turn's "3 of 7 handled today".
  const jobPeople = board?.jobPeople;
  const jpLive = (j: WfJobWithPeople) => j.people.filter((x) => !x.removed);
  const jpMissing = (jobPeople?.jobs ?? []).filter((j) => !jpLive(j).length);
  const jpLinked = (jobPeople?.jobs ?? []).filter((j) => jpLive(j).length);
  const handledToday = (board?.drafts ?? []).filter((d) => d.status !== "pending" && d.status !== "replaced" && d.decidedAt && day(d.decidedAt) === day(now.toISOString())).length;

  /** The Your turn pop-up, opened at this draft's card. */
  const openDraft = (id: string | null) => {
    if (!id) return;
    setKind("all");
    let i = order.indexOf(id);
    if (i < 0 && byId.has(id)) { setOrder((o) => [...o, id]); i = order.length; }
    if (i >= 0) setPage(Math.floor(i / PER_PAGE));
    setTurnOpen(true);
  };
  /** A draft decided inside a conversation: the same tap as on its card; Edit opens its card. */
  const draftFromConversation = async (id: string, action: "approve" | "skip" | "edit") => {
    const d = byId.get(id);
    if (action === "edit" || !d) { setConvId(null); openDraft(id); if (d) { setEdits((e) => (e[id] ? e : { ...e, [id]: { text: d.text, subject: d.subject ?? "" } })); setEditing(id); } return; }
    await run(d, action);
  };

  const agents = board?.agents ?? [];
  const known = ["dots", "muse", ...agents.map((a) => a.agent).filter((a) => a !== "dots" && a !== "muse")];
  const activity = (board?.activity ?? []).filter((e) => filter === "all" || e.agent === filter);
  const filters = ["all", ...new Set([...known.filter((a) => (board?.activity ?? []).some((e) => e.agent === a)), ...((board?.activity ?? []).some((e) => e.agent === "you") ? ["you"] : [])])];
  const convRows = (board?.conversations.recent ?? []).filter((c) => convKind === "all" || c.with === convKind);
  const savingOf = (a: string) => board?.saving.find((s) => s.agent === a);
  const lede = board == null ? "" : [
    pendingAll.length ? `${count(pendingAll.length)} ${pendingAll.length === 1 ? "message waits" : "messages wait"} for your tap` : "Nothing waits for you",
    `${board.conversations.week} ${board.conversations.week === 1 ? "conversation" : "conversations"} saved this week`,
    stamp(now.toISOString(), now),
  ].join(" · ");

  // Each widget's inside, by id. The layout (WIDGETS, above) says which show, in what order and how wide.
  const widget: Record<WidgetId, ReactNode> = {
    turn: (
      <>
    <div className="aw-w-head">
      <h2>Your turn {pendingAll.length ? <span className="aw-w-count is-wait">{pendingAll.length} waiting</span> : null}</h2>
      <button type="button" className={pendingAll.length ? "aw-next" : "aw-ghost"} onClick={() => setTurnOpen(true)} disabled={!board}>{pendingAll.length ? "Review side by side" : "Open"}</button>
    </div>
    <div className="aw-w-body aw-pk-w">
      {board == null ? <p className="aw-empty">Loading…</p> : <>
        <WSum pct={(handledToday / Math.max(1, handledToday + pendingAll.length)) * 100}><b>{handledToday}</b> of {handledToday + pendingAll.length} handled today{pendingAll.length ? ` · ${[kindCount.first ? `${kindCount.first} first ${kindCount.first === 1 ? "message" : "messages"}` : "", kindCount.reply ? `${kindCount.reply} ${kindCount.reply === 1 ? "reply" : "replies"}` : ""].filter(Boolean).join(", ")}` : ""}</WSum>
        {pendingAll.length ? <>
          <WWait onClick={() => openDraft(pendingAll[0]!.id)} lead={<Marks agents={[...new Set(pendingAll.map((d) => d.agent))]} />}
            title={`${[...new Set(pendingAll.map((d) => name(d.agent)))].join(" and ")} drafted ${pendingAll.length}`}
            sub={<>{stamp(pendingAll[0]!.createdAt, now)} · waiting for you</>}
            faces={pendingAll.map((d) => <Avatar key={d.id} person={d.person} size={28} />)} />
          <div className="aw-wl">
            {pendingAll.map((d) => (
              <WLine key={d.id} onClick={() => openDraft(d.id)} tip={d.why} lead={<Avatar person={d.person} size={32} agent={d.agent} />}
                title={<>{d.person.name}<i className="aw-pl-tag">{d.kind === "first" ? "First message" : d.why}</i></>} sub={d.text} meta={FORM[d.form]} act="Review →" />
            ))}
          </div>
        </> : <div className="aw-pk-donebar is-static"><span className="aw-pk-tick" aria-hidden="true">✓</span>All caught up. New drafts from Dots and Muse show up here and on your phone; nothing is sent until you approve it.</div>}
      </>}
    </div>
      </>
    ),
    picks: (
      <>
    <div className="aw-w-head">
      <h2>Picks {picks?.pending ? <span className="aw-w-count is-wait">{picks.pending.picks.length} waiting</span> : null}</h2>
      <button type="button" className="aw-ghost" onClick={() => setPicksOpen(true)}>{picks?.pending ? "See all" : "All picks"}</button>
    </div>
    <div className="aw-w-body aw-pk-w">
      {board == null || !picks ? <p className="aw-empty">Loading…</p> : <>
        {/* Applied today against your goal, and when the next batch of 10 is due. */}
        <div className="aw-pk-goal">
          <span className="aw-pk-meter" aria-hidden="true"><i style={{ width: `${Math.min(100, Math.round((appliedToday / Math.max(1, picks.goal)) * 100))}%` }} /></span>
          <span className="aw-pk-goal-text"><b>{appliedToday}</b> of {picks.goal} applied today{picks.batch?.nextAt && !picks.batch.due ? <> · next batch {new Date(picks.batch.nextAt).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" })}</> : null}</span>
        </div>
        {picks.pending ? (
          <button type="button" className="aw-pk-wait" onClick={() => setPicksOpen(true)}>
            <AgentMark agent={picks.pending.agent} size={20} />
            <span className="aw-pk-wait-text"><b>{name(picks.pending.agent)} picked {picks.pending.picks.length}</b><span>{stamp(picks.pending.createdAt, now)} · open them to apply</span></span>
            <span className="aw-pk-logos" aria-hidden="true">{picks.pending.picks.slice(0, 4).map((x) => <CompanyLogo key={x.id} company={x.company} size="sm" />)}{picks.pending.picks.length > 4 ? <i>+{picks.pending.picks.length - 4}</i> : null}</span>
          </button>
        ) : null}
        {toOpen.length > 1 ? <OpenTabs items={toOpen} className="aw-next aw-tabs-wide" onOpened={openPending} /> : null}
        {toOpen.map((x) => {
          const href = matchingHref(x);
          const inner = <>
            <CompanyLogo company={x.company} size="sm" />
            <span className="aw-pl-id"><b>{x.company}</b><span>{x.title}</span></span>
            {x.score != null ? <span className="aw-pk-fit">{x.score}</span> : null}
            <span className="aw-pl-state">Open ↗</span>
          </>;
          return href ? <Link key={x.id} to={href} target="_blank" rel="noopener" className="aw-pl is-link is-stack" title={`Open in Matching · ${x.why}`} onClick={waiting.has(x.id) ? openPending : undefined}>{inner}</Link> : <div key={x.id} className="aw-pl is-stack" title={x.why}>{inner}</div>;
        })}
        {appliedToday ? <button type="button" className="aw-pk-donebar" onClick={() => setPicksOpen(true)}><span className="aw-pk-tick" aria-hidden="true">✓</span>{appliedToday} applied today</button> : null}
        {!picks.pending && !pickedToday.length ? <p className="aw-empty">No picks yet today. Dots and Muse pick about 10 jobs every 3 hours; open them in Matching to apply.</p> : null}
      </>}
    </div>
      </>
    ),
    loops: (
      <>
    <div className="aw-w-head">
      <h2>Loops {proposed.length ? <span className="aw-w-count is-wait">{proposed.length} {proposed.length === 1 ? "looks" : "look"} done</span> : loops ? <span className="aw-w-count">{loops.open.length} open</span> : null}</h2>
      <Link to="/loops" className="aw-ghost aw-link-btn">All loops</Link>
    </div>
    <div className="aw-w-body aw-pk-w">
      {loopError ? <p className="aw-empty aw-err" role="alert">{loopError}</p> : null}
      {loops == null ? <p className="aw-empty">Loading…</p> : <>
        <WSum pct={loops.open.length ? (proposed.length / loops.open.length) * 100 : null}><b>{loops.open.length}</b> open{proposed.length ? ` · ${proposed.length} ${proposed.length === 1 ? "looks" : "look"} done` : ""}{toConfirm.length ? ` · ${toConfirm.length} to confirm` : ""}</WSum>
        {proposed.map((c) => {
          const p = c.proposedDone!, task = p.taskId ? c.tasks.find((t) => t.id === p.taskId)?.title : null;
          return (
            <WWait key={c.id} lead={<AgentMark agent={p.agent} size={20} />} title={<Link to={`/loops?id=${encodeURIComponent(c.id)}`} className="aw-wait-link">{loopTitle(c)}</Link>}
              sub={<>{name(p.agent)} thinks {task ? <>“{task}” is</> : "it is"} done: {p.why}</>}>
              <span className="aw-wait-acts">
                <button type="button" className="aw-approve" disabled={loopBusy === c.id} onClick={() => void answerLoop(c, true)}>Done</button>
                <button type="button" className="aw-ghost" disabled={loopBusy === c.id} onClick={() => void answerLoop(c, false)}>Not yet</button>
              </span>
            </WWait>
          );
        })}
        <div className="aw-wl">
          {toConfirm.map((c) => (
            <WLine key={c.id} to={`/loops?id=${encodeURIComponent(c.id)}`} lead={c.addedBy ? <AgentMark agent={c.addedBy} size={26} /> : <span className="aw-loop-dot" aria-hidden="true" />}
              title={loopTitle(c)} sub={`${c.addedBy ? `${name(c.addedBy)} added it from your chat` : "Read by your Mac"} · confirm to start reminders`} act="Confirm →" />
          ))}
          {openLoops.map((c) => (
            <WLine key={c.id} to={`/loops?id=${encodeURIComponent(c.id)}`} lead={<span className="aw-loop-dot" aria-hidden="true" />}
              title={loopTitle(c)} sub={c.lastNote ? `${name(c.lastNote.agent)}: ${c.lastNote.text}` : c.tasks.find((t) => !t.done)?.title ?? ""} meta={waited(c.confirmedAt ?? c.createdAt, now)} act="→" />
          ))}
        </div>
        {!proposed.length && !toConfirm.length && !openLoops.length ? <p className="aw-empty">Nothing open. Tell Dots or Muse something to do later, or capture a thought; it stays here until you tap Done.</p> : null}
      </>}
    </div>
      </>
    ),
    bank: (
      <>
    <div className="aw-w-head">
      <h2>Resume bank {bankWaiting.length ? <span className="aw-w-count is-wait">{bankWaiting.length} to look at</span> : null}</h2>
      {bankWaiting.length ? <button type="button" className="aw-next" onClick={() => setBankOpen(true)}>Review</button> : <Link to="/bank" className="aw-ghost aw-link-btn">Open bank</Link>}
    </div>
    <div className="aw-w-body aw-pk-w">
      {board == null ? <p className="aw-empty">Loading…</p> : <>
        <WSum pct={bankDone.length + bankWaiting.length ? (bankDone.length / (bankDone.length + bankWaiting.length)) * 100 : null}><b>{bankDone.length}</b> of {bankDone.length + bankWaiting.length} new wordings decided{bankWaiting.length ? " · nothing changes on a resume until you tap Use it" : ""}</WSum>
        {bankWaiting.length ? <>
          <WWait onClick={() => setBankOpen(true)} lead={<Marks agents={[...new Set(bankWaiting.map((p) => p.agent))]} />}
            title={`${[...new Set(bankWaiting.map((p) => name(p.agent)))].join(" and ")} proposed ${bankWaiting.length} ${bankWaiting.length === 1 ? "wording" : "wordings"}`}
            sub={<>{stamp(bankWaiting[0]!.createdAt, now)} · waiting for you</>}
            faces={[...new Set(bankWaiting.map((p) => p.employer))].map((e) => <CompanyLogo key={e} company={e} size="sm" />)} />
          <div className="aw-wl">
            {bankWaiting.map((p) => (
              <WLine key={p.id} onClick={() => setBankOpen(true)} tip={`Now: ${p.oldText}\n\nNew: ${p.text}\n\n${name(p.agent)}: ${p.why}`} lead={<CompanyLogo company={p.employer} size="sm" />}
                title={<>{p.employer}<i className="aw-pl-tag">{p.acId}</i></>} sub={p.text} meta={<span className="aw-pk-fit">{p.oldScore != null ? `${p.oldScore} → ` : ""}{p.score}</span>} act="Review →" />
            ))}
          </div>
        </> : <p className="aw-empty">{bankDone.length ? `${bankDone.length} decided today. ` : ""}Nothing to look at. Ask Dots or Muse to work on your resume bullets: they ask you for missing numbers in their chat, and new wordings wait here until you use them.</p>}
      </>}
    </div>
      </>
    ),
    conversations: (
      <>
    <div className="aw-w-head">
      <h2>Conversations {board ? <span className="aw-w-count">{board.conversations.week} this week</span> : null}</h2>
      <button type="button" className="aw-ghost" disabled={!board?.conversations.recent.length} onClick={() => setConvId(board?.conversations.recent[0]?.id ?? null)}>Search all</button>
    </div>
    <div className="aw-w-body aw-pk-w">
      {board == null ? <p className="aw-empty">Loading…</p> : <>
        <WSum><b>{board.conversations.week}</b> saved this week · {board.conversations.recent.filter((c) => c.with === "user").length} with you, {board.conversations.recent.filter((c) => c.with === "others").length} on Gmail and LinkedIn</WSum>
        <div className="aw-filter aw-wl-filter" role="group" aria-label="Show conversations">
          {(["all", "user", "others"] as const).map((k) => <button key={k} type="button" aria-pressed={convKind === k} onClick={() => setConvKind(k)}>{KIND_LABEL[k]}</button>)}
        </div>
        <div className="aw-wl">
          {convRows.length ? convRows.map((c) => (
            <WLine key={c.id} onClick={() => setConvId(c.id)} tip={convMeta(c, now)} lead={<ConvIcon c={c} size={32} />} title={c.title} sub={c.summary} act="→" />
          )) : <p className="aw-empty">No conversations saved yet. Dots and Muse save each chat with you and each Gmail or LinkedIn thread here, word for word.</p>}
        </div>
      </>}
    </div>
      </>
    ),
    jobPeople: (
      <>
    <div className="aw-w-head">
      <h2>People for your jobs {jpMissing.length ? <span className="aw-w-count is-wait" title={`${jpMissing.length} ${jpMissing.length === 1 ? "job has" : "jobs have"} nobody linked yet`}>{jpMissing.length} to find</span> : null}</h2>
      <button type="button" className="aw-ghost" disabled={!jobPeople?.jobs.length} onClick={() => setJobPeopleOpen({ focus: null })}>See all</button>
    </div>
    <div className="aw-w-body aw-pk-w">
      {board == null || !jobPeople ? <p className="aw-empty">Loading…</p> : <>
        <WSum pct={jobPeople.jobs.length ? (jobPeople.withPeople / jobPeople.jobs.length) * 100 : null}><b>{jobPeople.withPeople}</b> of {jobPeople.jobs.length} jobs have people · {jobPeople.people} linked</WSum>
        {jpMissing.length ? (
          <WWait onClick={() => setJobPeopleOpen({ focus: null })} lead={<Marks agents={["dots", "muse"]} />}
            title={`${jpMissing.length} ${jpMissing.length === 1 ? "job has" : "jobs have"} nobody yet`} sub="Dots and Muse look for the recruiter and the team"
            faces={jpMissing.map((j) => <CompanyLogo key={j.id} company={j.company} size="sm" />)} />
        ) : null}
        <div className="aw-wl">
          {jpLinked.map((j) => {
            const ppl = jpLive(j);
            return (
              <WLine key={j.id} onClick={() => setJobPeopleOpen({ focus: j.id })} tip={ppl.map((x) => `${x.person.name}: ${x.why}`).join("\n")} lead={<CompanyLogo company={j.company} size="sm" />}
                title={j.company} sub={`${j.title} · ${ppl.map((x) => firstName(x.person)).join(", ")}`}
                meta={<span className="aw-pk-logos" aria-hidden="true">{ppl.slice(0, 3).map((x) => <Avatar key={x.linkId} person={x.person} size={22} />)}{ppl.length > 3 ? <i>+{ppl.length - 3}</i> : null}</span>} act="→" />
            );
          })}
        </div>
        {!jobPeople.jobs.length ? <p className="aw-empty">No jobs yet. When you approve picks or apply, Dots and Muse find the recruiter, the hiring manager and the team for each job and link them here.</p> : null}
      </>}
    </div>
      </>
    ),
    waiting: (
      <>
    <div className="aw-w-head"><h2>Waiting on them {board?.waiting.length ? <span className="aw-w-count">{board.waiting.length}</span> : null}</h2><span className="aw-w-note">agents check for you</span></div>
    <div className="aw-w-body aw-pk-w">
      {board == null ? <p className="aw-empty">…</p> : <>
        <WSum><b>{board.waiting.length}</b> not replied yet · Dots and Muse follow up when the wait is up</WSum>
        <div className="aw-wl">
          {board.waiting.length ? board.waiting.map((w) => {
            const pct = Math.min(100, Math.round((w.elapsedHours / w.hours) * 100));
            const label = w.channel === "gmail" ? `day ${Math.min(7, Math.floor(w.elapsedHours / 24) + 1)} of 7` : `${Math.round(w.elapsedHours)} of ${w.hours} h`;
            return (
              <WLine key={w.person.id + w.sentAt} onClick={() => setHistoryId(w.person.id)} tip={`Everything with ${w.person.name}`} lead={<Avatar person={w.person} size={32} agent={w.agent} />}
                title={w.person.name}
                sub={<><span className="aw-bar" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={`${w.person.name}: ${label}`}><i style={{ width: `${pct}%`, background: pct > 80 ? "#fbbf24" : agentColor(w.agent) }} /></span>Sent {stamp(w.sentAt, now)} by {name(w.agent)} on {CHANNEL[w.channel]}</>}
                meta={label} />
            );
          }) : <p className="aw-empty">Nobody yet. After a message goes out, its person waits here until they reply.</p>}
        </div>
      </>}
    </div>
      </>
    ),
    people: (
      <>
    <div className="aw-w-head"><h2>People this week {board?.peopleWeek.length ? <span className="aw-w-count">{board.peopleWeek.length}</span> : null}</h2><span className="aw-w-note">click for everything</span></div>
    <div className="aw-w-body aw-pk-w">
      {board == null ? <p className="aw-empty">…</p> : <>
        <WSum><b>{board.peopleWeek.length}</b> {board.peopleWeek.length === 1 ? "person" : "people"} · {board.peopleWeek.reduce((n, p) => n + p.conversations, 0)} conversations · {board.peopleWeek.reduce((n, p) => n + p.drafts, 0)} drafts</WSum>
        <div className="aw-wl aw-wl-two">
          {board.peopleWeek.length ? board.peopleWeek.map(({ person, conversations, drafts }) => (
            <WLine key={person.id} onClick={() => setHistoryId(person.id)} tip={`Everything with ${person.name}`} lead={<Avatar person={person} size={32} />} title={person.name}
              sub={[conversations ? `${conversations} ${conversations === 1 ? "conversation" : "conversations"}` : "", drafts ? `${drafts} ${drafts === 1 ? "draft" : "drafts"}` : ""].filter(Boolean).join(" · ")} act="→" />
          )) : <p className="aw-empty">Nobody this week yet.</p>}
        </div>
      </>}
    </div>
      </>
    ),
    activity: (
      <>
    <div className="aw-w-head">
      <h2>Activity</h2>
      {filters.length > 2 ? (
        <div className="aw-filter" role="group" aria-label="Show activity by">
          {filters.map((f) => <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)}>{f === "all" ? "All" : name(f)}</button>)}
        </div>
      ) : null}
    </div>
    <div className="aw-w-body aw-pk-w aw-feed">
      {board ? <WSum><b>{(board.saving ?? []).reduce((n, s) => n + s.callsToday, 0)}</b> tool calls today · {(board.saving ?? []).reduce((n, s) => n + s.savedToday, 0)} conversations saved</WSum> : null}
      <div className="aw-wl">
        {activity.length ? activity.map((e) => {
          // A person's row opens everything with them; a row with only a draft opens its card.
          const go = e.person ? () => setHistoryId(e.person!.id) : e.draftId ? () => openDraft(e.draftId) : e.loopId ? () => navigate(`/loops?id=${encodeURIComponent(e.loopId!)}`) : undefined;
          return (
            <WLine key={e.id} onClick={go} lead={e.person ? <Avatar person={e.person} size={30} agent={e.agent} /> : <AgentMark agent={e.agent} size={30} />}
              title={<><b style={{ color: agentColor(e.agent) }}>{name(e.agent)}</b> {e.text}</>} sub={<time dateTime={e.at}>{stamp(e.at, now)}</time>} wrap />
          );
        }) : <p className="aw-empty">{board ? "Nothing yet. When Dots or Muse log a reply, write a draft or save a conversation, it shows here." : "…"}</p>}
      </div>
    </div>
      </>
    ),
  };

  return (
    <div className="rv-page aw-page">
      {header}
      <main className="aw-main">
        <div className="aw-top">
          <div className="aw-title"><h1>Agents</h1><p aria-live="polite">{lede}</p></div>
          <div className="aw-agents">
            {known.slice(0, 4).map((a) => {
              const seen = agents.find((x) => x.agent === a), sv = savingOf(a);
              return (
                <div key={a} className="aw-agent">
                  <AgentMark agent={a} size={36} />
                  <div><b>{name(a)}{seen && now.getTime() - Date.parse(seen.lastAt) < 3_600_000 ? <i className="aw-live" aria-label="active in the last hour" /> : null}</b>
                    <span>{sv ? <>{sv.callsToday} tool {sv.callsToday === 1 ? "call" : "calls"} today · <span className={sv.reminded ? "aw-warn" : ""}>{sv.reminded ? `nothing saved in ${2} h: reminded` : `${sv.savedToday} saved`}</span></> : seen ? `Last active ${stamp(seen.lastAt, now)}` : "Not connected yet"}</span></div>
                </div>
              );
            })}
          </div>
        </div>
        {error ? <p className="aw-error" role="alert">{error}</p> : null}

        <div className="aw-bento">
          {WIDGETS.map((w) => <section key={w.id} className={`aw-w${w.tall ? " is-tall" : ""}${w.id === "activity" ? " aw-activity" : ""}`} style={{ "--cols": w.cols } as CSSProperties} aria-label={w.title}>{widget[w.id]}</section>)}
        </div>
      </main>

      {turnOpen ? (
        <Popup label="Your turn" className="aw-pop-turn" onClose={() => { setTurnOpen(false); setEditing(null); }}>
          <section className="aw-center" aria-label="Drafts waiting for you">
            <div className="aw-center-head">
              <div>
                <h2>Your turn</h2>
                <div className="aw-kinds" role="group" aria-label="Show drafts">
                  {(["all", "first", "reply"] as const).map((k) => (
                    <button key={k} type="button" aria-pressed={kind === k} onClick={() => { setKind(k); setPage(0); setEditing(null); }}>
                      {k === "all" ? "All" : k === "first" ? "First messages" : "Replies & follow-ups"}<i>{kindCount[k]}</i>
                    </button>
                  ))}
                </div>
                <span>{pages > 1 ? `page ${at + 1} of ${pages}` : "Nothing goes out until you approve, and then only what you approved."}</span>
              </div>
              <div className="aw-center-actions">
                {pages > 1 ? <span className="aw-dots" aria-hidden="true">{Array.from({ length: pages }, (_, i) => <i key={i} className={i === at ? "is-on" : ""} />)}</span> : null}
                {openHere.length > 1 ? <button type="button" className="aw-approve aw-approve-all" onClick={() => void approveAll()} disabled={busy.size > 0} title="Approves the drafts on this page only; the next page waits">{openHere.length === 2 ? "Approve both" : `Approve these ${openHere.length}`}</button> : null}
                {pages > 1 ? <button type="button" className={openHere.length ? "aw-ghost" : "aw-next"} onClick={() => { setPage((at + 1) % pages); setEditing(null); }}>{nextOpen ? `Next ${nextOpen} →` : "Next page →"}</button> : null}
              </div>
            </div>
            {shown.length ? (
              <div className="aw-cards">
                {shown.map((d) => (
                  <DraftCard key={d.id} d={d} now={now} busy={busy.has(d.id)} editing={editing === d.id} edit={edits[d.id]}
                    gmail={board?.gmail} sendBy={senderOf(d)} onSendBy={(s) => setSenders((all) => ({ ...all, [d.id]: s }))} onHistory={() => setHistoryId(d.person.id)}
                    onEdit={() => { setEdits((e) => (e[d.id] ? e : { ...e, [d.id]: { text: d.text, subject: d.subject ?? "" } })); setEditing((x) => (x === d.id ? null : d.id)); }}
                    onType={(e) => setEdits((all) => ({ ...all, [d.id]: e }))} onDecide={(a) => void run(d, a)} />
                ))}
                {Array.from({ length: PER_PAGE - shown.length }, (_, i) => <div key={`gap${i}`} className="aw-card is-gap" aria-hidden="true" />)}
              </div>
            ) : (
              <div className="aw-done">
                <div className="aw-done-check" aria-hidden="true">✓</div>
                <b>All caught up</b>
                <p>When Dots or Muse write a first message, a reply or a follow-up, it shows up here and on your phone. Nothing is sent until you approve it.</p>
                <div className="aw-done-marks"><AgentMark agent="dots" size={40} /><AgentMark agent="muse" size={40} /></div>
              </div>
            )}
          </section>
        </Popup>
      ) : null}
      {picksOpen && picks ? <PicksDialog key={picks.pending?.id ?? picks.approved.at(-1)?.id ?? "none"} picks={picks} now={now} busy={busy.size > 0} onClose={() => setPicksOpen(false)} onDecide={(l, a, d, k) => void runPicks(l, a, d, k)} /> : null}
      {bankOpen ? (
        <Popup label="Resume bank" className="aw-pop-bank" onClose={() => setBankOpen(false)}>
          <div className="aw-pk-pop">
            <header className="aw-pk-top">
              <div className="aw-pk-title"><h2>Resume bank</h2><p>{bankWaiting.length ? `${bankWaiting.length} new ${bankWaiting.length === 1 ? "wording" : "wordings"} waiting · the old one struck through, the new one under it` : "Nothing waiting"}</p></div>
              <Link to="/bank" className="aw-ghost aw-link-btn">Open bank</Link>
            </header>
            <div className="aw-pk-scroll">
              {bankWaiting.length ? <div className="aw-bank-grid">{bankWaiting.map((p) => <BankProposal key={p.id} p={p} onDone={() => void load()} />)}</div>
                : <div className="aw-done"><div className="aw-done-check" aria-hidden="true">✓</div><b>All decided</b><p>New wordings from Dots and Muse wait here until you use them.</p></div>}
            </div>
          </div>
        </Popup>
      ) : null}
      {jobPeopleOpen && jobPeople ? <JobPeopleDialog data={jobPeople} focus={jobPeopleOpen.focus} now={now} busy={busy} onClose={() => setJobPeopleOpen(null)} onDecide={(id, a) => void runJobPerson(id, a)}
        onPerson={(pid) => { setJobPeopleOpen(null); setHistoryId(pid); }} onDraft={(id) => { setJobPeopleOpen(null); openDraft(id); }} /> : null}
      {convId ? <ConversationDialog key={convId} id={convId} now={now} busy={busy} onClose={() => setConvId(null)} onPick={setConvId} onPerson={(pid) => { setConvId(null); setHistoryId(pid); }} onDraft={draftFromConversation} /> : null}
      {historyId ? <HistoryDialog key={historyId} id={historyId} onClose={() => setHistoryId(null)} onShowDraft={(id) => { setHistoryId(null); openDraft(id); }} onOpenConversation={(id) => { setHistoryId(null); setConvId(id); }} /> : null}
    </div>
  );
}
