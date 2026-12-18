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

function YesNo({ label, value, auto, title, busy, onChange }: { label: string; value: boolean; auto?: boolean; title?: string; busy: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className={`td-yn${auto ? " is-auto" : ""}`} role="radiogroup" aria-label={label} title={title}>
      <button type="button" role="radio" aria-checked={value} className={value ? "is-yes" : ""} disabled={busy} onClick={() => onChange(true)}>Yes</button>
      <button type="button" role="radio" aria-checked={!value} className={!value ? "is-no" : ""} disabled={busy} onClick={() => onChange(false)}>No</button>
    </div>
  );
}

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

  return (
    <aside className="tda" aria-label="Applications, last 7 days">
      <header className="tda-head">
        <h2>Applied <small>last {DAYS} days</small></h2>
        {data && <p><b>{data.total}</b> applied · <b>{data.reachedOut}</b> reached out on LinkedIn · <b>{data.rows.filter((r) => r.response.yes).length}</b> responses</p>}
      </header>
      {error && <p className="tda-error" role="alert">{error}</p>}
      {!data && !error && <p className="tda-empty">Loading…</p>}
      {data && !data.rows.length && <p className="tda-empty">Nothing applied in the last {DAYS} days yet.</p>}
      {data && data.rows.length > 0 && (
        <div className="tda-scroll">
          <table>
            <colgroup><col className="c-co" /><col className="c-role" /><col className="c-at" /><col className="c-yn" /><col className="c-yn" /><col className="c-yn" /><col className="c-follow" /><col className="c-resume" /><col className="c-note" /></colgroup>
            <thead><tr>
              <th scope="col">Company</th><th scope="col">Role</th><th scope="col">Applied</th>
              <th scope="col" title="Did you reach out to someone on LinkedIn about this application? Only your click sets it.">LinkedIn outreach</th>
              <th scope="col" title="An email you sent about this job through Atriveo's Gmail (Outreach or Network). Your click overrides it.">Email outreach</th>
              <th scope="col" title="A reply from the employer that Atriveo read in Gmail, or a reply to your outreach email. Your click overrides it.">Response</th>
              <th scope="col" title="Seven days after your latest step: applying, reaching out on LinkedIn, or an email. None once they replied.">Follow up</th>
              <th scope="col">Résumé</th><th scope="col">Comment</th>
            </tr></thead>
            {days.map(([day, rows]) => (
              <tbody key={day}>
                <tr className="tda-day"><th colSpan={9} scope="colgroup">{dayLabel(day)}<span>{rows.length} applied</span></th></tr>
                {rows.map((r) => {
                  const href = resumeHref(r), busy = saving === r.key;
                  return (
                    <Fragment key={r.key}>
                      <tr className={`${r.track ? `tr-${r.track}` : ""}${open === r.key ? " is-open" : ""}`}>
                        <td><span className="tda-co" title={r.company}>{r.track && <i className="td-dot" aria-hidden="true" title={`${TRACK_LABEL[r.track] || r.track} track`} />}{r.company || "Unknown company"}</span></td>
                        <td title={`${r.title}${r.location ? ` · ${r.location}` : ""}`}>
                          {r.postingUrl ? <a className="tda-title" href={r.postingUrl} target="_blank" rel="noreferrer">{r.title}</a> : <span className="tda-title">{r.title}</span>}
                          {r.location && <small className="tda-where">{r.location}</small>}
                        </td>
                        <td className="tda-at" title={r.via}>{timeOf(r.appliedAt)}</td>
                        <td><YesNo label={`LinkedIn outreach for ${r.company}`} value={r.reachedOut} busy={busy} onChange={(v) => pick(r, { reachedOut: v })} /></td>
                        <td><YesNo label={`Email outreach for ${r.company}`} value={r.email.yes} auto={r.email.auto} busy={busy} title={r.email.auto ? `Sent through Gmail: ${when(r.email.at)}` : undefined} onChange={(v) => pick(r, { email: v })} /></td>
                        <td><YesNo label={`Response from ${r.company}`} value={r.response.yes} auto={r.response.auto} busy={busy} title={r.response.auto ? `${KIND[r.response.kind || ""] || "Reply"} in Gmail: ${when(r.response.at)}` : undefined} onChange={(v) => pick(r, { response: v })} /></td>
                        <td className={`tda-follow${r.followUp && r.followUp < today ? " is-late" : r.followUp === today ? " is-due" : ""}`}>{r.followUp ? (r.followUp === today ? "Today" : shortDay(r.followUp)) : "—"}</td>
                        <td>{href ? <a className="tda-resume" href={href} target="_blank" rel="noreferrer" title={r.resume?.path?.split("/").pop() || "Resume PDF"}>{r.track ? `${TRACK_LABEL[r.track] || ""} PDF` : "PDF"} ↗</a> : <span className="tda-muted">—</span>}</td>
                        <td><button type="button" className={`tda-note${r.comment ? " has-note" : ""}`} aria-expanded={open === r.key} title={r.comment || "Add a comment"} onClick={() => toggleComment(r)}>{r.comment || "+ Comment"}</button></td>
                      </tr>
                      {open === r.key && (
                        <tr className="tda-comment"><td colSpan={9}>
                          <form onSubmit={(e) => { e.preventDefault(); void saveComment(r); }}>
                            <label htmlFor={`note-${r.key}`}>Comment on {r.company} · {r.title}</label>
                            <textarea id={`note-${r.key}`} value={draft} maxLength={2000} rows={3} autoFocus placeholder="Who you talked to, what's next…" onChange={(e) => setDraft(e.target.value)}
                              onKeyDown={(e) => { if (e.key === "Escape") setOpen(null); if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void saveComment(r); } }} />
                            <div><button type="button" className="apps-link" onClick={() => setOpen(null)}>Cancel</button><button type="submit" className="apps-btn" disabled={busy}>Save</button></div>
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
      <Link className="tda-all" to="/applied">Everything you applied to →</Link>
    </aside>
  );
}
