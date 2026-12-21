import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { getTailorServerBase } from "../utils/tailorServer";
import { sendToExtension } from "./companionLink";
import { fetchJson, getJson } from "./engine";
import "./answers.css";

type Value = string | number | boolean | string[];
interface SavedAnswer {
  id: string;
  label: string;
  fieldType: string;
  options: string[];
  value: Value;
  scope: "company" | "global";
  company: string | null;
  companyKey: string | null;
  title: string | null;
  jobUrl: string | null;
  source: string;
  createdAt: string;
  updatedAt: string;
  revokedAt: string | null;
}
const PAGE_SIZE = 50;
const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);

function answerText(value: Value): string {
  if (Array.isArray(value)) return value.join("\n");
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return String(value);
}

function editedValue(original: Value, draft: string): Value {
  if (typeof original === "boolean") return draft === "Yes";
  if (Array.isArray(original)) return draft.split("\n").map((line) => line.trim()).filter(Boolean);
  if (typeof original === "number") return Number(draft);
  return draft.trim();
}

function AnswerEditor({ answer, busy, onCancel, onSave }: {
  answer: SavedAnswer;
  busy: boolean;
  onCancel: () => void;
  onSave: (value: Value) => void;
}) {
  const [draft, setDraft] = useState(answerText(answer.value));
  const boolean = typeof answer.value === "boolean";
  const numeric = typeof answer.value === "number";
  const choices = boolean ? ["Yes", "No"] : typeof answer.value === "string" && answer.options.includes(draft) ? answer.options : [];
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (draft.trim()) onSave(editedValue(answer.value, draft));
  };
  return <form className="answers-edit" onSubmit={submit}>
    <label>
      Answer
      {choices.length > 0
        ? <select value={draft} onChange={(event) => setDraft(event.target.value)}>{choices.map((choice) => <option key={choice}>{choice}</option>)}</select>
        : numeric
          ? <input autoFocus type="number" step="any" required value={draft} onChange={(event) => setDraft(event.target.value)} />
          : <textarea autoFocus rows={4} required maxLength={6000} value={draft} onChange={(event) => setDraft(event.target.value)} />}
    </label>
    {Array.isArray(answer.value) && <small>Enter one choice per line.</small>}
    <div className="answers-actions">
      <button type="submit" className="answers-primary" disabled={busy || !draft.trim()}>Save answer</button>
      <button type="button" disabled={busy} onClick={onCancel}>Cancel</button>
    </div>
  </form>;
}

async function mutateAnswer(path: "edit" | "remove", body: object) {
  const { res, json } = await fetchJson(`${getTailorServerBase()}/answers/memory/${path}`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok || json.ok !== true) throw new Error(json.error || `HTTP ${res.status}`);
}

function dateLabel(iso: string) {
  const date = new Date(iso);
  return Number.isFinite(date.getTime()) ? date.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "";
}

export default function AnswersPage({ header }: { header?: ReactNode }) {
  const [answers, setAnswers] = useState<SavedAnswer[] | null>(null);
  const [showDeleted, setShowDeleted] = useState(false);
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    let active = true;
    void getJson<{ answers: SavedAnswer[] }>("/answers/memory?deleted=1").then(
      (data) => { if (active) setAnswers(data.answers); },
      (failure: unknown) => { if (active) setError(errorMessage(failure)); },
    );
    return () => { active = false; };
  }, [refresh]);

  const run = async (action: () => Promise<string>, refreshOnFailure = false) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      setNotice(await action());
      setRefresh((current) => current + 1);
      setEditing(null);
    } catch (failure) {
      setError(errorMessage(failure));
      if (refreshOnFailure) setRefresh((current) => current + 1);
    } finally {
      setBusy(false);
    }
  };
  const changeAnswer = (path: "edit" | "remove", body: object, message: string) => void run(async () => {
    await mutateAnswer(path, body);
    void sendToExtension("SYNC_ANSWER_MEMORY", 7000).catch(() => {});
    return message;
  });
  const importAnswers = () => void run(async () => {
    const companion = await sendToExtension("PING", 3000);
    if (!companion.answerImport) throw new Error("Import requires Companion 2.5.2 or newer. Update the extension and refresh this page.");
    const { imported = 0, existing = 0, skipped = 0 } = await sendToExtension("IMPORT_ANSWER_MEMORY", 90_000);
    if (!(imported + existing + skipped)) return "No local answers found.";
    return `${imported} imported · ${existing} already in Atriveo · ${skipped} skipped`;
  }, true);

  const needle = query.trim().toLocaleLowerCase();
  const shown = (answers ?? []).filter((answer) => Boolean(answer.revokedAt) === showDeleted &&
    (!needle || [answer.label, answerText(answer.value), answer.company, answer.companyKey, answer.title]
      .some((text) => text?.toLocaleLowerCase().includes(needle))));

  return <div className="rv-page answers-page">
    <header>{header}</header>
    <main className="answers-main">
      <div className="answers-title">
        <h1>Answers</h1>
        <button type="button" className="answers-primary" disabled={busy} onClick={importAnswers}>Import local answers</button>
      </div>
      <div className="answers-toolbar">
        <label className="answers-search">
          <span>Search answers</span>
          <input type="search" placeholder="Question, answer or company" value={query} onChange={(event) => { setQuery(event.target.value); setLimit(PAGE_SIZE); }} />
        </label>
        <label className="answers-toggle">
          <input type="checkbox" checked={showDeleted} onChange={(event) => { setShowDeleted(event.target.checked); setLimit(PAGE_SIZE); setEditing(null); }} />
          Show deleted
        </label>
      </div>
      {(notice || busy) && <p role="status" className="answers-status">{busy ? "Working…" : notice}</p>}
      {error && <div className="answers-error" role="alert">
        {error}
        {!answers && <button type="button" onClick={() => { setError(""); setRefresh((current) => current + 1); }}>Retry</button>}
      </div>}
      {!answers && !error && <p role="status" className="answers-status">Loading saved answers…</p>}
      {answers && <p className="answers-status">{shown.length ? `${shown.length} ${showDeleted ? "deleted" : "saved"} ${shown.length === 1 ? "answer" : "answers"}` : needle ? "No matching answers." : showDeleted ? "No deleted answers." : "No saved answers yet."}</p>}
      <ul className="answers-list">
        {shown.slice(0, limit).map((answer) => {
          const company = answer.company || answer.companyKey;
          const job = [answer.company, answer.title].filter(Boolean).join(" · ");
          const source = answer.source === "local_import" ? "Local import" : "Companion";
          const scope = answer.scope === "company" ? company || "Company only" : "All companies";
          const date = dateLabel(answer.updatedAt || answer.createdAt);
          return <li className="answers-card" key={answer.id}>
            <div className="answers-meta">
              <span>{scope}</span>
              <span>{source}{date && <> · <time dateTime={answer.updatedAt || answer.createdAt}>{date}</time></>}</span>
            </div>
            <h2>{answer.label}</h2>
            {editing === answer.id
              ? <AnswerEditor key={answer.id} answer={answer} busy={busy} onCancel={() => setEditing(null)}
                onSave={(value) => changeAnswer("edit", { id: answer.id, value }, "Answer saved.")} />
              : <>
                <p className="answers-value">{answerText(answer.value)}</p>
                <div className="answers-card-footer">
                  <span>{answer.jobUrl && /^https?:\/\//i.test(answer.jobUrl)
                    ? <a href={answer.jobUrl} target="_blank" rel="noreferrer">{job || "Original job posting"}</a> : job}</span>
                  <div className="answers-actions">
                    {answer.revokedAt
                      ? <button type="button" disabled={busy} onClick={() => changeAnswer("remove", { id: answer.id, restore: true }, "Answer restored.")}>Restore</button>
                      : <>
                        <button type="button" disabled={busy} onClick={() => setEditing(answer.id)}>Edit</button>
                        <button type="button" disabled={busy} onClick={() => changeAnswer("remove", { id: answer.id }, "Answer deleted. You can restore it under Show deleted.")}>Delete</button>
                      </>}
                  </div>
                </div>
              </>}
          </li>;
        })}
      </ul>
      {shown.length > limit && <button type="button" onClick={() => setLimit((current) => current + PAGE_SIZE)}>Show more</button>}
    </main>
  </div>;
}
