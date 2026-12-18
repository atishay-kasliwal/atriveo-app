import OutreachPanel from "./OutreachPanel";
import { outreachApi, useOutreachList, type OutreachTarget } from "./outreach";
import JobCard, { ago, useLayout } from './JobCard';
import { placeRank } from '../../scripts/place.mjs';
import { setNearOnly, useNearOnly, usePlace } from './place';
import HerePill from './HerePill';
import NearMePill from './NearMePill';
import { platformOf } from './platform';
import { cloneElement, isValidElement, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import OpenFillQueue from "./OpenFillQueue";
import ApplicationReview from "./ApplicationReview";
import ResumeDownloadLink from "../components/ResumeDownloadLink";
import PdfPreviewModal from "../components/PdfPreviewModal";
import { postAction, when } from "./engine";
import { CompanionNotReady, companionIsConnected, companionProblem, openWithApplicationCompanion, warmApplicationCompanion, type CompanionJob } from "./applicationCompanion";
import { discardNow, dismissJobs, markJobsApplied } from "./discard";
import { adjustCounts, loadDetails, refreshFillable, refreshLinkedin, refreshReady, useCardDetails, useFillableQueue, useLinkedinQueue, useReadyQueue, type ManualApp, type QueuedApp, type ReadyApp, type ResumeEta, type ResumeMatch, type ResumeReadyState } from "./reviewQueue";
import { GOALS, readPref, streakOf, useApplyHistory, useAppliedToday, useSprint, writePref } from "./todayGoal";
import TodayApplied from "./TodayApplied";
import { useExclusions } from "../hooks/useExclusions";
import { TRACK_LABEL } from "./tracks";
import { getTailorServerBase } from "../utils/tailorServer";
import "../styles/applications.css";
import LoopsDoNow from "./LoopsDoNow";
import { loadTodaysPicks, type TodayPick } from "./agentWorkflow";
import "./review-pages.css";
import "./today.css";

// Today: every application waiting for you, five at a time, the ones you can apply to now first. Their main
// button is Open & Fill: a form the engine verified opens armed with those answers; any other (answers approved,
// or every question answered or drafted) opens its job page, where Apply with Atriveo (the toolbar button) fills
// it live and shows each answer, drafts included, in its side panel. You always click Submit. Applications with
// a required question nobody has answered aren't shown: answering in the console was retired.

type Kind = "you_submit" | "approve" | "fill" | "drafted" | "linkedin";
interface Item { resumeSha256?: string | null; resumeMatch?: ResumeMatch | null; readyState?: ResumeReadyState | null; resumeEta?: ResumeEta; resumeReady?: boolean; easyApply?: boolean; resumePath?: string | null; track?: string | null; location?: string | null; score?: number | null; age?: string | null; id: string; kind: Kind; company: string; title: string; ats: string | null; url?: string; updatedAt: string; priorityTags?: string[]; ready?: ReadyApp | ManualApp; queued?: QueuedApp }



/** The mood bar: one track at a time (keys 1–7), or Mixed, which takes the tracks in turn. */
type TrackFilter = "all" | "mixed" | keyof typeof TRACK_LABEL;
const TRACK_FILTERS: TrackFilter[] = ["all", ...Object.keys(TRACK_LABEL), "mixed"];
/** What you do with it: Open & Fill (you submit, approve, approved or drafted answers) or On LinkedIn. */
type KindFilter = "all" | "fill" | "linkedin";
const KIND_OF: Record<Kind, KindFilter> = { you_submit: "fill", approve: "fill", fill: "fill", drafted: "fill", linkedin: "linkedin" };
const KIND_LABEL: Record<Exclude<KindFilter, "all">, string> = { fill: "Applications", linkedin: "On LinkedIn" };

/** The tracks in turn (a SWE, an AI, a Data Analyst…), each in its own order; untracked jobs keep their place in the turn. */
function interleave<T extends { track?: string | null }>(list: T[]): T[] {
  const groups = new Map<string, T[]>();
  for (const i of list) { const k = i.track && TRACK_LABEL[i.track] ? i.track : "other"; groups.set(k, [...(groups.get(k) ?? []), i]); }
  const out: T[] = [];
  for (let round = 0; out.length < list.length; round++) for (const g of groups.values()) if (g[round]) out.push(g[round]!);
  return out;
}

/** General resumes, one per track (scripts/general-resumes.mjs builds them into the resume folder's general/). */
const GENERAL_RESUMES: Array<{ track: keyof typeof TRACK_LABEL; folder: string }> = [
  { track: "software-engineer", folder: "Software Engineer" }, { track: "ai-engineer", folder: "AI Engineer" }, { track: "data-analytics", folder: "Data Analyst" },
  { track: "data-science", folder: "Data Scientist" }, { track: "forward-deployed", folder: "Forward Deployed Engineer" },
];

/** "Resume in ~10 min": the server's estimate for a resume that isn't ready yet. */
function etaLabel(eta?: ResumeEta): { text: string; title: string } {
  const t = (m: number | null) => (m == null ? "" : m >= 60 ? `~${Math.round(m / 60)} h` : `~${m} min`);
  switch (eta?.state) {
    case "syncing": return { text: "Resume syncing · ~1 min", title: "Built; on its way to the server so Fill can attach it." };
    case "building": return { text: `Resume building · ${t(eta.minutes)}`, title: "A resume worker is building it now (time from its recent pace)." };
    case "queued": return { text: `Resume in ${t(eta.minutes)}`, title: `${eta.ahead ?? 0} ahead of it in the resume queue, at the worker's recent pace.` };
    case "failed": return { text: "Resume failed", title: "The resume couldn't be built. Request it again from the Atriveo panel, or use a general resume." };
    case "not_queued": return { text: "Resume not queued", title: "No resume is queued for this job yet." };
    default: return { text: "Resume not ready", title: "The tailored resume isn't on the server yet. This card moves up once it's ready." };
  }
}

/** Postings older than this have no freshness left on the bar. */
const agentName = (a: string) => a.replace(/^./, (c) => c.toUpperCase());



const STAGE: Record<Kind, { label: string; tone: string }> = {
  you_submit: { label: "You submit", tone: "go" },
  approve: { label: "Approve to submit", tone: "go" },
  fill: { label: "Answers approved", tone: "info" },
  drafted: { label: "Answers drafted", tone: "info" },
  linkedin: { label: "On LinkedIn", tone: "info" },
};

export default function TodayPage({ header }: { header?: React.ReactNode }) {
  const outreach = useOutreachList();
  const [outreachTarget, setOutreachTarget] = useState<OutreachTarget | null>(null);
  const queue = useFillableQueue(60_000);
  const ready = useReadyQueue(60_000);
  const linkedin = useLinkedinQueue(300_000);
  const detail = useCardDetails();
  const layout = useLayout();
  const { mobile } = layout;
  // A wide screen shows two cards and gives the rest of the width to the applied table on the right.
  const showApplied = !mobile && layout.columns >= 4;
  const columns = showApplied ? 2 : layout.columns;
  const rows = showApplied ? 1 : layout.rows;
  const perPage = columns * rows;
  const [queueRunning, setQueueRunning] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [review, setReview] = useState<{ id: string; updatedAt: string; company: string; mode: "answers" | "resume" } | null>(null);
  const [page, setPage] = useState(0);
  const [done, setDone] = useState<Record<string, string>>({});
  // Later is remembered in this browser for a week, so a refresh keeps those cards at the end.
  const [laterAt, setLaterAt] = useState<Record<string, number>>(() => Object.fromEntries(Object.entries(readPref<Record<string, number>>("later", {})).filter(([, at]) => at > Date.now() - 7 * 86_400_000)));
  const later = useMemo(() => Object.keys(laterAt), [laterAt]);
  const place = usePlace();
  const nearOnly = useNearOnly();
  const [busy, setBusy] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState("");
  const [confirmAll, setConfirmAll] = useState<"approve" | "fill" | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  // The tailored resume of a card with no application (On LinkedIn), shown from its file.
  const [pdf, setPdf] = useState<string | null>(null);
  const [track, setTrack] = useState<TrackFilter>(() => { const t = readPref<string>("track", "all"); return (TRACK_FILTERS as string[]).includes(t) ? t as TrackFilter : "all"; });
  const [kind, setKind] = useState<KindFilter>(() => { const k = readPref<string>("kind", "all"); return ["all", "fill", "linkedin"].includes(k) ? k as KindFilter : "all"; });
  const [goal, setGoal] = useState<number>(() => { const g = readPref<number>("goal", 15); return GOALS.includes(g) ? g : 15; });
  const [focus, setFocus] = useState(0);
  // Search: cards whose company (or job title) has these words, on top of the track and kind filters.
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const goalDay = useAppliedToday();
  // Today's picks (docs/agent-workflow.md#todays-picks): the jobs Dots or Muse picked and you approved come first, with
  // their reason; the skips you approved wait behind "Skipped by agents" (never discarded). Read every 5 minutes.
  const [agentPicks, setAgentPicks] = useState<{ picks: TodayPick[]; skips: TodayPick[] }>({ picks: [], skips: [] });
  const [showAgentSkips, setShowAgentSkips] = useState(false);
  useEffect(() => {
    let live = true;
    const read = () => { if (document.visibilityState === "visible") loadTodaysPicks().then((r) => { if (live) setAgentPicks({ picks: r.picks ?? [], skips: r.skips ?? [] }); }, () => {}); };
    read();
    const t = window.setInterval(read, 300_000);
    document.addEventListener("visibilitychange", read);
    return () => { live = false; window.clearInterval(t); document.removeEventListener("visibilitychange", read); };
  }, []);
  const pickOf = useMemo(() => new Map(agentPicks.picks.map((p, i) => [p.id, { ...p, rank: i }])), [agentPicks]);
  const agentSkipOf = useMemo(() => new Map(agentPicks.skips.map((p) => [p.id, p])), [agentPicks]);
  const history = useApplyHistory(84);
  const streak = history ? streakOf(history, goalDay.applied ?? 0) : null;
  const sprint = useSprint(goalDay.applied);
  // Companies you don't want now (your account's list, shared with the job feed's Settings): their cards stay off Today until you remove them.
  const { exclusions, loaded: skipsLoaded, excludeCompany, removeExclusion } = useExclusions();
  const [skipOpen, setSkipOpen] = useState(false);
  const [resumesOpen, setResumesOpen] = useState(false);
  const [skipDraft, setSkipDraft] = useState("");
  // The engine and resume workers skip the same companies (company rules), so nothing more is queued or applied to.
  const skipKey = JSON.stringify(exclusions.companies);
  const [syncedSkips, setSyncedSkips] = useState<string | null>(null);
  useEffect(() => {
    if (!skipsLoaded || skipKey === syncedSkips) return;
    const t = setTimeout(() => { void postAction({ action: "skip_companies", companies: exclusions.companies }).then((r) => { if (r.ok) setSyncedSkips(skipKey); }); }, 1500);
    return () => clearTimeout(t);
  }, [skipKey, syncedSkips, skipsLoaded]); // eslint-disable-line react-hooks/exhaustive-deps
  const skipped = (company: string) => { const co = company.toLowerCase(); return exclusions.companies.some((c) => co.includes(c)); };
  // A new mood starts at the top: first page, first card, nothing selected.
  const pick = (next: { track?: TrackFilter; kind?: KindFilter; query?: string; near?: boolean }) => {
    if (next.track !== undefined) { setTrack(next.track); writePref("track", next.track); }
    if (next.near !== undefined) setNearOnly(next.near);
    if (next.kind !== undefined) { setKind(next.kind); writePref("kind", next.kind); }
    if (next.query !== undefined) setQuery(next.query);
    setPage(0); setFocus(0); setSelectedIds([]);
  };
  useEffect(() => { if (!notice) return; const t = setTimeout(() => setNotice(""), 7000); return () => clearTimeout(t); }, [notice]);

  const everything = useMemo<Item[]>(() => {
    const manual = ready.data?.manual ?? [];
    const manualIds = new Set(manual.map((r) => r.id));
    const fromReady = (r: ReadyApp, kind: Kind): Item => ({ id: r.id, kind, company: r.company, title: r.title, ats: r.ats, url: r.url, updatedAt: r.updatedAt, priorityTags: r.priorityTags, ready: r,
      location: r.location, score: r.score ?? null, track: r.track ?? null, age: r.postedAt ?? r.foundAt ?? r.createdAt ?? null, resumeReady: r.resumeReady, resumeMatch: r.resumeMatch ?? null, readyState: r.readyState ?? null });
    const fromQueue = (q: QueuedApp): Item => ({ id: q.id, kind: !q.n ? "fill" : "drafted", company: q.company ?? "", title: q.title ?? "", ats: q.ats ?? null, url: q.url ?? undefined, updatedAt: q.updatedAt, priorityTags: q.priorityTags, queued: q,
      location: q.location ?? null, score: q.score ?? null, track: q.track ?? null, age: q.postedAt ?? q.foundAt ?? q.createdAt ?? null, resumeReady: q.resumeReady, resumeEta: q.resumeEta, resumeMatch: q.resumeMatch ?? null, readyState: q.readyState ?? null });
    // You submit, then approve, then Open & Fill (approved or drafted alike) and LinkedIn;
    // within each, near you first (your states, then remote / US-wide), then the newest posting, then the best match.
    const order: Record<Kind, number> = { you_submit: 0, approve: 1, fill: 2, drafted: 2, linkedin: 2 };
    const all = [
      ...manual.map((r) => fromReady(r, "you_submit")),
      ...(ready.data?.ready ?? []).filter((r) => !manualIds.has(r.id)).map((r) => fromReady(r, "approve")),
      ...(queue.data?.fillable ?? []).map(fromQueue),
      // LinkedIn postings: no application (the engine never applies on LinkedIn); same score, place and age.
      ...(linkedin.data?.linkedin ?? []).map((l): Item => ({ id: l.id, kind: "linkedin", company: l.company, title: l.title, ats: null, url: l.url,
        updatedAt: l.foundAt ?? "", location: l.location, score: l.score, track: l.track, age: l.postedAt ?? l.foundAt, resumePath: l.resumePath ?? null, resumeSha256: l.resumeSha256 ?? null, easyApply: l.applyType === "easy_apply", resumeReady: l.resumeReady, resumeEta: l.resumeEta, resumeMatch: l.resumeMatch ?? null, readyState: l.readyState ?? null })),
    ];
    return all
      // The resume facts of the cards on screen, loaded with them (the lists come without).
      // The list alone decides the order (resumeReady), so cards don't move as these arrive.
      .map((i) => { const d = detail[i.id]; return d ? { ...i, resumeMatch: d.resumeMatch, readyState: d.readyState, resumeEta: d.resumeEta ?? i.resumeEta } : i; })
      .filter((i) => done[i.id] !== i.updatedAt && !skipped(i.company) && (showAgentSkips || !agentSkipOf.has(i.id)))
      // Easy Apply postings (LinkedIn's own form) come after everything you can fill on a company's site.
      // Ready to apply first: a card whose resume isn't on the server yet waits behind every one that is.
      // Your approved picks first, in the agent's order (a pick you put off with Later still goes last).
      .sort((a, b) => Number(later.includes(a.id)) - Number(later.includes(b.id)) || (pickOf.get(a.id)?.rank ?? 1e6) - (pickOf.get(b.id)?.rank ?? 1e6) || Number(a.resumeReady === false) - Number(b.resumeReady === false) || (order[a.kind] + (a.easyApply ? 0.5 : 0)) - (order[b.kind] + (b.easyApply ? 0.5 : 0))
        || placeRank(b.location, place) - placeRank(a.location, place) || (b.age ?? "").localeCompare(a.age ?? "") || (b.score ?? -1) - (a.score ?? -1));
  }, [ready.data, queue.data, linkedin.data, detail, done, later, exclusions, place, pickOf, agentSkipOf, showAgentSkips]); // eslint-disable-line react-hooks/exhaustive-deps
  // Counts on each pill: a track's count follows the chosen kind, and a kind's count follows the chosen track.
  const inTrack = (i: Item, t: TrackFilter) => t === "all" || t === "mixed" || i.track === t;
  const inKind = (i: Item, k: KindFilter) => k === "all" || KIND_OF[i.kind] === k;
  // Near me: only the starred cards (placeRank > 0). Counts on the other pills follow it, as they follow each other.
  const isNear = (i: Item) => placeRank(i.location, place) > 0;
  const inNear = (i: Item, on: boolean) => !on || isNear(i);
  // Every word has to appear in the company or the title ("goo eng" finds Google's engineer jobs).
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const found = useMemo(() => words.length ? everything.filter((i) => { const text = `${i.company} ${i.title}`.toLowerCase(); return words.every((w) => text.includes(w)); }) : everything, [everything, query]); // eslint-disable-line react-hooks/exhaustive-deps
  const items = useMemo(() => {
    const list = found.filter((i) => inTrack(i, track) && inKind(i, kind) && inNear(i, nearOnly));
    if (track !== "mixed") return list;
    // Mixed keeps Later cards last.
    const later_ = list.filter((i) => later.includes(i.id));
    return [...interleave(list.filter((i) => !later.includes(i.id))), ...later_];
  }, [found, track, kind, later, nearOnly, place]); // eslint-disable-line react-hooks/exhaustive-deps

  // The resume folder, from any tailored resume's path (general resumes sit in its general/ folder).
  const resumeRoot = useMemo(() => { const p = (linkedin.data?.linkedin ?? []).find((l) => l.resumePath?.includes("/tailored-resumes/"))?.resumePath; return p ? p.slice(0, p.indexOf("/tailored-resumes/") + "/tailored-resumes".length) : null; }, [linkedin.data]);
  const generalPath = (folder: string) => resumeRoot ? `${resumeRoot}/general/${folder}/Atishay Kasliwal.pdf` : null;
  const pages = Math.max(1, Math.ceil(items.length / perPage));
  const current = Math.min(page, pages - 1);
  const shown = items.slice(current * perPage, (current + 1) * perPage);
  // Resume Match, Resume Ready and the resume ETA of the cards on screen, again whenever the lists reload.
  // (Kind, link and ATS come with the light lists, so Select all and Open & Fill don't wait for every card.)
  const detailIds = shown.filter((i) => i.queued || i.kind === "linkedin").map((i) => i.id);
  const detailKey = `${detailIds.join(",")}|${queue.data?.generatedAt ?? ""}|${linkedin.data?.generatedAt ?? ""}`;
  useEffect(() => { if (detailIds.length) void loadDetails(detailIds); }, [detailKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const kindCount = (k: KindFilter) => found.filter((i) => inTrack(i, track) && inKind(i, k) && inNear(i, nearOnly)).length;
  const trackCount = (t: TrackFilter) => found.filter((i) => inTrack(i, t) && inKind(i, kind) && inNear(i, nearOnly)).length;
  const nearCount = found.filter((i) => inTrack(i, track) && inKind(i, kind) && isNear(i)).length;
  const approvable = items.filter((i) => i.kind === "approve");
  const fillable = items.filter((i) => i.kind === "fill");
  // The Open & Fill queue filled forms through the Atriveo Fill extension, which Apply with Atriveo replaced (Oct 25);
  // nothing fills them now, so no card is queueable (selection stays for Discard selected).
  const queueable: Item[] = [];
  const queued: { id: string; company: string; url?: string }[] = [];

  const finish = (item: Item, message: string, delta: Parameters<typeof adjustCounts>[0]) => {
    setDone((d) => ({ ...d, [item.id]: item.updatedAt }));
    adjustCounts(delta);
    setNotice(message);
    setTimeout(() => { void refreshReady(); void refreshFillable(); }, 1500);
  };
  const run = async (item: Item, body: object, onOk: () => void) => {
    setBusy(item.id);
    setErrors((e) => ({ ...e, [item.id]: "" }));
    const res = await postAction({ ...body, applicationId: item.id, expectedUpdatedAt: item.updatedAt });
    setBusy(null);
    if (!res.ok) { setErrors((e) => ({ ...e, [item.id]: res.error ?? "Couldn't do that" })); if (/changed/i.test(res.error ?? "")) { void refreshReady(); void refreshFillable(); } return; }
    onOk();
  };

  /**
   * An application card's page. Open & Fill needed the Atriveo Fill extension, which filled the form; Apply with Atriveo
   * (Oct 25) doesn't fill, so this opens the application and its answers stay under Answers to copy.
   */
  const openApplicationPage = (item: Item) => {
    if (!item.url) { setErrors((e) => ({ ...e, [item.id]: "Still loading this job's link; try again in a moment." })); return; }
    window.open(item.url, "_blank", "noopener,noreferrer");
    // As Open & Fill did: a drafted or approved card slides out once its page is open.
    if (item.kind === "fill" || item.kind === "drafted") setDone((d) => ({ ...d, [item.id]: item.updatedAt }));
    setNotice(`Opened ${item.company}. Its answers are under Answers on this card; fill them in, then Submit and mark it applied.`);
  };

  /** Start filling every application whose answers you approved. Filling checks the form; it never submits. */
  const fillAll = async () => {
    setConfirmAll(null);
    let ok = 0;
    for (const item of fillable) {
      setBusy(item.id);
      const res = await postAction({ action: "continue_application", applicationId: item.id, expectedUpdatedAt: item.updatedAt });
      if (res.ok) { ok += 1; setDone((d) => ({ ...d, [item.id]: item.updatedAt })); }
      else setErrors((e) => ({ ...e, [item.id]: res.error ?? "Couldn't start filling" }));
    }
    setBusy(null);
    setNotice(`Started filling ${ok} of ${fillable.length}. Each moves on once its answers check out. Nothing is submitted.`);
    void refreshFillable();
  };

  const approveAll = async () => {
    setConfirmAll(null);
    let ok = 0;
    for (const item of approvable) {
      setBusy(item.id);
      const res = await postAction({ action: "approve_submit", applicationId: item.id, expectedUpdatedAt: item.updatedAt });
      if (res.ok) { ok += 1; setDone((d) => ({ ...d, [item.id]: item.updatedAt })); adjustCounts({ ready: -1 }); }
      else setErrors((e) => ({ ...e, [item.id]: res.error ?? "Couldn't approve" }));
    }
    setBusy(null);
    setNotice(`Approved ${ok} of ${approvable.length}. The worker refills, checks and submits them one by one.`);
    void refreshReady();
  };

  /** Discard: the engine marks it skipped (history kept); active approvals and attempted submissions are refused. */
  const discard = async (ids: string[]) => {
    if (!ids.length) return;
    setBusy(ids.length === 1 ? ids[0]! : "discard");
    try {
      // LinkedIn postings have no application: they're dismissed as jobs; the rest are discarded applications.
      const jobIds = ids.filter((id) => everything.find((i) => i.id === id)?.kind === "linkedin");
      const appIds = ids.filter((id) => !jobIds.includes(id));
      const [r, j] = await Promise.all([appIds.length ? discardNow(appIds) : { discarded: [] as string[], errors: [] as string[] }, jobIds.length ? dismissJobs(jobIds) : { dismissed: [] as string[], errors: [] as string[] }]);
      r.discarded.push(...j.dismissed); r.errors.push(...j.errors);
      if (j.dismissed.length) setTimeout(() => void refreshLinkedin(), 1500);
      const gone = new Set(r.discarded);
      setDone((d) => ({ ...d, ...Object.fromEntries(everything.filter((i) => gone.has(i.id)).map((i) => [i.id, i.updatedAt])) }));
      setSelectedIds((s) => s.filter((id) => !gone.has(id)));
      setNotice(`Discarded ${gone.size}${r.errors.length ? ` · ${r.errors.length} kept: ${r.errors[0]}` : ""}`);
      setTimeout(() => { void refreshReady(); void refreshFillable(); }, 1500);
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e));
    } finally { setBusy(null); setConfirmDiscard(false); }
  };

  /** "Mark applied" on an On LinkedIn card (you applied without Atriveo's tracking): it leaves Today. */
  const markApplied = async (item: Item) => {
    setBusy(item.id);
    const r = await markJobsApplied([item.id]).catch((e) => ({ marked: [] as string[], errors: [String(e)] }));
    setBusy(null);
    if (!r.marked.length) { setErrors((e) => ({ ...e, [item.id]: r.errors[0] ?? "Couldn't save" })); return; }
    setDone((d) => ({ ...d, [item.id]: item.updatedAt }));
    goalDay.mark();
    void outreachApi('create', { jobUrl: item.url || item.id }).then(() => outreach.refresh()).catch(() => {
      setNotice(current => `${current} Outreach could not be prepared; paste its job URL on the Outreach page to try again.`);
    });
    setNotice(`Marked ${item.company} as applied. Updating today's total…`);
    setTimeout(() => void refreshLinkedin(), 1500);
  };

  const focused = Math.min(focus, Math.max(0, shown.length - 1));
  const later_ = (item: Item) => setLaterAt((l) => { const next = { ...l, [item.id]: Date.now() }; writePref("later", next); return next; });
  const skipCompany = (company: string) => { excludeCompany(company); setNotice(`Skipping ${company}: its jobs stay off Today until you remove it from Skipped companies.`); };
  /**
   * Open Link / Easy Apply: the job opens with the Apply with Atriveo panel and its exact tailored resume, as Job
   * Matching's Apply does (2026-11-17: Today still spoke the Atriveo Fill extension's protocol, which Apply with Atriveo
   * replaced on Oct 25, so these links opened with no panel). A plain tab only when the resume isn't ready or the
   * extension doesn't answer, and the notice says which.
   */
  const companionJob = (item: Item): CompanionJob => ({ id: item.id, resumeSha256: item.resumeSha256 ?? null, applyUrl: item.url ?? item.id });
  const warmPanel = (item: Item) => { if (item.resumeSha256 && companionIsConnected()) void warmApplicationCompanion(companionJob(item)).catch(() => {}); };
  const openWithPanel = async (item: Item) => {
    if (!item.url) return;
    const job = companionJob(item);
    // Not connected yet (a sleeping extension): hold a tab from this click, so falling back isn't blocked as a pop-up.
    let fallback: Window | null = null;
    if (!companionIsConnected()) { fallback = window.open("about:blank", "_blank"); if (fallback) fallback.opener = null; }
    let why = "";
    setBusy(item.id);
    setErrors((e) => ({ ...e, [item.id]: "" }));
    try {
      if (!job.resumeSha256) why = "its tailored resume isn't ready yet.";
      else if (await warmApplicationCompanion(job, { attempts: 2, timeoutMs: 2000 })) {
        try {
          const opened = await openWithApplicationCompanion(job);
          fallback?.close();
          setNotice(opened.panelOpened
            ? `Opened ${item.company} with its tailored resume in the Atriveo panel. You fill it in and submit.`
            : `Opened ${item.company}. Click the Atriveo icon in Chrome's toolbar for its resume and your details.`);
          return;
        } catch (e) {
          if (!(e instanceof CompanionNotReady)) { fallback?.close(); setErrors((x) => ({ ...x, [item.id]: e instanceof Error ? e.message : String(e) })); return; }
          why = e.message;
        }
      } else why = companionProblem() || "the Atriveo extension didn't answer.";
      if (fallback) fallback.location.href = item.url;
      else if (!window.open(item.url, "_blank", "noopener,noreferrer")) why += " Your browser blocked the new tab: open the job from its link.";
      setNotice(`Opened ${item.company} without the Atriveo panel: ${why}`);
    } finally { setBusy(null); }
  };
  /** O: the card's main way in (the job with the Atriveo panel, or the application page); nothing for cards that need approval. */
  const openCard = (item: Item) => {
    if (item.kind === "linkedin") void openWithPanel(item);
    else if (item.kind === "fill" || item.kind === "drafted" || item.kind === "you_submit") openApplicationPage(item);
  };
  // Keys: 1–7 pick a track, N shows only jobs near you, ←/→ (↑/↓ by row) move between cards and pages, A/L/D/O act on the outlined card.
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey || review || pdf || confirmAll || queueRunning || outreachTarget) return;
    const el = e.target as HTMLElement | null;
    if (el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName))) return;
    const n = Number(e.key);
    if (Number.isInteger(n) && n >= 1 && n <= TRACK_FILTERS.length) { pick({ track: TRACK_FILTERS[n - 1]! }); e.preventDefault(); return; }
    if (e.key === "n" || e.key === "N") { pick({ near: !nearOnly }); e.preventDefault(); return; }
    const move = (delta: number) => {
      const at = current * perPage + focused + delta;
      if (at < 0 || at >= items.length) return;
      setPage(Math.floor(at / perPage)); setFocus(at % perPage);
    };
    const item = shown[focused];
    switch (e.key) {
      case "ArrowRight": move(1); break;
      case "ArrowLeft": move(-1); break;
      case "ArrowDown": move(columns); break;
      case "ArrowUp": move(-columns); break;
      case "a": case "A": if (item?.kind === "linkedin" && busy !== item.id) void markApplied(item); else return; break;
      case "l": case "L": if (item) later_(item); else return; break;
      case "d": case "D": if (item && busy !== item.id) void discard([item.id]); else return; break;
      case "o": case "O": if (item) openCard(item); else return; break;
      case "s": case "S": if (item) skipCompany(item.company); else return; break;
      case "/": searchRef.current?.focus(); break;
      default: return;
    }
    e.preventDefault();
  };
  useEffect(() => { const f = (e: KeyboardEvent) => keys.current(e); window.addEventListener("keydown", f); return () => window.removeEventListener("keydown", f); }, []);

  const card = (item: Item, index: number) => {
    const stage = STAGE[item.kind];
    const q = item.queued;
    const r = item.ready as ManualApp | undefined;
    const drafted = q?.readyForReview ?? 0;
    const isBusy = queueRunning || busy === item.id;
    const age = ago(item.age);
    const tags = (item.priorityTags ?? []).filter((t) => !item.location?.includes(t) && !/^exp\.? not stated$/i.test(t));
    return (
      <JobCard key={item.id} id={item.id} company={item.company} title={item.title} location={item.location} track={item.track} resumeMatch={item.resumeMatch} readyState={item.readyState} resumeReady={item.resumeReady}
        platform={item.kind === "linkedin" ? "linkedin" : platformOf(item.ats, item.url)}
        className={`is-${stage.tone} ${index === focused ? "is-focused" : ""} ${(item.score ?? 0) >= 80 ? "is-top" : ""}`} ariaLabel={`${item.company}: ${stage.label}`} busy={isBusy}
        selected={selectedIds.includes(item.id)} selectDisabled={queueRunning} onSelect={(checked) => setSelectedIds(ids => checked ? [...ids, item.id] : ids.filter(id => id !== item.id))} onFocus={() => setFocus(index)}
        onSkip={() => skipCompany(item.company)} onApplied={item.kind === "linkedin" ? () => void markApplied(item) : undefined} appliedTitle="Mark applied: you applied yourself, it leaves Today (A)"
        leadTags={<>{pickOf.has(item.id) && <span className="td-picked" title={`${agentName(pickOf.get(item.id)!.agent)} picked it for today, and you approved: ${pickOf.get(item.id)!.why}`}>Picked by {agentName(pickOf.get(item.id)!.agent)}</span>}{agentSkipOf.has(item.id) && <span className="td-picked is-skip" title={agentSkipOf.get(item.id)!.why}>{agentName(agentSkipOf.get(item.id)!.agent)} suggested skipping</span>}{(item.score ?? 0) >= 80 && <span className="td-top" title="80+ match: worth applying first">★ Top match</span>}<span className={`td-stage is-${stage.tone}`}>{stage.label}</span></>}
        tags={<>{item.resumeReady === false && (() => { const e = etaLabel(item.resumeEta); return <span className="td-tag td-notready" title={`${e.title} It moves up once the resume is ready.`}>{e.text}</span>; })()}{item.kind === "linkedin" && item.easyApply && <span className="td-tag" title="Applied on LinkedIn itself (Easy Apply), not a company form">Easy Apply</span>}{tags.map((t) => <span key={t} className={`td-tag ${t === "Strong match" ? "is-strong" : ""}`}>{t}</span>)}</>}
        notes={<>{(pickOf.get(item.id) ?? agentSkipOf.get(item.id)) && <p className="td-pick-why">{(pickOf.get(item.id) ?? agentSkipOf.get(item.id))!.why}</p>}{item.kind === "approve" && r?.companySubmittedToday && <p className="td-note warn">Already submitted to {item.company} today: this one goes out tomorrow.</p>}{errors[item.id] && <p className="td-error" role="alert">{errors[item.id]}</p>}</>}
        primary={<>
          {item.kind === "linkedin" && <a className="td-cta td-cta-linkedin" title={item.easyApply ? "Apply using LinkedIn Easy Apply" : "Open the LinkedIn posting to view application options"} href={item.url} target="_blank" rel="noreferrer" onMouseEnter={() => warmPanel(item)} onFocus={() => warmPanel(item)} onClick={(e) => { if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); void openWithPanel(item); }}>
            <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M20.45 20.45h-3.56v-5.57c0-1.33-.02-3.04-1.85-3.04-1.85 0-2.14 1.45-2.14 2.94v5.67H9.35V9h3.41v1.56h.05c.48-.9 1.64-1.85 3.37-1.85 3.6 0 4.27 2.37 4.27 5.46v6.28zM5.34 7.43a2.06 2.06 0 1 1 0-4.13 2.06 2.06 0 0 1 0 4.13zM7.12 20.45H3.56V9h3.56v11.45z"/></svg>
            <span>{item.easyApply ? "Easy Apply" : "Open Link"}</span><svg className="td-cta-ext" aria-hidden="true" viewBox="0 0 16 16"><path d="M6 3.5H3.5v9h9V10M9 3h4v4M13 3L7.5 8.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round"/></svg></a>}
          {(item.kind === "drafted" || item.kind === "fill") && <button className="rv-primary" disabled={isBusy} onClick={() => openApplicationPage(item)}>Open ↗</button>}
          {item.kind === "approve" && <button className="rv-primary" disabled={isBusy} onClick={() => void run(item, { action: "approve_submit" }, () => finish(item, `Approved ${item.company}. The worker refills it, checks it again and submits.`, { ready: -1 }))}>{isBusy ? "Approving…" : "Approve submit"}</button>}
          {item.kind === "you_submit" && <button className="rv-primary" disabled={isBusy} onClick={() => openApplicationPage(item)}>Open ↗</button>}
          {item.resumeReady !== false ? <Link className="apps-btn td-ai-review" to={`/resume_builder?${item.kind === "linkedin" ? `job=${encodeURIComponent(item.id)}` : `app=${encodeURIComponent(item.id)}`}&ai=review`}>✦ Review with AI</Link> : <button className="apps-btn td-ai-review" disabled title="A resume needs to be created before AI can review it">✦ Review with AI</button>}
</>}
        actionNote={item.resumeReady === false && <p className="card-action-note">{etaLabel(item.resumeEta).text}. AI review becomes available when your resume is ready.</p>}
        quickActions={<>
          {item.resumeReady !== false && <Link className="apps-link" to={`/resume_builder?${item.kind === "linkedin" ? `job=${encodeURIComponent(item.id)}` : `app=${encodeURIComponent(item.id)}`}`}>Edit resume</Link>}
          <button className="apps-link" disabled={isBusy} onClick={() => later_(item)}>Later</button>
          <button className="apps-link" onClick={() => { const draft = outreach.drafts.find(d => d.applicationId === item.id || (item.url && d.jobUrl === item.url)); setOutreachTarget(draft ? { id: draft.id } : { applicationId: item.kind === "linkedin" ? undefined : item.id, jobUrl: item.url }); }}>Outreach</button>
        </>}
        more={<>
        <div className="td-detail-copy">
          {item.kind === "drafted" && q && <>
            <p className="td-big">{drafted || q.n} answer{(drafted || q.n) === 1 ? "" : "s"} drafted</p>
            <p className="td-note">Open the job, fill them in from Answers, then Submit.</p>
          </>}
          {item.kind === "fill" && <p className="td-note">Every answer is approved. Open the job, fill them in from Answers, then Submit.</p>}
          {item.kind === "approve" && r && <>
            <p className="td-big">{r.answered} answers verified</p>
            <p className="td-note">Filled {when(r.filledAt)}{r.resumeFile ? ` · ${r.resumeFile}` : ""}.</p>
          </>}
          {item.kind === "you_submit" && r && <>
            <p className="td-big">{r.answered} answers verified</p>
            <p className="td-note">{r.openFill?.filledAt ? `Atriveo Fill filled ${r.openFill.filled ?? 0} fields ${when(r.openFill.filledAt)}.` : "Open the job, fill it in from Answers, then click Submit."}</p>
          </>}
        </div>

          {item.kind === "approve" && item.url && <button className="apps-btn" disabled={isBusy} onClick={() => openApplicationPage(item)}>Open ↗</button>}
          <div className="td-review-links">
            {(item.kind === "approve" || item.kind === "you_submit") && <button className="apps-btn" onClick={() => setReview({ ...item, mode: "answers" })}>Answers</button>}
            {item.kind !== "linkedin" && <button className="apps-btn" onClick={() => setReview({ ...item, mode: "resume" })}>Resume</button>}
            {item.resumeReady !== false && <Link className="apps-btn td-edit" title="Edit this resume (same template)" to={`/resume_builder?${item.kind === "linkedin" ? `job=${encodeURIComponent(item.id)}` : `app=${encodeURIComponent(item.id)}`}`}>Edit</Link>}
            {item.kind === "linkedin" && item.resumePath && <button className="td-ghost" onClick={() => setPdf(item.resumePath!)}><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M4 1.8h5.2L12.5 5v9.2H4zM9 1.8V5h3.5M6 8.2h4.5M6 10.8h4.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" strokeLinecap="round"/></svg>Resume</button>}
            {item.url && item.kind !== "linkedin" && <a className="apps-btn" href={item.url} target="_blank" rel="noreferrer">Job ↗</a>}
          </div>
          <div className="td-links">
            {(item.kind === "approve" || item.kind === "you_submit") && <Link to={`/ready?app=${encodeURIComponent(item.id)}`}>Details</Link>}
            <button className="apps-link td-discard" disabled={isBusy} onClick={() => void discard([item.id])}>Discard</button>
          </div>
          </>}
        source={item.kind === "linkedin" ? "LinkedIn" : item.ats ? item.ats.charAt(0).toUpperCase() + item.ats.slice(1) : "Atriveo"} age={age} ageTitle={item.age ?? undefined} />
    );
  };

  const loading = !queue.data && !ready.data;
  return (
    <div className="rv-page td-page">
      {isValidElement<{ todayCount?: number | null }>(header) ? cloneElement(header, { todayCount: loading ? null : everything.length }) : header}
      <div className="td-bar">
        <form className="td-search" role="search" onSubmit={(e) => { e.preventDefault(); searchRef.current?.blur(); }}>
          <svg aria-hidden="true" viewBox="0 0 16 16"><circle cx="7" cy="7" r="4.6" fill="none" stroke="currentColor" strokeWidth="1.5"/><path d="M10.4 10.4L14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/></svg>
          <input ref={searchRef} type="search" value={query} placeholder="Search company or role" aria-label="Search company or role" autoComplete="off" spellCheck={false} enterKeyHint="search"
            onChange={(e) => pick({ query: e.target.value })} onKeyDown={(e) => { if (e.key === "Escape") { pick({ query: "" }); e.currentTarget.blur(); } }} />
          {query ? <button type="button" className="td-search-clear" aria-label="Clear search" onClick={() => { pick({ query: "" }); searchRef.current?.focus(); }}>×</button> : <kbd aria-hidden="true">/</kbd>}
          {words.length > 0 && !loading && <span className="td-search-n" role="status">{found.length} found</span>}
        </form>
        <HerePill />
        <NearMePill on={nearOnly} count={loading ? null : nearCount} onToggle={() => pick({ near: !nearOnly })} />
        <div className="td-moods" role="group" aria-label="Track">
          {TRACK_FILTERS.map((t, n) => (
            <button key={t} type="button" className={`td-mood is-${t} ${track === t ? "is-on" : ""}`} aria-pressed={track === t} title={`Key ${n + 1}${t === "mixed" ? ": the tracks in turn" : ""}`} onClick={() => pick({ track: t })}>
              {t === "mixed" ? <><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M2 4.5h3c2.5 0 3.5 7 6 7h3M12 9.5l2 2-2 2M2 11.5h3c1 0 1.7-1 2.3-2.3M8.7 6.3c.6-1.1 1.3-1.8 2.3-1.8h3M12 2.5l2 2-2 2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"/></svg>Mixed</> : <>{t !== "all" && <i className="td-dot" aria-hidden="true" />}{t === "all" ? "All" : TRACK_LABEL[t]}<b>{trackCount(t)}</b></>}
            </button>
          ))}
        </div>
        <div className="td-actions">
          {selectedIds.length > 0 && (confirmDiscard
            ? <span className="td-confirm">Discard {selectedIds.length}? <button className="apps-btn danger" disabled={busy !== null} onClick={() => void discard(selectedIds)}>Discard</button><button className="apps-link" onClick={() => setConfirmDiscard(false)}>Cancel</button></span>
            : <button className="apps-btn" disabled={queueRunning || busy !== null} onClick={() => setConfirmDiscard(true)}>Discard selected ({selectedIds.length})</button>)}
          {queueable.length > 0 && <><button className="apps-btn td-desk" disabled={queueRunning} onClick={() => setSelectedIds(queueable.map(i => i.id))}>Select all Open & Fill ({queueable.length})</button><button className="apps-btn td-desk" disabled={queueRunning || !selectedIds.length} onClick={() => setSelectedIds([])}>Clear</button><OpenFillQueue onRunning={setQueueRunning} selected={queued} onFilled={(id) => { const it = everything.find((i) => i.id === id); if (it) setDone((d) => ({ ...d, [id]: it.updatedAt })); setSelectedIds((ids) => ids.filter((x) => x !== id)); }} onFinish={() => { void refreshReady(); void refreshFillable(); }} /></>}
          {fillable.length > 0 && <button className="apps-btn" disabled={busy !== null || queueRunning} onClick={() => setConfirmAll("fill")}>Fill and verify all {fillable.length}</button>}
          {approvable.length > 0 && <button className="apps-btn" disabled={busy !== null || queueRunning} onClick={() => setConfirmAll("approve")}>Approve all {approvable.length} ready</button>}
        </div>
      </div>
      <LoopsDoNow />
      {(queue.error || ready.error) && <p className="ar-error" role="alert">{queue.error || ready.error}</p>}
      <div className={showApplied ? "td-split" : "td-split is-solo"}>
      <main className="td-grid" style={mobile ? undefined : { gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gridTemplateRows: showApplied ? "min-content" : `repeat(${rows}, minmax(min-content, 1fr))` }}>
        {loading && <div className="td-empty">Loading your applications…</div>}
        {!loading && !items.length && everything.length > 0 && <div className="td-empty"><strong>{words.length && !found.length ? `No company or role matches “${query.trim()}”.` : nearOnly ? "Nothing near you for this filter." : "Nothing here for this filter."}</strong>{words.length > 0 && !found.length && <span>Skipped companies stay hidden; jobs you already applied to or discarded aren't on Today.</span>}{nearOnly && !(words.length && !found.length) && <span>Near me counts {[place.here, ...place.states.filter((x) => x !== place.here)].filter(Boolean).join(", ") || "no states"}{place.remote ? " and remote / US-wide jobs" : ""}. Change it in <Link to="/settings">Settings → Where I am</Link>.</span>}<button type="button" className="apps-link" onClick={() => pick({ track: "all", kind: "all", query: "", near: false })}>Show everything</button></div>}
        {!loading && !everything.length && <div className="td-empty"><strong>Nothing is waiting for you.</strong><span>New applications show up here once their questions are collected.</span><Link className="apps-btn" to="/staffing">Find more jobs</Link></div>}
        {shown.map((item, index) => card(item, index))}
      </main>
      {showApplied && <TodayApplied appliedToday={goalDay.applied ?? null} />}
      </div>
      <div className="td-bottom td-toolbar">
        <div className="td-kinds td-footer-filters" role="group" aria-label="How you apply">
          {(Object.keys(KIND_LABEL) as Array<Exclude<KindFilter, "all">>).map((k) => (
            <button key={k} type="button" className={`td-kind ${kind === k ? "is-on" : ""}`} aria-pressed={kind === k} onClick={() => pick({ kind: kind === k ? "all" : k })}>{KIND_LABEL[k]} <b>{kindCount(k)}</b></button>
          ))}
          <span className="td-skiplist">
            <button type="button" className={`td-kind ${resumesOpen ? "is-on" : ""}`} aria-expanded={resumesOpen} onClick={() => { setResumesOpen((o) => !o); setSkipOpen(false); }}>
              <svg aria-hidden="true" viewBox="0 0 16 16" width="14" height="14"><path d="M4 1.8h5.2L12.5 5v9.2H4zM9 1.8V5h3.5M6 8.2h4.5M6 10.8h4.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" strokeLinecap="round"/></svg>Resumes</button>
            {resumesOpen && <div className="td-skip-pop td-resumes" role="dialog" aria-label="General resumes">
              <p className="apps-muted">General resume for each track (not tailored to a job).</p>
              <ul>{GENERAL_RESUMES.map((g) => { const p = generalPath(g.folder); const url = p ? `${getTailorServerBase()}/serve-pdf?path=${encodeURIComponent(p)}` : null; return (
                <li key={g.track} className={`tr-${g.track}`}><span><i className="td-dot" aria-hidden="true" style={{ ["--td-c" as string]: `var(--tr)` }} />{TRACK_LABEL[g.track]}</span>
                  {url ? <span className="td-resume-acts"><button type="button" className="apps-link" onClick={() => { setPdf(p); setResumesOpen(false); }}>View</button><Link className="apps-link" to={`/resume_builder?track=${g.track}`}>Edit</Link><ResumeDownloadLink className="apps-btn" pdfPath={p!} /></span> : <span className="apps-muted">Loading…</span>}
                </li>); })}</ul>
            </div>}
          </span>
          <span className="td-skiplist">
            <button type="button" className={`td-kind ${skipOpen ? "is-on" : ""}`} aria-expanded={skipOpen} onClick={() => { setSkipOpen((o) => !o); setResumesOpen(false); }}>Skipped companies <b>{exclusions.companies.length}</b></button>
            {skipOpen && <div className="td-skip-pop" role="dialog" aria-label="Skipped companies">
              <form onSubmit={(e) => { e.preventDefault(); if (skipDraft.trim()) { excludeCompany(skipDraft); setSkipDraft(""); } }}>
                <input value={skipDraft} onChange={(e) => setSkipDraft(e.target.value)} placeholder="Add a company…" aria-label="Company to skip" autoFocus />
                <button type="submit" className="apps-btn" disabled={!skipDraft.trim()}>Skip</button>
              </form>
              {exclusions.companies.length ? <ul>{exclusions.companies.map((c) => <li key={c}><span>{c}</span><button type="button" className="apps-link" aria-label={`Stop skipping ${c}`} onClick={() => removeExclusion("company", c)}>Remove</button></li>)}</ul>
                : <p className="apps-muted">No companies skipped. Use Skip company on a card (or S), or add one here.</p>}
            </div>}
          </span>
          {agentSkipOf.size > 0 && <button type="button" className={`td-kind ${showAgentSkips ? "is-on" : ""}`} aria-pressed={showAgentSkips} title="Jobs Dots or Muse suggested skipping and you approved: hidden here, never discarded" onClick={() => setShowAgentSkips((s) => !s)}>Skipped by agents <b>{agentSkipOf.size}</b></button>}
          {(track !== "all" || kind !== "all" || query) && <button type="button" className="apps-link" onClick={() => pick({ track: "all", kind: "all", query: "" })}>Clear filters</button>}
        </div>
      <div className="td-goal" aria-label={`Applied today: ${goalDay.applied ?? "loading"} of ${goal}`}>
        <span className="td-goal-n"><b>{goalDay.applied ?? "–"}</b> / <button type="button" title="Daily goal: click to change" onClick={() => { const g = GOALS[(GOALS.indexOf(goal) + 1) % GOALS.length]!; setGoal(g); writePref("goal", g); }}>{goal}</button> <Link className="td-goal-link" to="/applied" title="Everything you applied to">applied today</Link></span>
        <div className={`td-goal-bar ${(goalDay.applied ?? 0) >= goal ? "is-done" : ""}`}>
          <i style={{ width: `${Math.min(100, ((goalDay.applied ?? 0) / goal) * 100)}%` }} />
          {Array.from({ length: Math.floor((goal - 1) / 5) }, (_, n) => <s key={n} className={(goalDay.applied ?? 0) >= (n + 1) * 5 ? "is-hit" : ""} style={{ left: `${((n + 1) * 5 / goal) * 100}%` }} />)}
        </div>
        <span className="td-goal-left">{goalDay.applied == null ? "Loading…" : goalDay.applied >= goal ? "Goal reached 🎉" : `${goal - goalDay.applied} to go`}</span>
        {goalDay.combo >= 2 && <span key={goalDay.combo} className="td-combo" title="Applied within 3 minutes of each other">⚡ ×{goalDay.combo}</span>}
        {streak != null && streak > 0 && <span className="td-streak" title="Days in a row with an application (weekends don't break it). Full history on Stats.">🔥 {streak}-day streak</span>}
        {sprint.running
          ? <span className="td-sprint is-on" title="Applications in this 25-minute sprint">⏱ {Math.floor(sprint.left / 60_000)}:{String(Math.floor((sprint.left % 60_000) / 1000)).padStart(2, "0")} · <b>{sprint.count}</b> applied{sprint.best ? ` · best ${sprint.best}` : ""}<button type="button" className="apps-link" onClick={sprint.stop}>End</button></span>
          : <button type="button" className="td-sprint" disabled={goalDay.applied == null} onClick={sprint.start} title="25 minutes: count how many you apply to">⏱ Sprint{sprint.best ? ` · best ${sprint.best}` : ""}</button>}
      </div>
      {items.length > perPage && (
        <nav className="td-pager" aria-label="More applications">
          <button className="apps-btn" disabled={current === 0} onClick={() => setPage(current - 1)} aria-label="Previous applications">←</button>
          <span>{current * perPage + 1}–{Math.min((current + 1) * perPage, items.length)} of {items.length}</span>
          <button className="apps-btn" disabled={current + 1 >= pages} onClick={() => setPage(current + 1)} aria-label="Next applications">→</button>
        </nav>
      )}
      </div>
      {confirmAll && (() => {
        const list = confirmAll === "approve" ? approvable : fillable;
        return (
          <div className="td-modal" role="dialog" aria-modal="true" aria-label={confirmAll === "approve" ? "Approve all ready applications" : "Fill and verify all approved applications"}>
            <div className="td-modal-card">
              <h2>{confirmAll === "approve" ? `Approve ${list.length} for submission?` : `Fill and verify ${list.length}?`}</h2>
              <p className="apps-muted">{confirmAll === "approve" ? "The worker refills each one, checks every answer again, and submits it. One per company per day." : "The worker fills each form with your approved answers and checks every one. Nothing is submitted: each comes back to you to approve."}</p>
              <ul>{list.map((i) => <li key={i.id}><b>{i.company}</b> · {i.title}</li>)}</ul>
              <div className="td-modal-actions"><button className="apps-btn" onClick={() => setConfirmAll(null)}>Cancel</button><button className="rv-primary" onClick={() => void (confirmAll === "approve" ? approveAll() : fillAll())}>{confirmAll === "approve" ? `Approve ${list.length}` : `Fill and verify ${list.length}`}</button></div>
            </div>
          </div>
        );
      })()}
      {outreachTarget && <OutreachPanel key={JSON.stringify(outreachTarget)} target={outreachTarget} onClose={() => setOutreachTarget(null)} onChanged={() => void outreach.refresh()} />}
      {pdf && <PdfPreviewModal pdfPath={pdf} onClose={() => setPdf(null)} />}
      {review && <ApplicationReview key={`${review.id}:${review.mode}`} application={review} onClose={() => setReview(null)} />}
      {notice && <div className="apps-toast" role="status"><span>{notice}</span><button type="button" className="apps-toast-close" aria-label="Dismiss notification" onClick={() => setNotice("")}>×</button></div>}
    </div>
  );
}
