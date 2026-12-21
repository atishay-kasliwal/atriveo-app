// Fit Score: how well the master resume (the whole AC bank) fits the untouched posting. This is the only entry point
// for Fit, and its signature takes no resume: a tailored resume, its headline or its bullets cannot reach the score.
import { loadAtsConfig, loadCandidate, withHash, sha256, canonicalJson } from "./config.mjs";
import { parseJobDescription, normalizeJobDescription, phrase } from "./jd-parse.mjs";
import { scoreJobMatch, familyFor, levelFor } from "./match.mjs";
import { keywordCoverage } from "./evidence.mjs";
import { evaluateKnockouts } from "./knockouts.mjs";
import { buildMaster } from "./master.mjs";

let defaults;
function context(overrides = {}) {
  defaults ??= (() => {
    const config = loadAtsConfig();
    // Repetition across a whole bank is not stuffing; that check belongs to one printed resume.
    const fitConfig = withHash({ ...structuredClone({ ...config, hash: undefined }), scoring: { ...structuredClone(config.scoring), job_match: { ...structuredClone(config.scoring.job_match), stuffing: { ...config.scoring.job_match.stuffing, warning_repetitions: 1e9, penalty: 0 }, depth: config.scoring.fit.depth } } });
    const master = buildMaster();
    return { config: fitConfig, candidate: loadCandidate(), master, masterHash: sha256(canonicalJson(master)).slice(0, 16) };
  })();
  return { ...defaults, ...overrides };
}
/** What a saved Fit was computed with: when either changes, a saved Fit is stale and is recomputed. */
// Bump when the stored shape or extraction semantics change (5: evidence validity, coverage-aware confidence and requirement-only scoring;
// 6: one requirement per skill spelling, items listed but not scored, over-the-band heads-up;
// 7: a title outside your roles caps Fit).
export const fitIdentity = () => { const c = context(); return { config_hash: c.config.hash, master_hash: c.masterHash, candidate_hash: sha256(canonicalJson(c.candidate)).slice(0, 16), shape: 7 }; };
export const resetFitContext = () => { defaults = undefined; };

function confidenceOf(match, cfg, { blank, unrecognized = [] }) {
  const scored = match.skill_ledger.total.total + (match.categories.find((c) => c.key === "experience_alignment")?.items.length || 0);
  const w = match.applicable_weight;
  const lowReasons = [];
  if (blank) lowReasons.push("No job description was saved; scored from the title alone");
  if (!match.skill_ledger.total.total) lowReasons.push("No skills found to compare");
  if (w < cfg.low_below_applicable_weight) lowReasons.push(`The posting gave us something to score for only ${w} of 100 points`);
  if (scored < cfg.low_below_scored_requirements) lowReasons.push(`Only ${scored} scorable requirement${scored === 1 ? "" : "s"} found`);
  const reviewReasons = [];
  if (match.unparsed_requirements.length) reviewReasons.push(`${match.unparsed_requirements.length} qualification lines need manual review; they were not fully assessed`);
  if (unrecognized.length) reviewReasons.push(`${unrecognized.length} requirement groups contain unrecognized technologies`);
  if (match.coverage.missing_job_title) reviewReasons.push("No job title was supplied for role alignment");
  const level = lowReasons.length ? "low" : !reviewReasons.length && w >= cfg.high_from_applicable_weight && scored >= cfg.high_from_scored_requirements ? "high" : "medium";
  return { level, applicable_weight: w, scored_requirements: scored, reasons: [...lowReasons, ...reviewReasons] };
}

// Only skills the dictionary knows are compared: a capitalized word the parser could not place ("Retail", "Government")
// is not a skill, and a requirement we cannot recognize is never held against you. They are listed, not scored.
function knownSkill(requirement, config) {
  const known = new Set(Object.entries(config.skills).flatMap(([name, skill]) => [name, ...(skill.variants || [])]).map((t) => t.toLowerCase()));
  return requirement.alternatives.some((a) => known.has(String(a).toLowerCase()));
}

// Over the band: the posting is aimed lower than your experience ("0-2 years", "entry level") while your positions add up
// to more, or include a senior title. A heads-up for your judgment only: it never changes Fit or blocks a job.
function overBand(jd, years, master, config) {
  const seniority = config.scoring.job_match.seniority;
  const maximum = jd.years?.maximum ?? null;
  const senior = master.experience.map((e) => e.title).filter(Boolean).find((t) => levelFor(t, seniority) >= seniority.levels.senior) || null;
  const entryYears = config.scoring.fit.over_band?.entry_level_years ?? 2;
  const overYears = maximum != null && years > maximum + (config.scoring.fit.over_band?.range_slack_years ?? 1);
  const overEntry = Boolean(jd.entry_level) && (years > entryYears || Boolean(senior));
  if (!overYears && !overEntry) return [];
  const ask = maximum != null ? `${jd.years.minimum}–${maximum} years${jd.entry_level ? ", entry level" : ""}` : "an entry-level candidate";
  return [{ type: "over_band", ask, years, senior_title: senior, source: jd.years?.maximum != null ? jd.years.source : jd.entry_level.source,
    reason: `Over the band: the posting asks for ${ask}; your positions add up to ${years} years${senior ? ` and include ${senior}` : ""}. Fit is not lowered.` }];
}

/**
 * Is this title outside the roles your bank supports (scoring.fit.outside_roles)? Outside when it carries a non-tech word
 * and neither says "software" nor names one of your families, or when it names neither a family nor any tech word.
 * No title: not judged.
 */
export function outsideRoles(title, family, master, cfg) {
  const t = String(title || "").trim();
  if (!t || !cfg) return false;
  const yours = Boolean(family && master.families.includes(family));
  const has = (words) => (words || []).find((w) => phrase(t, w)) ?? null;
  if (has(cfg.outside_words) && !yours && !phrase(t, "software")) return true;
  return !yours && !has(cfg.role_words);
}

export function scoreFit(jdText, { title = null, asOf = new Date().toISOString().slice(0, 10), ...overrides } = {}) {
  const { config, candidate, master, masterHash } = context(overrides);
  // Every job gets a Fit. When the posting says little, the number rests on less and Confidence says so.
  jdText = normalizeJobDescription(jdText);
  const blank = !String(jdText || "").trim();
  const jd = parseJobDescription(jdText || "", config);
  if (title) jd.title = title;
  const unrecognized = [...jd.required, ...jd.preferred].filter((r) => !knownSkill(r, config)).map((r) => r.label);
  jd.required = jd.required.filter((r) => knownSkill(r, config));
  jd.preferred = jd.preferred.filter((r) => knownSkill(r, config));
  // Unclassified employer/background mentions must never become requirements.
  const match = scoreJobMatch(master, jd, config, { asOf, fit: true, candidate });
  const ledger = match.skill_ledger;
  const labels = new Set(ledger.skills.flatMap((s) => [s.label, ...s.alternatives].map((x) => x.toLowerCase())));
  const mentioned = keywordCoverage(String(jdText || ""), "", config).map((k) => k.name).filter((n) => !labels.has(n.toLowerCase()));
  const unscored = (jd.unscored || []).filter((t) => !labels.has(t.toLowerCase()) && !unrecognized.some((u) => u.toLowerCase() === t.toLowerCase()));
  // A title outside your roles: Fit is capped (a posting with no skill requirements is otherwise scored on soft
  // categories only, and a nursing residency came out at 86) and the heads-up says why. The job is never hidden.
  const family = familyFor(jd.title, config.scoring.job_match.role);
  const outsideCfg = config.scoring.fit.outside_roles;
  const outside = outsideRoles(jd.title, family, master, outsideCfg);
  const score = outside && match.score > outsideCfg.cap ? outsideCfg.cap : match.score;
  const headsUp = overBand(jd, match.years_experience, master, config);
  if (outside) headsUp.unshift({ type: "outside_roles", title: jd.title, uncapped: match.score,
    reason: `Outside your roles: "${jd.title}" isn't a software, data or AI role your bank supports, so Fit is held at ${outsideCfg.cap}${match.score > outsideCfg.cap ? ` (it would be ${Math.round(match.score)})` : ""}.` });
  return {
    kind: "fit", outside_roles: outside, score, uncapped_score: outside ? match.score : undefined, config_hash: config.hash, master_hash: masterHash, as_of: asOf,
    confidence: confidenceOf(match, config.scoring.fit.confidence, { blank, unrecognized }),
    ledger: { ...ledger, mentioned, unrecognized, unscored, unparsed: jd.unparsed },
    heads_up: headsUp,
    knockouts: evaluateKnockouts({ jd, jdText, ledger, years: match.years_experience, candidate, master, config }),
    categories: match.categories, not_applicable: match.not_applicable, unknown_requirements: match.unknown_requirements,
    accounting: match.accounting, recommendations: match.recommendations, coverage: match.coverage,
    note: "Fit compares your whole bank with the posting. It never reads a tailored resume.",
  };
}
