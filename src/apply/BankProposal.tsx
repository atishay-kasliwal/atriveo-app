import { useState } from "react";
import { AgentMark } from "./AgentMark";
import { decideBankProposal, type WfBankProposal } from "./agentWorkflow";
import "./bank-proposal.css";

// One wording Dots or Muse proposed for a resume bank bullet (docs/agent-workflow.md#resume-bank): the wording now, struck,
// the new one, the agent's reason and score, and Use it / Not this. Shown on the Agents page and on the Bank page.
// compact (the Agents page box): the old wording moves into the tooltip and the text is clamped, so the buttons always show.
const name = (a: string) => a.replace(/^./, (c) => c.toUpperCase());
const owner = (n: string) => (/s$/i.test(n) ? `${n}'` : `${n}'s`);

export default function BankProposal({ p, onDone, onOpen, compact = false }: { p: WfBankProposal; onDone: () => void; onOpen?: (acId: string) => void; compact?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const act = async (action: "use" | "skip") => {
    setBusy(true); setError("");
    try { await decideBankProposal(p.id, action); onDone(); } catch (e) { setError(e instanceof Error ? e.message : "That didn't work. Try again."); } finally { setBusy(false); }
  };
  return (
    <article className={`bp-card${compact ? " is-compact" : ""}`} aria-label={`${owner(name(p.agent))} wording for ${p.employer} ${p.acId}`}>
      <header className="bp-head">
        <AgentMark agent={p.agent} size={16} />
        <b>{p.employer}</b>
        {onOpen ? <button type="button" className="bp-id" onClick={() => onOpen(p.acId)}>{p.acId}</button> : <span className="bp-id">{p.acId}</span>}
        <span className="bp-score" title="Rubric score, out of 10">{p.oldScore != null ? `${p.oldScore} → ` : ""}{p.score}</span>
      </header>
      {compact ? null : <p className="bp-old"><del>{p.oldText}</del></p>}
      <p className="bp-new" title={compact ? `Now: ${p.oldText}\n\nNew: ${p.text}` : undefined}>{p.text}</p>
      <p className="bp-why" title={compact ? p.why : undefined}>{name(p.agent)}: {p.why}{p.skill ? ` · names ${p.skill}` : ""}</p>
      {error ? <p className="bp-error" role="alert">{error}</p> : null}
      <div className="bp-actions">
        <button type="button" className="bp-use" disabled={busy} onClick={() => void act("use")}>Use it</button>
        <button type="button" className="bp-skip" disabled={busy} onClick={() => void act("skip")}>Not this</button>
      </div>
    </article>
  );
}
