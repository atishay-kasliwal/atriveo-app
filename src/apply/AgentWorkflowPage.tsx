import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { dayGroup, decide, loadBoard, stamp, type WfBoard, type WfDraft, type WfPerson } from "./agentWorkflow";
import { imageUrl, PALETTE } from "./network";
import "./agent-workflow.css";

// Agent workflow (docs/agent-workflow.md): what Dots and Muse wrote, waiting for your tap, four at a time side by side;
// who they are waiting on; and everything they did. Nothing is sent until you approve, and then only what you approved.
const PER_PAGE = 4;
const WORDS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"];
const count = (n: number) => WORDS[n] ?? String(n);
const name = (agent: string) => (agent === "you" ? "You" : agent.replace(/^./, (c) => c.toUpperCase()));
const firstName = (p: WfPerson) => p.name.split(/\s+/)[0] || p.name;
const hash = (s: string) => { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; };
const AGENT_COLOR: Record<string, string> = { dots: "#60a5fa", muse: "#c084fc", you: "#fafafa" };
const agentColor = (a: string) => AGENT_COLOR[a] ?? PALETTE[hash(a) % PALETTE.length]!;

/** Each agent's picture: Dots a grid of dots, Muse a spark, you a person; any other agent its first letter. */
export function AgentMark({ agent, size = 20 }: { agent: string; size?: number }) {
  const r = size * 0.28;
  if (agent === "dots") {
    const dots = [];
    for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) dots.push(<circle key={`${x}${y}`} cx={10 + x * 10} cy={10 + y * 10} r={(x + y) % 2 ? 2.6 : 3.4} fill="#0b1a2e" />);
    return <svg className="aw-mark" width={size} height={size} viewBox="0 0 40 40" role="img" aria-label="Dots"><rect width="40" height="40" rx={r * 40 / size} fill={AGENT_COLOR.dots} />{dots}</svg>;
  }
  if (agent === "muse") {
    return <svg className="aw-mark" width={size} height={size} viewBox="0 0 40 40" role="img" aria-label="Muse"><rect width="40" height="40" rx={r * 40 / size} fill={AGENT_COLOR.muse} /><path d="M20 7c1.4 7.2 5.8 11.6 13 13-7.2 1.4-11.6 5.8-13 13-1.4-7.2-5.8-11.6-13-13 7.2-1.4 11.6-5.8 13-13z" fill="#1e0b2e" /></svg>;
  }
  if (agent === "you") {
    return <svg className="aw-mark" width={size} height={size} viewBox="0 0 40 40" role="img" aria-label="You"><rect width="40" height="40" rx={r * 40 / size} fill="#fafafa" /><circle cx="20" cy="15" r="6" fill="#09090b" /><path d="M9 33c1.6-6.4 6-9.5 11-9.5s9.4 3.1 11 9.5z" fill="#09090b" /></svg>;
  }
  return <svg className="aw-mark" width={size} height={size} viewBox="0 0 40 40" role="img" aria-label={name(agent)}><rect width="40" height="40" rx={r * 40 / size} fill={agentColor(agent)} /><text x="20" y="27" textAnchor="middle" fontSize="18" fontWeight="700" fill="#09090b">{agent.slice(0, 1).toUpperCase()}</text></svg>;
}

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

function DraftCard({ d, now, editing, edit, busy, onEdit, onType, onDecide }: {
  d: WfDraft; now: Date; editing: boolean; edit?: { text: string; subject: string }; busy: boolean;
  onEdit: () => void; onType: (e: { text: string; subject: string }) => void; onDecide: (action: "approve" | "skip" | "undo") => void;
}) {
  const open = d.status === "pending";
  const text = edit?.text ?? d.text, subject = edit?.subject ?? d.subject ?? "";
  const result = d.status === "approved" ? `${d.approvedVia === "chat" ? "Approved in chat" : "Approved"} · ${name(d.agent)} sends exactly this on ${CHANNEL[d.channel]}`
    : d.status === "sent" ? `Sent on ${CHANNEL[d.channel]} · ${stamp(d.sentAt, now)}` : d.status === "skipped" ? "Skipped · not sent" : d.status === "replaced" ? `${name(d.agent)} wrote a newer draft` : "";
  return (
    <article className={`aw-card is-${d.status}`} aria-label={`Draft for ${d.person.name}`} style={{ ["--agent" as string]: agentColor(d.agent) }}>
      <header className="aw-card-head">
        <Avatar person={d.person} size={44} agent={d.agent} />
        <div className="aw-card-who"><b>{d.person.name}</b>{d.person.role ? <span>{d.person.role}</span> : null}</div>
      </header>
      <div className="aw-chips"><span className={`aw-chip is-${d.channel}`}>{CHANNEL[d.channel]}</span><span className="aw-chip is-why">{d.why}</span></div>
      <div className="aw-card-body">
        {d.thread.length ? d.thread.map((m, i) => (
          <div key={i} className={`aw-msg is-${m.from}`}>
            <p>{m.text}</p>
            <span>{m.from === "you" ? "You" : firstName(d.person)}{m.at ? ` · ${stamp(m.at, now)}` : ""}</span>
          </div>
        )) : <p className="aw-first">First message to {firstName(d.person)}</p>}
        <div className="aw-draft-label"><AgentMark agent={d.agent} size={18} /><span><b style={{ color: agentColor(d.agent) }}>{name(d.agent)}</b> drafted · {stamp(d.createdAt, now)}</span></div>
        <div className="aw-draft">
          {d.channel === "gmail" && (editing ? <label className="aw-subject-edit">Subject<input value={subject} onChange={(e) => onType({ text, subject: e.target.value })} /></label>
            : subject ? <div className="aw-subject">Subject <b>{subject}</b></div> : null)}
          {editing ? <textarea aria-label={`Edit the message to ${d.person.name}`} value={text} onChange={(e) => onType({ text: e.target.value, subject })} autoFocus />
            : <p className="aw-draft-text">{text}</p>}
          {d.edited && !open ? <span className="aw-edited">{d.approvedVia === "chat" ? "Changed in chat" : "You edited this"}</span> : null}
          {d.attach ? <div className="aw-file"><span aria-hidden="true">PDF</span><b>{d.attach.label}</b></div> : null}
        </div>
      </div>
      <footer className="aw-card-foot">
        {open ? (
          <>
            <button type="button" className="aw-approve" disabled={busy || !text.trim()} onClick={() => onDecide("approve")}>{busy ? "Saving…" : "Approve"}</button>
            <div className="aw-two">
              <button type="button" className="aw-ghost" disabled={busy} onClick={() => onDecide("skip")}>Skip</button>
              <button type="button" className="aw-ghost" disabled={busy} onClick={onEdit} aria-pressed={editing}>{editing ? "Done" : "Edit"}</button>
            </div>
          </>
        ) : (
          <>
            {d.approvedVia === "chat" && d.userWords && (d.status === "approved" || d.status === "sent") ? <div className="aw-chat-ok"><AgentMark agent={d.agent} size={16} /><span>You told {name(d.agent)}: <q>{d.userWords}</q></span></div> : null}
            <div className="aw-result" role="status"><span aria-hidden="true">{d.status === "skipped" || d.status === "replaced" ? "–" : "✓"}</span>{result}</div>
            {d.status === "approved" || d.status === "skipped" ? <button type="button" className="aw-ghost" disabled={busy} onClick={() => onDecide("undo")}>Undo</button> : null}
          </>
        )}
      </footer>
    </article>
  );
}

export default function AgentWorkflowPage({ header }: { header: ReactNode }) {
  const [board, setBoard] = useState<WfBoard | null>(null);
  const [error, setError] = useState("");
  const [order, setOrder] = useState<string[]>([]);   // the drafts shown this visit, in place even after you decide
  const [page, setPage] = useState(0);
  const [editing, setEditing] = useState<string | null>(null);
  const [edits, setEdits] = useState<Record<string, { text: string; subject: string }>>({});
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState("all");
  const [now, setNow] = useState(() => new Date());
  const first = useRef(true);

  const load = useCallback(async () => {
    try {
      const b = await loadBoard();
      setBoard(b); setError(""); setNow(new Date());
      setOrder((cur) => {
        const known = new Set(b.drafts.map((d) => d.id));
        const kept = cur.filter((id) => known.has(id) && b.drafts.find((d) => d.id === id)!.status !== "replaced");
        const fresh = b.drafts.filter((d) => d.status === "pending" && !kept.includes(d.id)).map((d) => d.id);
        // The first visit also shows what was decided in the last day when nothing waits, so the page isn't blank.
        if (first.current && !kept.length && !fresh.length) return b.drafts.filter((d) => d.status !== "replaced").slice(-PER_PAGE).map((d) => d.id);
        return [...kept, ...fresh];
      });
      first.current = false;
    } catch (e) { setError(e instanceof Error ? e.message : "The agent workflow could not be loaded."); }
  }, []);
  useEffect(() => { void load(); const t = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, 30_000); return () => window.clearInterval(t); }, [load]);

  const byId = useMemo(() => new Map((board?.drafts ?? []).map((d) => [d.id, d])), [board]);
  const cards = order.map((id) => byId.get(id)).filter((d): d is WfDraft => Boolean(d));
  const pages = Math.max(1, Math.ceil(cards.length / PER_PAGE));
  const at = Math.min(page, pages - 1);
  const shown = cards.slice(at * PER_PAGE, at * PER_PAGE + PER_PAGE);
  const waitingAll = (board?.drafts ?? []).filter((d) => d.status === "pending");
  const openHere = shown.filter((d) => d.status === "pending");
  const nextOpen = cards.slice((at + 1) * PER_PAGE).concat(cards.slice(0, at * PER_PAGE)).filter((d) => d.status === "pending").length;

  const setStatus = (id: string, status: WfDraft["status"], extra: Partial<WfDraft> = {}) => setBoard((b) => b && { ...b, drafts: b.drafts.map((d) => (d.id === id ? { ...d, status, ...extra } : d)) });
  const run = async (d: WfDraft, action: "approve" | "skip" | "undo") => {
    setBusy((s) => new Set(s).add(d.id));
    try {
      const e = edits[d.id];
      const changed = action === "approve" && e ? { text: e.text, subject: d.channel === "gmail" ? e.subject : undefined } : undefined;
      const r = await decide(d.id, action, changed);
      setStatus(d.id, r.status, action === "approve" && e && e.text.trim() !== d.text.trim() ? { text: e.text, edited: true, subject: e.subject || d.subject } : action === "undo" ? { edited: false } : {});
      if (action !== "undo") { setEditing((x) => (x === d.id ? null : x)); }
      setError("");
      // Activity and "Waiting on them" catch up with your tap.
      void load();
    } catch (err) { setError(err instanceof Error ? err.message : "That didn't save."); void load(); }
    finally { setBusy((s) => { const n = new Set(s); n.delete(d.id); return n; }); }
  };
  const approveAll = async () => { for (const d of openHere) await run(d, "approve"); };

  const agents = board?.agents ?? [];
  const known = ["dots", "muse", ...agents.map((a) => a.agent).filter((a) => a !== "dots" && a !== "muse")];
  const activity = (board?.activity ?? []).filter((e) => filter === "all" || e.agent === filter);
  const groups = activity.reduce<{ day: string; items: typeof activity }[]>((acc, e) => {
    const day = dayGroup(e.at, now), last = acc[acc.length - 1];
    if (last && last.day === day) last.items.push(e); else acc.push({ day, items: [e] });
    return acc;
  }, []);
  const filters = ["all", ...new Set([...known.filter((a) => (board?.activity ?? []).some((e) => e.agent === a)), ...((board?.activity ?? []).some((e) => e.agent === "you") ? ["you"] : [])])];
  const openDraft = (id: string | null) => {
    if (!id) return;
    let i = order.indexOf(id);
    if (i < 0 && byId.has(id)) { setOrder((o) => [...o, id]); i = order.length; }
    if (i >= 0) setPage(Math.floor(i / PER_PAGE));
  };
  const lede = board == null ? "" : waitingAll.length
    ? `${count(waitingAll.length)} ${waitingAll.length === 1 ? "message waits" : "messages wait"} for your tap. Nothing goes out until you approve.`
    : "Nothing waits for you. New drafts show up here and on your phone.";

  return (
    <div className="rv-page aw-page">
      {header}
      <main className="aw-main">
        <div className="aw-top">
          <div className="aw-title"><h1>Agent workflow</h1><p aria-live="polite">{lede}</p></div>
          <div className="aw-agents">
            {known.slice(0, 4).map((a) => {
              const seen = agents.find((x) => x.agent === a);
              return (
                <div key={a} className="aw-agent">
                  <AgentMark agent={a} size={36} />
                  <div><b>{name(a)}{seen && now.getTime() - Date.parse(seen.lastAt) < 3_600_000 ? <i className="aw-live" aria-label="active in the last hour" /> : null}</b>
                    <span>{seen ? `Last active ${stamp(seen.lastAt, now)}` : "Not connected yet"}</span></div>
                </div>
              );
            })}
          </div>
        </div>
        {error ? <p className="aw-error" role="alert">{error}</p> : null}

        <div className="aw-grid">
          <section className="aw-center" aria-label="Drafts waiting for you">
            <div className="aw-center-head">
              <div><h2>Your turn</h2><span>{board ? `${waitingAll.length} waiting${pages > 1 ? ` · page ${at + 1} of ${pages}` : ""}` : "Loading…"}</span></div>
              <div className="aw-center-actions">
                {pages > 1 ? <span className="aw-dots" aria-hidden="true">{Array.from({ length: pages }, (_, i) => <i key={i} className={i === at ? "is-on" : ""} />)}</span> : null}
                {openHere.length > 1 ? <button type="button" className="aw-approve aw-approve-all" onClick={() => void approveAll()} disabled={busy.size > 0}>Approve all {openHere.length}</button> : null}
                {pages > 1 ? <button type="button" className={openHere.length ? "aw-ghost" : "aw-next"} onClick={() => { setPage((at + 1) % pages); setEditing(null); }}>{nextOpen ? `Next ${nextOpen} →` : "Next page →"}</button> : null}
              </div>
            </div>
            {board == null ? <div className="aw-cards">{Array.from({ length: PER_PAGE }, (_, i) => <div key={i} className="aw-card is-loading" aria-hidden="true" />)}</div>
              : shown.length ? (
                <div className="aw-cards">
                  {shown.map((d) => (
                    <DraftCard key={d.id} d={d} now={now} busy={busy.has(d.id)} editing={editing === d.id} edit={edits[d.id]}
                      onEdit={() => { setEdits((e) => (e[d.id] ? e : { ...e, [d.id]: { text: d.text, subject: d.subject ?? "" } })); setEditing((x) => (x === d.id ? null : d.id)); }}
                      onType={(e) => setEdits((all) => ({ ...all, [d.id]: e }))} onDecide={(a) => void run(d, a)} />
                  ))}
                  {Array.from({ length: PER_PAGE - shown.length }, (_, i) => <div key={`gap${i}`} className="aw-card is-gap" aria-hidden="true" />)}
                </div>
              ) : (
                <div className="aw-done">
                  <div className="aw-done-check" aria-hidden="true">✓</div>
                  <b>All caught up</b>
                  <p>When Dots or Muse write a reply or a follow-up, it shows up here and on your phone. Nothing is sent until you approve it.</p>
                  <div className="aw-done-marks"><AgentMark agent="dots" size={40} /><AgentMark agent="muse" size={40} /></div>
                </div>
              )}
          </section>

          <aside className="aw-side">
            <section className="aw-panel aw-waiting" aria-label="Waiting on them">
              <div className="aw-panel-head"><h2>Waiting on them</h2><span>agents check for you</span></div>
              {board?.waiting.length ? board.waiting.map((w) => {
                const pct = Math.min(100, Math.round((w.elapsedHours / w.hours) * 100));
                const label = w.channel === "gmail" ? `day ${Math.min(7, Math.floor(w.elapsedHours / 24) + 1)} of 7` : `${Math.round(w.elapsedHours)} of ${w.hours} h`;
                return (
                  <div key={w.person.id + w.sentAt} className="aw-wait">
                    <Avatar person={w.person} size={32} />
                    <div>
                      <div className="aw-wait-top"><b>{w.person.name}</b><span>{label}</span></div>
                      <div className="aw-bar" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={`${w.person.name}: ${label}`}><i style={{ width: `${pct}%`, background: pct > 80 ? "#fbbf24" : agentColor(w.agent) }} /></div>
                      <span className="aw-wait-sub">Sent {stamp(w.sentAt, now)} by {name(w.agent)} on {CHANNEL[w.channel]}</span>
                    </div>
                  </div>
                );
              }) : <p className="aw-empty">{board ? "Nobody yet. After a message goes out, its person waits here until they reply." : "…"}</p>}
            </section>

            <section className="aw-panel aw-activity" aria-label="Activity">
              <div className="aw-panel-head">
                <h2>Activity</h2>
                {filters.length > 2 ? (
                  <div className="aw-filter" role="group" aria-label="Show activity by">
                    {filters.map((f) => <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)}>{f === "all" ? "All" : name(f)}</button>)}
                  </div>
                ) : null}
              </div>
              <div className="aw-feed">
                {groups.length ? groups.map((g) => (
                  <div key={g.day}>
                    <h3>{g.day}</h3>
                    {g.items.map((e) => {
                      const Row = e.draftId ? "button" : "div";
                      return (
                        <Row key={e.id} className="aw-event" {...(e.draftId ? { type: "button" as const, onClick: () => openDraft(e.draftId) } : {})}>
                          {e.person ? <Avatar person={e.person} size={34} agent={e.agent} /> : <AgentMark agent={e.agent} size={34} />}
                          <span className="aw-event-text"><b style={{ color: agentColor(e.agent) }}>{name(e.agent)}</b> {e.text}</span>
                          <time dateTime={e.at}>{stamp(e.at, now)}</time>
                        </Row>
                      );
                    })}
                  </div>
                )) : <p className="aw-empty">{board ? "Nothing yet. When Dots or Muse log a reply or write a draft, it shows here." : "…"}</p>}
              </div>
            </section>
          </aside>
        </div>
      </main>
    </div>
  );
}
