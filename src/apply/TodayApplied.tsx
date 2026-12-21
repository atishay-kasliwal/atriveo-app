import { Fragment, useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { getTailorServerBase } from "../utils/tailorServer";
import { TRACK_LABEL } from "./tracks";

/** A Yes / No that Gmail can fill (auto) unless you set it. */
interface Fact { yes: boolean; auto: boolean; at: string | null; kind?: string | null }
/** One application in Today's applied table (GET /applications/applied-recent). */
interface Row {
  key: string; day: string; appliedAt: string; company: string; title: string; location: string | null; track: string | null; postingUrl: string | null; via: string;
  reachedOut: boolean; email: Fact; response: Fact; followUp: string | null; resume: { path: string | null; sha256: string | null } | null; comment: string;
}
interface Recent { ok: true; days: number; total: number; reachedOut: number; rows: Row[] }
type Patch = Partial<{ reachedOut: boolean; email: boolean; response: boolean; comment: string }>;

const DAYS = 7;
const TZ = "America/New_York";
const dayKey = (t: number) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(t));
const shortDay = (key: string) => new Date(`${key}T12:00:00Z`).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
/** "Today · Fri, Dec 18", "Yesterday · Thu, Dec 17", "Wed, Dec 16". */
function dayLabel(key: string, now = Date.now()) {
  if (key === dayKey(now)) return `Today · ${shortDay(key)}`;
  if (key === dayKey(now - 86_400_000)) return `Yesterday · ${shortDay(key)}`;
  return shortDay(key);
}
const timeOf = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const when = (iso: string | null) => iso ? `${new Date(iso).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" })} · ${timeOf(iso)}` : "";
const KIND: Record<string, string> = { interview: "Interview", assessment: "Assessment", offer: "Offer", rejected: "Rejected", reply: "Reply to your email" };
const resumeHref = (r: Row) => r.resume?.sha256 ? `${getTailorServerBase()}/applications/resume-file?sha=${r.resume.sha256}&kind=pdf` : r.resume?.path ? `${getTailorServerBase()}/serve-pdf?path=${encodeURIComponent(r.resume.path)}` : null;

/** One click flips No ↔ Yes. Starts at No; green when Yes; a Gmail dot when Gmail filled it. */
function Pill({ label, value, auto, yesText = "Yes", tone = "go", title, busy, onChange }: { label: string; value: boolean; auto?: boolean; yesText?: string; tone?: string; title?: string; busy: boolean; onChange: (v: boolean) => void }) {
  return (
    <button type="button" className={`tda-pill${value ? ` is-yes is-${tone}` : ""}${auto ? " is-auto" : ""}`} aria-pressed={value} aria-label={`${label}: ${value ? "Yes" : "No"}`}
      title={title ?? (value ? `${label}: Yes. Click for No.` : `${label}: No. Click for Yes.`)} disabled={busy} onClick={() => onChange(!value)}>
      <i aria-hidden="true" />{value ? yesText : "No"}{auto && <span className="tda-gmail" aria-hidden="true">G</span>}
    </button>
  );
}
const TONE: Record<string, string> = { interview: "go", offer: "go", assessment: "info", rejected: "bad", reply: "go" };
const SHORT: Record<string, string> = { interview: "Interview", assessment: "Assessment", offer: "Offer", rejected: "Rejected", reply: "Replied" };
/** "in 5 days", "Tomorrow", "Today", "2 days late". */
function followLabel(day: string, today: string) {
  const n = Math.round((Date.parse(`${day}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 86_400_000);
  return n === 0 ? "Today" : n === 1 ? "Tomorrow" : n > 1 ? `in ${n} days` : n === -1 ? "1 day late" : `${-n} days late`;
}
const hostOf = (url: string | null) => { try { return url ? new URL(url).hostname.replace(/^www\./, "") : ""; } catch { return ""; } };

/**
 * Today's right-hand table: everything you applied to in the last seven days, by day. Per application: LinkedIn outreach (your
 * click), Email outreach and Response received (filled from Gmail, unless you set them), the follow-up day (seven days after your
 * latest step; none once they replied), the resume you applied with, and a comment. Everything you set starts at No.
 * `appliedToday` changes when you apply, so the table re-reads then (and every half minute).
 */
export default function TodayApplied({ appliedToday }: { appliedToday: number | null }) {
  const [data, setData] = useState<Recent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [draft, setDraft] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await fetch(`${getTailorServerBase()}/applications/applied-recent?days=${DAYS}`, { credentials: "include", cache: "no-store" });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok) throw new Error(json?.error || `Could not load applications (${res.status})`);
      setData(json as Recent); setError(null);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }, []);
  useEffect(() => { void load(); }, [load, appliedToday]);
  useEffect(() => { const t = window.setInterval(() => { if (!document.hidden && !open) void load(); }, 30_000); return () => window.clearInterval(t); }, [load, open]);

  /** Shows the change at once; puts the row back and says so if it could not be saved. */
  async function save(row: Row, patch: Patch): Promise<boolean> {
    if (saving) return false;
    const next: Row = { ...row,
      ...(patch.reachedOut !== undefined && { reachedOut: patch.reachedOut }),
      ...(patch.email !== undefined && { email: { ...row.email, yes: patch.email, auto: false } }),
      ...(patch.response !== undefined && { response: { ...row.response, yes: patch.response, auto: false } }),
      ...(patch.comment !== undefined && { comment: patch.comment.trim() }) };
    const put = (r: Row) => setData((d) => d && { ...d, reachedOut: d.rows.filter((x) => (x.key === r.key ? r : x).reachedOut).length, rows: d.rows.map((x) => x.key === r.key ? r : x) });
    put(next); setSaving(row.key);
    try {
      const res = await fetch(`${getTailorServerBase()}/applications/applied-reachout`, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: row.key, ...patch }) });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok) throw new Error(json?.error || "Not saved");
      setError(null); return true;
    } catch (e) { put(row); setError(`Not saved: ${e instanceof Error ? e.message : String(e)}`); return false; }
    finally { setSaving(null); }
  }
  const pick = (r: Row, patch: Patch) => {
    const same = (patch.reachedOut !== undefined && patch.reachedOut === r.reachedOut) || (patch.email !== undefined && patch.email === r.email.yes && !r.email.auto) || (patch.response !== undefined && patch.response === r.response.yes && !r.response.auto);
    if (!same) void save(r, patch);
  };
  const toggleComment = (r: Row) => { if (open === r.key) setOpen(null); else { setOpen(r.key); setDraft(r.comment); } };
  async function saveComment(r: Row) { if (draft.trim() === r.comment) { setOpen(null); return; } if (await save(r, { comment: draft })) setOpen(null); }

  const days: [string, Row[]][] = [];
  for (const r of data?.rows ?? []) { const last = days.at(-1); if (last?.[0] === r.day) last[1].push(r); else days.push([r.day, [r]]); }
  const today = dayKey(Date.now());
  const todayCount = days.find(([day]) => day === today)?.[1].length ?? 0;

  return (
    <aside className="tda" aria-label="Applications, last 7 days">
      <header className="tda-head">
        <h2>Applied <small>last {DAYS} days</small></h2>
        {data && <ul className="tda-stats">
          <li><b>{data.total}</b> applied</li>
          <li><b>{data.reachedOut}</b> LinkedIn</li>
          <li><b>{data.rows.filter((r) => r.email.yes).length}</b> emailed</li>
          <li><b>{data.rows.filter((r) => r.response.yes).length}</b> responses</li>
          <li className={data.rows.some((r) => r.followUp && r.followUp <= today) ? "is-due" : ""}><b>{data.rows.filter((r) => r.followUp && r.followUp <= today).length}</b> to follow up</li>
        </ul>}
      </header>
      {error && <p className="tda-error" role="alert">{error}</p>}
      {!data && !error && <p className="tda-empty">Loading…</p>}
      {data && !data.rows.length && <p className="tda-empty">Nothing applied in the last {DAYS} days yet.</p>}
      {data && data.rows.length > 0 && (
        <div className="tda-scroll">
          <table>
            <colgroup><col className="c-app" /><col className="c-pill" /><col className="c-pill" /><col className="c-resp" /><col className="c-follow" /><col className="c-resume" /><col className="c-note" /></colgroup>
            <thead><tr>
              <th scope="col">Application</th>
              <th scope="col" title="Did you reach out to someone on LinkedIn about this application? Only your click sets it.">LinkedIn</th>
              <th scope="col" title="An email you sent about this job through Atriveo's Gmail (Outreach or Network). Your click overrides it.">Email</th>
              <th scope="col" title="A reply from the employer that Atriveo read in Gmail, or a reply to your outreach email. Your click overrides it.">Response</th>
              <th scope="col" title="Seven days after your latest step: applying, reaching out on LinkedIn, or an email. None once they replied.">Follow up</th>
              <th scope="col">Résumé</th><th scope="col">Note</th>
            </tr></thead>
            {days.map(([day, rows]) => (
              <tbody key={day}>
                <tr className="tda-day"><th colSpan={7} scope="colgroup">{dayLabel(day)}<span>{rows.length} applied</span></th></tr>
                {rows.map((r) => {
                  const href = resumeHref(r), busy = saving === r.key, company = r.company || hostOf(r.postingUrl) || "Job you marked applied";
                  const kind = r.response.yes ? (r.response.kind || "reply") : null;
                  const follow = r.followUp ? followLabel(r.followUp, today) : null;
                  return (
                    <Fragment key={r.key}>
                      <tr className={`${r.track ? `tr-${r.track}` : ""}${open === r.key ? " is-open" : ""}`}>
                        <td className="tda-app">
                          <div className="tda-line1"><i className="td-dot" aria-hidden="true" title={r.track ? `${TRACK_LABEL[r.track] || r.track} track` : "No track"} /><strong title={company}>{company}</strong><time dateTime={r.appliedAt} title={`${r.via} · ${when(r.appliedAt)}`}>{timeOf(r.appliedAt)}</time></div>
                          <div className="tda-line2" title={`${r.title}${r.location ? ` · ${r.location}` : ""}`}>
                            {r.postingUrl ? <a href={r.postingUrl} target="_blank" rel="noreferrer">{r.title}</a> : <span>{r.title}</span>}
                            {r.location && <span className="tda-loc"> · {r.location}</span>}
                          </div>
                        </td>
                        <td><Pill label={`LinkedIn outreach for ${company}`} value={r.reachedOut} busy={busy} onChange={(v) => pick(r, { reachedOut: v })} /></td>
                        <td><Pill label={`Email outreach for ${company}`} value={r.email.yes} auto={r.email.auto} yesText="Sent" busy={busy} title={r.email.auto ? `Sent through Gmail: ${when(r.email.at)}. Click to change.` : undefined} onChange={(v) => pick(r, { email: v })} /></td>
                        <td><Pill label={`Response from ${company}`} value={r.response.yes} auto={r.response.auto} yesText={SHORT[kind || ""] || "Replied"} tone={TONE[kind || ""] || "go"} busy={busy} title={r.response.auto ? `${KIND[kind || ""] || "Reply"} in Gmail: ${when(r.response.at)}. Click to change.` : undefined} onChange={(v) => pick(r, { response: v })} /></td>
                        <td className={`tda-follow${follow?.includes("late") ? " is-late" : follow === "Today" ? " is-due" : ""}`} title={r.followUp ? shortDay(r.followUp) : "They replied: no follow-up"}>{follow ?? <span className="tda-muted">—</span>}</td>
                        <td>{href ? <a className="tda-resume" href={href} target="_blank" rel="noreferrer" title={`Open ${r.resume?.path?.split("/").pop() || "the resume PDF"}`}>
                          <svg aria-hidden="true" viewBox="0 0 16 16"><path d="M4 1.8h5.2L12.5 5v9.2H4zM9 1.8V5h3.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" /></svg>{r.track ? TRACK_LABEL[r.track] || "PDF" : "PDF"}</a> : <span className="tda-muted">—</span>}</td>
                        <td><button type="button" className={`tda-note${r.comment ? " has-note" : ""}`} aria-expanded={open === r.key} title={r.comment || "Add a note"} onClick={() => toggleComment(r)}>
                          <svg aria-hidden="true" viewBox="0 0 16 16"><path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" /></svg><span>{r.comment || "Add note"}</span></button></td>
                      </tr>
                      {open === r.key && (
                        <tr className="tda-comment"><td colSpan={7}>
                          <form onSubmit={(e) => { e.preventDefault(); void saveComment(r); }}>
                            <label htmlFor={`note-${r.key}`}>Note on {company} · {r.title}</label>
                            <textarea id={`note-${r.key}`} value={draft} maxLength={2000} rows={3} autoFocus placeholder="Who you talked to, what's next…" onChange={(e) => setDraft(e.target.value)}
                              onKeyDown={(e) => { if (e.key === "Escape") setOpen(null); if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void saveComment(r); } }} />
                            <div><span className="tda-muted">⌘ Enter to save · Esc to close</span><button type="button" className="apps-link" onClick={() => setOpen(null)}>Cancel</button><button type="submit" className="apps-btn" disabled={busy}>Save</button></div>
                          </form>
                        </td></tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            ))}
          </table>
        </div>
      )}
      <footer className="tda-footer">
        <Link className="tda-all" to="/applied">Everything you applied to →</Link>
        {data && <span className="tda-today-count"><b>{todayCount}</b> applied today</span>}
      </footer>
    </aside>
  );
}
