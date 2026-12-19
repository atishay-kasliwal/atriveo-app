// Swap suggestions: for one tailored resume and its posting, the true bank bullets that would show something the posting
// asks for, which the page leaves out, swapped 1-for-1 for a bullet of the same employer or project that proves
// nothing the posting asks for on its own. Deterministic and read-only: it never writes a resume, and every suggestion
// is an approved wording printed exactly as it stands in the bank. You decide whether to apply it.
//
// What counts as "asked for and you have it": a required or preferred skill Fit matched from your bank, or a job theme
// (data/ats/responsibilities.yaml) Fit found evidence for. A skill shown only in Technical Skills counts as left out of the
// bullets, at a lower priority than one missing from the page.
import { scoreFit } from "./fit.mjs";
import { loadAtsConfig } from "./config.mjs";
import { parseJobDescription, normalizeJobDescription } from "./jd-parse.mjs";
import { skillEvidence, conceptEvidence } from "./evidence.mjs";
import { loadBank } from "../ac-bank.mjs";
import { bankForTrack, classifyTrack, loadTracks } from "../ac-tracks.mjs";

// Provenance levels that are not a claim you made or confirmed (as in master.mjs).
const NOT_EVIDENCE = new Set(["UNSUPPORTED", "HISTORICAL_CLAIM"]);
// Rules (Dec 18, 2026, from reading 742 real December runs): generic themes never drive a swap; a bullet is never dropped
// for a weaker one; an added bullet may run at most `max_longer_chars` past the one it replaces (the page was filled for
// it); and nothing that shares a figure with the dropped bullet or the rest of the page (a rewording of the same
// achievement, or a figure printed twice).
// Your choices (Dec 18, 2026): the open-source bullets a track pins (TRACKS.yaml, e.g. #205's Airflow + NVIDIA for SWE) are
// never suggested for removal (`locked_roles`), and only what is missing from the page entirely is suggested
// (`skills_only: false`), not a skill already listed under Technical Skills.
// Dec 18, 2026, from rating the 63 live swaps (the user approved both fixes):
// 1. Value: the new bullet must be worth more to this posting than the one it replaces, not only fill a gap. A bullet's
//    value is the weight of everything the posting asks for that it proves on its own (required 3, theme 2, preferred
//    1), counted even where another bullet proves it too. The new one must beat the old by `min_value_gain`, and what it
//    fills must include something required or a theme: a preferred skill alone never moves a bullet.
// 2. Flagships: your headline bullets (`flagships`, by track; "all" for every track) go only for a required skill.
export const SWAP_DEFAULTS = {
  max_swaps: 2, max_longer_chars: 20, locked_roles: ["open-source"], skills_only: false,
  min_value_gain: 1,
  flagships: {
    // British Telecom P99 -40%, CI/CD 6 hours to 90 seconds, Atriveo security and 99.9% uptime, NVIDIA NVKR.
    all: ["AC-190", "AC-191", "AC-057", "AC-258"],
    // The A/B test with 10K ERP users; SQL, KPI definitions and Power BI.
    "data-science": ["AC-222", "AC-223"],
    "data-analytics": ["AC-222", "AC-223"],
    // Working inside the doctors' MRI workflow, 1 hour to under 1 minute.
    "forward-deployed": ["AC-202"],
    "ai-engineer": ["AC-202"],
  },
  // Stricter proof for themes whose scoring stems are loose ("scale" also matches "a 3-point scale").
  theme_evidence: { distributed_systems: ["distributed system", "microservice", "scalable"] },
  generic_themes: ["documentation", "code_quality", "feature_delivery", "software_lifecycle", "customer_support", "collaboration"],
};
const WEIGHT = { required: 3, theme: 2, preferred: 1 };

const asResume = (experience, projects, skillItems = []) => ({
  experience: experience.map((r) => ({ company: r.role, bullets: r.bullets.map((b) => b.text) })),
  projects: projects.map((r) => ({ name: r.role, bullets: r.bullets.map((b) => b.text) })),
  skills: { items: skillItems },
});
const lone = (text, section) => section === "projects" ? asResume([], [{ role: "x", bullets: [{ text }] }]) : asResume([{ role: "x", bullets: [{ text }] }], []);

/** Technical Skills lines ("Languages: Python, SQL") as single items. */
export function skillItems(lines) {
  return (Array.isArray(lines) ? lines : []).flatMap((l) => String(l).replace(/^[^:]{1,40}:\s*/, "").split(/\s*,\s*/)).map((s) => s.trim()).filter(Boolean);
}

// Figures that identify an achievement: "18%", "3,000", "10K+", "200+", "350ms". A bare number under 10 ("2 bugs") is not.
const FIGURE = /(\d[\d,.]*\d|\d)(\s*(?:%|ms\b|k\+?|m\+|x\b|\+))?/gi;
export const figures = (text) => new Set([...String(text).matchAll(FIGURE)]
  .map((m) => ({ n: m[1].replace(/,/g, ""), unit: (m[2] || "").trim().toLowerCase().replace(/\+$/, "") }))
  .filter((f) => f.unit || Number(f.n) >= 10).map((f) => f.n + f.unit));
const needKey = (n) => `${n.kind}:${n.label}`;

function needsFrom(fit, jdText, title, config, generic) {
  const needs = [];
  for (const s of fit.ledger.skills) if (s.status === "matched") needs.push({ kind: "skill", class: s.class, label: s.label, alternatives: s.alternatives, weight: WEIGHT[s.class] ?? 1 });
  const jd = parseJobDescription(normalizeJobDescription(jdText), config);
  const evidenced = new Set((fit.categories.find((c) => c.key === "experience_alignment")?.items || []).filter((i) => i.classification === "evidenced").map((i) => i.label));
  for (const c of jd.responsibility_concepts) if (evidenced.has(c.label) && !generic.has(c.id)) needs.push({ kind: "theme", class: "theme", label: c.label, id: c.id, weight: WEIGHT.theme });
  return needs;
}

/** Does this one bullet prove the need? Skills by exact or equivalent wording; themes by their evidence stems. */
function proves(text, section, need, config, strict = {}) {
  if (need.kind === "skill") { const e = skillEvidence(need.alternatives, lone(text, section), config); return e.kind === "exact" || e.kind === "equivalent"; }
  const item = config.responsibilities[need.id];
  return conceptEvidence(strict[need.id] ? { ...item, evidence: strict[need.id] } : item, lone(text, section), config).credit > 0;
}

/** Where the page stands on a need: shown in a bullet, only listed under Skills, or not on the page at all. */
function standing(page, need, config) {
  if (need.kind === "theme") return conceptEvidence(config.responsibilities[need.id], page, config).credit > 0 ? "bullet" : "absent";
  const e = skillEvidence(need.alternatives, page, config);
  if (e.kind !== "exact" && e.kind !== "equivalent") return "absent";
  return e.tier === "skills_only" ? "skills_only" : "bullet";
}

/**
 * Suggestions for one run. `run` is the tailored composition's content: { title, jd, experience: [{role, bullets:
 * [{ac_id, facet, text}]}], projects: [...], skills: ["Label: a, b", ...] }.
 */
export function suggestSwaps(run, { config = loadAtsConfig(), bank = loadBank(), options = {} } = {}) {
  const opts = { ...SWAP_DEFAULTS, ...options };
  const tracks = options.tracks ?? loadTracks();
  const track = classifyTrack(run.title, tracks);
  // Bullets this track pins for a locked role stay where they are.
  const t = tracks.tracks?.[track] ?? {};
  const locked = new Set(opts.locked_roles.flatMap((role) => [...(t.pinned?.projects?.[role] ?? []), ...(t.general_pinned?.projects?.[role] ?? []), ...(t.pinned?.experience?.[role] ?? []), ...(t.general_pinned?.experience?.[role] ?? [])])
    .map((id) => String(id).split(":")[0]));
  const flagship = new Set([...(opts.flagships?.all ?? []), ...(opts.flagships?.[track] ?? [])]);
  const view = bankForTrack(bank, track);
  const fit = scoreFit(run.jd, { title: run.title });
  const needs = needsFrom(fit, run.jd, run.title, config, new Set(opts.generic_themes));
  const items = skillItems(run.skills);
  const sections = { experience: structuredClone(run.experience || []), projects: structuredClone(run.projects || []) };
  const page = () => asResume(sections.experience, sections.projects, items);
  const printed = () => new Set([...sections.experience, ...sections.projects].flatMap((r) => r.bullets.map((b) => b.ac_id)).filter(Boolean));
  const sectionOf = (role) => (sections.projects.some((r) => r.role === role) ? "projects" : "experience");

  // Every printable wording of a bank entry on a role that is on the page, not already printed.
  const pageRoles = new Set([...sections.experience, ...sections.projects].map((r) => r.role));
  const pool = view.acs.filter((ac) => pageRoles.has(ac.role) && ac.visibility?.default !== false && !NOT_EVIDENCE.has(ac.provenance?.level))
    .flatMap((ac) => (ac.variants || []).filter((v) => v?.text).map((v) => ({ ac_id: ac.id, role: ac.role, facet: v.facet ?? null, strength: v.strength ?? ac.strength?.recruiter ?? 0, text: String(v.text).replace(/\s+/g, " ").trim() })));
  // A printed bullet's strength: its bank wording's, else the entry's.
  const byId = new Map(view.acs.map((ac) => [ac.id, ac]));
  const strengthOf = (b) => { const ac = byId.get(b.ac_id); const v = ac?.variants?.find((x) => (x.facet ?? null) === (b.facet ?? null)); return v?.strength ?? ac?.strength?.recruiter ?? 0; };

  const before = Object.fromEntries(needs.map((n) => [needKey(n), standing(page(), n, config)]));
  const swaps = [];
  for (let round = 0; round < opts.max_swaps; round++) {
    const open = needs.filter((n) => { const st = standing(page(), n, config); return st === "absent" || (opts.skills_only && st === "skills_only"); });
    if (!open.length) break;
    const shown = printed();
    // A printed bullet may go only if every need it proves is also proved by another printed bullet.
    const all = [...sections.experience, ...sections.projects].flatMap((r) => r.bullets.map((b, i) => ({ role: r.role, i, b, section: sectionOf(r.role) })));
    const provedBy = new Map(all.map((x) => [x, needs.filter((n) => proves(x.b.text, x.section, n, config))]));
    // What a bullet is worth to this posting on its own (fix 1), judged with the same proof for old and new.
    const valueOf = (text, section) => needs.reduce((v, n) => v + (proves(text, section, n, config, opts.theme_evidence) ? n.weight : 0), 0);
    const dropValue = new Map(all.map((x) => [x, valueOf(x.b.text, x.section)]));
    // A project's first bullet introduces it ("Founded Atriveo, ...") and stays.
    const droppable = all.filter((x) => !locked.has(x.b.ac_id) && !(x.section === "projects" && x.i === 0) && provedBy.get(x).every((n) => all.some((y) => y !== x && provedBy.get(y).includes(n))));
    let best = null;
    for (const cand of pool) {
      if (shown.has(cand.ac_id)) continue;
      const section = sectionOf(cand.role);
      const closes = open.filter((n) => proves(cand.text, section, n, config, opts.theme_evidence));
      // A preferred skill alone never moves a bullet.
      if (!closes.some((n) => n.class === "required" || n.kind === "theme")) continue;
      const required = closes.some((n) => n.class === "required");
      const value = valueOf(cand.text, section);
      const gain = closes.reduce((s, n) => s + n.weight * (before[needKey(n)] === "absent" ? 2 : 1), 0);
      const added = figures(cand.text);
      // The bullet it replaces: same employer or project, no stronger than the new one, not much shorter, sharing no
      // figure with it; of those, the one proving the fewest things the posting asks for.
      const fits = (x) => x.role === cand.role && strengthOf(x.b) <= cand.strength
        && value >= dropValue.get(x) + opts.min_value_gain && (required || !flagship.has(x.b.ac_id)) && cand.text.length - x.b.text.length <= opts.max_longer_chars
        && ![...added].some((f) => figures(x.b.text).has(f))
        && !all.some((y) => y !== x && [...figures(y.b.text)].some((f) => added.has(f)));
      const drop = droppable.filter(fits).sort((a, b) => dropValue.get(a) - dropValue.get(b) || provedBy.get(a).length - provedBy.get(b).length || Math.abs(a.b.text.length - cand.text.length) - Math.abs(b.b.text.length - cand.text.length) || b.i - a.i)[0];
      if (!drop) continue;
      const key = [gain, cand.strength, -Math.abs(drop.b.text.length - cand.text.length)];
      const pick = { key, cand, drop, closes, value };
      if (!best || key[0] > best.key[0] || (key[0] === best.key[0] && (key[1] > best.key[1] || (key[1] === best.key[1] && key[2] > best.key[2])))) best = pick;
    }
    if (!best) break;
    const { cand, drop, closes, value } = best;
    const delta = cand.text.length - drop.b.text.length;
    swaps.push({
      role: cand.role, section: sectionOf(cand.role),
      drop: { ac_id: drop.b.ac_id, facet: drop.b.facet ?? null, text: drop.b.text, proves: provedBy.get(drop).map((n) => n.label) },
      add: { ac_id: cand.ac_id, facet: cand.facet, text: cand.text },
      closes: closes.map((n) => ({ label: n.label, class: n.class, was: before[needKey(n)] })),
      length_delta: delta,
      value: { before: dropValue.get(drop), after: value },
    });
    const list = sections[sectionOf(cand.role)].find((r) => r.role === cand.role).bullets;
    list[drop.i] = { ac_id: cand.ac_id, facet: cand.facet, text: cand.text };
  }
  const after = Object.fromEntries(needs.map((n) => [needKey(n), standing(page(), n, config)]));
  // Proof that exists only as a short fact line, with no approved wording to print: a bank task, never written here.
  const stillOpen = needs.filter((n) => after[needKey(n)] !== "bullet");
  const factOnly = stillOpen.flatMap((n) => view.acs.filter((ac) => pageRoles.has(ac.role) && !(ac.variants || []).some((v) => v?.text) && ac.fact && !/^RETIRED/.test(ac.fact) && proves(ac.fact, sectionOf(ac.role), n, config)).map((ac) => ({ need: n.label, ac_id: ac.id })));
  return {
    title: run.title, track, fit: fit.score, swaps,
    left_out: needs.filter((n) => before[needKey(n)] !== "bullet").map((n) => ({ label: n.label, class: n.class, was: before[needKey(n)], now: after[needKey(n)] })),
    fact_only: factOnly,
  };
}
