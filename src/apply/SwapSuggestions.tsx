// "Better fit for this job" on Matching: bullet swaps from the bank (scripts/swap-store.mjs), shown as before/after
// cards. "Apply" makes them on the server (scripts/resume-builder.mjs applyJobSwaps): the resume is rebuilt with the
// bank's wording, checked like a builder Save (one page, the bullet rules) and kept as this job's resume only if it
// passes. Undo points the job back at the resume it had before.
import { useState } from "react";
import { fetchJson } from "./engine";
import { getTailorServerBase } from "../utils/tailorServer";
import { encodeSwaps, type SwapSuggestion } from "./resumeSwaps";

export interface SwapDone { job: string; previous: string; applied: number }

async function call(op: "apply-swaps" | "undo-swaps", body: object): Promise<{ applied?: number; previous?: string; pdfPath?: string }> {
  const { res, json } = await fetchJson<{ ok?: boolean; error?: string; applied?: number; previous?: string; pdfPath?: string }>(`${getTailorServerBase()}/resume-builder/${op}`, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok || json.ok === false) throw new Error(json.error || `HTTP ${res.status}`);
  return json;
}

const builderLink = (jobId: string, swaps: SwapSuggestion[]) => `/resume_builder?job=${encodeURIComponent(jobId)}${swaps.length ? `&swap=${encodeURIComponent(encodeSwaps(swaps))}` : ""}`;

export default function SwapSuggestions({ jobId, swaps, done, onApplied, onUndone }: {
  jobId: string; swaps: SwapSuggestion[] | null | undefined; done: SwapDone | null;
  onApplied: (done: SwapDone) => void; onUndone: () => void;
}) {
  const [busy, setBusy] = useState<"" | "apply" | "undo">("");
  const [error, setError] = useState("");
  const list = swaps ?? [];
  const mine = done && done.job === jobId ? done : null;
  if (!mine && !list.length) return null;
  const apply = async () => {
    if (busy) return;
    setBusy("apply"); setError("");
    try {
      const r = await call("apply-swaps", { jobUrl: jobId, swaps: list.map((s) => ({ role: s.role, drop: s.drop.ac_id, add: s.add.ac_id, facet: s.add.facet })) });
      onApplied({ job: jobId, previous: String(r.previous), applied: Number(r.applied) || list.length });
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(""); }
  };
  const undo = async () => {
    if (busy || !mine) return;
    setBusy("undo"); setError("");
    try { await call("undo-swaps", { jobUrl: jobId, to: mine.previous }); onUndone(); }
    catch (e) { setError(`Not undone: ${e instanceof Error ? e.message : String(e)}`); }
    finally { setBusy(""); }
  };
  const n = list.length;
  return <section className="ov-swaps" aria-label="Better fit for this job">
    {mine && <div className="ov-swaps-done" role="status">
      <span><b>✓ {mine.applied === 1 ? "1 swap made" : `${mine.applied} swaps made`}.</b> This job's resume was rebuilt, checked (one page) and saved.</span>
      <span className="ov-swaps-done-actions"><a className="apps-link" href={builderLink(jobId, [])}>Open in builder ↗</a><button type="button" className="apps-btn" onClick={() => void undo()} disabled={Boolean(busy)}>{busy === "undo" ? "Undoing…" : "Undo"}</button></span>
    </div>}
    {n > 0 && <>
      <div className="ov-swaps-head"><h2>{mine ? "More for this job" : "Better fit for this job"}</h2><small>{n === 1 ? "1 swap" : `${n} swaps`}</small></div>
      <p className="jm-muted">True bullets from your bank that show what this posting asks for. Apply rebuilds this job's resume and keeps it only if it still fits one page.</p>
      {list.map((s, i) => <article className="ov-swap" key={i} aria-label={`Swap for ${s.label}`}>
        <header><b>{s.label}</b><span className="ov-swap-chips">{s.closes.map((c) => <em key={c}>+ {c}</em>)}</span></header>
        <div className="ov-swap-cols">
          <div className="ov-swap-out"><span className="ov-swap-tag">On your resume now</span><p>{s.drop.text}</p></div>
          <div className="ov-swap-in"><span className="ov-swap-tag">Swap in</span><p>{s.add.text}</p></div>
        </div>
      </article>)}
      <div className="ov-swaps-foot">
        <a className="apps-link" href={builderLink(jobId, list)}>Edit in builder instead ↗</a>
        <button type="button" className="apps-btn ov-swap-apply" onClick={() => void apply()} disabled={Boolean(busy)} aria-busy={busy === "apply"}>{busy === "apply" ? "Rebuilding the resume…" : n === 1 ? "Apply this swap" : `Apply all ${n} swaps`}</button>
      </div>
    </>}
    {error && <p className="ov-swaps-error" role="alert">{error}</p>}
  </section>;
}
