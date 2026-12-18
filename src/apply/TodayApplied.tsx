import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { getTailorServerBase } from "../utils/tailorServer";
import { TRACK_LABEL } from "./tracks";

/** One application in Today's applied table (GET /applications/applied-recent). */
interface Row { key: string; day: string; appliedAt: string; company: string; title: string; location: string | null; track: string | null; postingUrl: string | null; via: string; reachedOut: boolean }
interface Recent { ok: true; days: number; total: number; reachedOut: number; rows: Row[] }

const DAYS = 7;
const TZ = "America/New_York";
const dayKey = (t: number) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(t));
/** "Today · Fri, Dec 18", "Yesterday · Thu, Dec 17", "Wed, Dec 16". */
function dayLabel(key: string, now = Date.now()) {
  const date = new Date(`${key}T12:00:00Z`).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
  if (key === dayKey(now)) return `Today · ${date}`;
  if (key === dayKey(now - 86_400_000)) return `Yesterday · ${date}`;
  return date;
}
const timeOf = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/**
 * Today's right-hand table: everything you applied to in the last seven days, by day, and for each one whether you reached
 * out to someone on LinkedIn about it. Yes / No is only ever what you clicked; it starts at No.
 * `appliedToday` changes when you apply, so the table re-reads then (and every half minute).
 */
export default function TodayApplied({ appliedToday }: { appliedToday: number | null }) {
  const [data, setData] = useState<Recent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`${getTailorServerBase()}/applications/applied-recent?days=${DAYS}`, { credentials: "include", cache: "no-store" });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok) throw new Error(json?.error || `Could not load applications (${res.status})`);
      setData(json as Recent); setError(null);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }, []);
  useEffect(() => { void load(); }, [load, appliedToday]);
  useEffect(() => { const t = window.setInterval(() => { if (!document.hidden) void load(); }, 30_000); return () => window.clearInterval(t); }, [load]);

  async function setReached(row: Row, reachedOut: boolean) {
    if (row.reachedOut === reachedOut || saving) return;
    const flip = (v: boolean) => setData((d) => d && { ...d, reachedOut: d.reachedOut + (v ? 1 : -1), rows: d.rows.map((r) => r.key === row.key ? { ...r, reachedOut: v } : r) });
    flip(reachedOut); setSaving(row.key);
    try {
      const res = await fetch(`${getTailorServerBase()}/applications/applied-reachout`, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: row.key, reachedOut }) });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok) throw new Error(json?.error || "Not saved");
      setError(null);
    } catch (e) { flip(!reachedOut); setError(`Not saved: ${e instanceof Error ? e.message : String(e)}`); }
    finally { setSaving(null); }
  }

  const days: [string, Row[]][] = [];
  for (const r of data?.rows ?? []) { const last = days.at(-1); if (last?.[0] === r.day) last[1].push(r); else days.push([r.day, [r]]); }

  return (
    <aside className="tda" aria-label="Applications, last 7 days">
      <header className="tda-head">
        <h2>Applied <small>last {DAYS} days</small></h2>
        {data && <p><b>{data.total}</b> applied · <b>{data.reachedOut}</b> reached out</p>}
      </header>
      {error && <p className="tda-error" role="alert">{error}</p>}
      {!data && !error && <p className="tda-empty">Loading…</p>}
      {data && !data.rows.length && <p className="tda-empty">Nothing applied in the last {DAYS} days yet.</p>}
      {data && data.rows.length > 0 && (
        <div className="tda-scroll">
          <table>
            <colgroup><col className="c-co" /><col className="c-role" /><col className="c-where" /><col className="c-at" /><col className="c-yn" /></colgroup>
            <thead><tr><th scope="col">Company</th><th scope="col">Role</th><th scope="col">Location</th><th scope="col">Applied</th><th scope="col" title="Did you reach out to someone on LinkedIn about this application?">Reached out on LinkedIn?</th></tr></thead>
            {days.map(([day, rows]) => (
              <tbody key={day}>
                <tr className="tda-day"><th colSpan={5} scope="colgroup">{dayLabel(day)}<span>{rows.length} applied</span></th></tr>
                {rows.map((r) => (
                  <tr key={r.key} className={r.track ? `tr-${r.track}` : undefined}>
                    <td><span className="tda-co" title={r.company}>{r.track && <i className="td-dot" aria-hidden="true" title={`${TRACK_LABEL[r.track] || r.track} track`} />}{r.company || "Unknown company"}</span></td>
                    <td>{r.postingUrl ? <a className="tda-title" href={r.postingUrl} target="_blank" rel="noreferrer" title={r.title}>{r.title}</a> : <span className="tda-title" title={r.title}>{r.title}</span>}</td>
                    <td className="tda-where" title={r.location || ""}>{r.location || "—"}</td>
                    <td className="tda-at" title={r.via}>{timeOf(r.appliedAt)}</td>
                    <td>
                      <div className="td-yn" role="radiogroup" aria-label={`Reached out on LinkedIn about ${r.company}?`}>
                        <button type="button" role="radio" aria-checked={r.reachedOut} className={r.reachedOut ? "is-yes" : ""} disabled={saving === r.key} onClick={() => void setReached(r, true)}>Yes</button>
                        <button type="button" role="radio" aria-checked={!r.reachedOut} className={!r.reachedOut ? "is-no" : ""} disabled={saving === r.key} onClick={() => void setReached(r, false)}>No</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
        </div>
      )}
      <Link className="tda-all" to="/applied">Everything you applied to →</Link>
    </aside>
  );
}
