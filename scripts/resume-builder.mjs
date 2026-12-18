// Resume builder (apply.atriveo.com/resume_builder): edit a resume's content, keep the template.
// Design, data flow and decisions: docs/resume-builder.md.
//
// A resume is its composition (which bank bullets, in which order, under which employer or project), its header
// title and its skills lines. The builder edits only those and renders them with the pipeline's own renderer
// (assembleAcResume) and compiler (tectonic), so the template can't change.
//
//   loadResume   a job's current resume (job_url) or a track's general resume, as editable sections, plus the
//                bank bullets each section may use
//   renderDraft  composes the edit, compiles it into OUT_ROOT/.builder-drafts/<id>/, runs the checks
//   saveDraft    keeps a draft: a job gets <run dir>/edits/<n>/ and its resume (and its applications') point there;
//                a track's general resume is replaced in place, the generated one kept in generated/
//   revertJob    a job back to its generated resume
//   atsOf        the ATS score (Job Match + Resume Ready, scripts/ats) of a resume folder, saved as its ats-score.json
//   startPasted  a resume from a job description you paste: the pipeline's own build (tailorOneAc), kept under
//                OUT_ROOT/pasted/<id>/ and listed in Mongo builder_resumes; standalone (never a job, never on Today)
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { loadBank } from "./ac-bank.mjs";
import { assembleAcResume, EDUCATION_ROWS, ossHeading, toolsFromBullets } from "./ac-tex.mjs";
import { RESUME_BOTTOM_MARGIN_PT } from "./resume-page.mjs";

// The open source project prints a heading and tools built from its bullets (ac-tex.mjs ossHeading), so the builder
// shows the same: "Kiali, Numaflow (Open Source)" with Go, Kubernetes. Every other project keeps its fixed name.
const autoTools = (bullets, role) => (role === "open-source" ? ossHeading(bullets).tools : toolsFromBullets(bullets, role));
const headingOf = (bullets, role) => (role === "open-source" && bullets.length ? ossHeading(bullets).text : null);
import { displayUrl } from "./ats/patterns.mjs";
import { allowedProjects, bankForTrack, classifyTrack, employerTitle, loadTracks, RESUME_MIN_PROJECTS } from "./ac-tracks.mjs";
import { resolveExperienceMeta, resolveProjectMeta, roleKindOf, sortProjectsByRecency } from "./ac-role-meta.mjs";
import { jdSkillMatch, loadSkills } from "./ac-jd-skills.mjs";
import { loadApprovedSkills } from "./ats/match-cli.mjs";
import { buildSkillsEvidenceAudit } from "./ac-skills.mjs";
import { SKILLS_LIBRARY } from "./skills-library.mjs";
import { resolveHeaderLocation } from "./ac-header-location.mjs";
import { loadResumeProfile } from "./resume-profile.mjs";
import { lintBullet, openingVerb as bankVerb, resumeRoles, techPattern } from "./ac-bullet-rules.mjs";
import { OVERLAY_COLLECTION, readOverlay, syncOverlay } from "./ac-bank-overlay.mjs";
import { PROJECT_SLUG_TO_NAME, ROLE_SLUG_TO_NAME } from "./ac-role-meta.mjs";
import { measurePdf } from "./ac-page-fill.mjs";
import { readyBrief, resumeMatchOf, resumeReadyOf } from "./applications-analytics.mjs";
import { loadAtsConfig } from "./ats/config.mjs";
import { loadBank as loadAtsBank } from "./ats/match-cli.mjs";
import { scoreAndSaveRun } from "./ats/persist.mjs";
import { swapsFor } from "./swap-store.mjs";

export const OUT_ROOT = process.env.TAILOR_OUT_ROOT?.trim() || path.join(os.homedir(), "Documents", "tailored-resumes");
const PDF = "Atishay Kasliwal.pdf";

/** The general resume of each track (scripts/general-resumes.mjs builds them): its folder under OUT_ROOT/general. */
export const GENERAL_RESUMES = {
  "software-engineer": { label: "SWE", title: "Software Engineer", folder: "Software Engineer" },
  "ai-engineer": { label: "AI", title: "AI Engineer", folder: "AI Engineer" },
  "data-analytics": { label: "Data Analyst", title: "Data Analyst", folder: "Data Analyst" },
  "data-science": { label: "DS", title: "Data Scientist", folder: "Data Scientist" },
  "forward-deployed": { label: "FDE", title: "Forward Deployed Engineer", folder: "Forward Deployed Engineer" },
};

export class BuilderError extends Error {}

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };
const inOutRoot = (p) => path.resolve(p).startsWith(path.resolve(OUT_ROOT) + path.sep);
const openingVerb = (text) => (String(text).trim().match(/^([A-Za-z]+)/) || [])[1]?.toLowerCase() ?? "";

/** A saved edit keeps the composition it was rendered from here; a generated run keeps it in composition.json. */
const EDIT_FILE = "builder.json";
function compositionAt(dir) {
  const edit = readJson(path.join(dir, EDIT_FILE));
  if (edit?.sections) return { headerTitle: edit.headerTitle, skills: edit.skills, sections: edit.sections, location: edit.location ?? null, email: edit.email ?? null, city: edit.city ?? null };
  const run = readJson(path.join(dir, "composition.json"));
  if (!run?.composition) throw new BuilderError("This resume has no composition to edit (built before the builder existed). Rebuild it first.");
  const c = run.composition;
  // A section keeps the tools line the generator printed (a track's project_stacks), so the page shows the same one.
  const sec = (kind) => (b) => ({ role: b.role, kind, bullets: (b.bullets || []).map((x) => ({ ac_id: x.ac_id, facet: x.facet ?? null, text: x.text })), stack: b.stack?.length ? [...b.stack] : null });
  return {
    headerTitle: run.header_title ?? null,
    skills: run.skills ?? c.skills ?? [],
    sections: [...(c.experience || []).map(sec("experience")), ...(c.projects || []).map(sec("project"))],
    location: null,
    email: null,
    city: null,
  };
}

/** Every bank bullet a section may use: each variant of each entry for that employer or project. */
function bankOptions(bank) {
  const out = {};
  for (const ac of bank.acs) {
    if (!ac.role) continue;
    for (const v of ac.variants || []) {
      if (!v?.text) continue;
      (out[ac.role] ??= []).push({ ac_id: ac.id, facet: v.facet ?? null, text: String(v.text).replace(/\s+/g, " ").trim() });
    }
  }
  return out;
}

/**
 * The template's fixed parts, for the page's live preview (HTML in the same layout as the PDF): your name and links,
 * education, each employer's dates, place and title, each project's dates and order. Stony Brook's title follows the
 * header title (sbTitleOverrides, levelWords: as ac-tracks.employerTitle does).
 */
function layoutOf(bank) {
  const me = loadResumeProfile();
  const kinds = roleKind(bank);
  const exp = Object.keys(kinds).filter((r) => kinds[r] === "experience");
  const projs = Object.keys(kinds).filter((r) => kinds[r] === "project");
  const ranked = sortProjectsByRecency(projs.map((role) => ({ role }))).map((p) => p.role);
  return {
    name: me.name, phone: me.phone || null, linkedinUrl:me.linkedin||null,githubUrl:me.github||null, linkedin: me.linkedin ? displayUrl(me.linkedin) : null, github: me.github ? displayUrl(me.github) : null,
    education: EDUCATION_ROWS,
    roles: Object.fromEntries(exp.map((r) => { const m = resolveExperienceMeta(r); return [r, { name: labelOf(r), dates: m.dates, place: m.loc, order: m.order || 0,
      title: r === "stony-brook" ? null : employerTitle(r, null) || (r === "wake-forest" ? "AI/ML Engineer" : m.title) }]; })),
    projects: Object.fromEntries(projs.map((r) => [r, { name: labelOf(r), dates: resolveProjectMeta(r).dates, rank: ranked.indexOf(r) }])),
    sbTitleOverrides: loadTracks().stony_brook_title_overrides ?? {},
    sbTitlePatterns: loadTracks().stony_brook_title_patterns ?? [],
    // Tracks in match order with their Stony Brook title, so the live preview names it as the PDF does.
    sbTrackTitles: ((t) => (t.order || Object.keys(t.tracks || {})).map((id) => ({ patterns: t.tracks?.[id]?.title_patterns ?? [], exclude: t.tracks?.[id]?.exclude_patterns ?? [], title: t.tracks?.[id]?.stony_brook_title ?? null, employers: t.tracks?.[id]?.employer_titles ?? {} })))(loadTracks()),
  };
}

// Experience or project, from the employer's or project's own definition (roleKindOf), never from one bullet's
// slot_kind: a mislabelled bullet once made Atriveo an "employer" with no dates and a lowercase name (2026-10-23).
const roleKind = (bank) => Object.fromEntries([...new Set(bank.acs.map((a) => a.role).filter(Boolean))].map((r) => [r, roleKindOf(r, bank.bank_dir)]));
const labelOf = (role) => ROLE_SLUG_TO_NAME[role] || PROJECT_SLUG_TO_NAME[role] || role;

async function jobDoc(db, jobUrl) {
  const docs = await db.collection("jobs").find({ job_url: jobUrl }, { projection: { _id: 0, job_url: 1, company: 1, title: 1, location: 1, resume: 1, "fit.ledger.skills": 1 } }).toArray();
  const doc = docs.find((d) => d.resume?.status === "success" && d.resume?.pdf_path) ?? null;
  if (!doc) throw new BuilderError("This job has no resume yet.");
  return { doc, docs };
}
const jdOf = async (db, jobUrl) => (await db.collection("descriptions").findOne({ job_url: jobUrl }, { projection: { description: 1 } }))?.description ?? null;

// ── ATS score: the same deterministic scorer as Job matching and Today (scripts/ats) ─────────────────────────────

/**
 * The posting a resume is scored against: { jd, role } (role is the title the scorer aligns the headline with), or
 * null for a track's general resume. A job's comes from its generated run (jd.txt and meta.json, what the resume was
 * tailored to, as Job matching scores it), else the job's description; a pasted resume's from what you pasted.
 */
function postingFor(source, { doc = null, pasted = null, jd = null } = {}) {
  if (source.kind === "job") {
    const runDir = doc?.resume ? path.dirname(doc.resume.generated_pdf_path ?? doc.resume.pdf_path) : null;
    let runJd = null;
    try { runJd = runDir ? fs.readFileSync(path.join(runDir, "jd.txt"), "utf8") : null; } catch { /* older run */ }
    const text = runJd?.trim() ? runJd : jd;
    if (!String(text ?? "").trim()) return null;
    return { jd: text, role: (runDir && readJson(path.join(runDir, "meta.json"))?.role) || doc?.title || source.title || null };
  }
  if (source.kind === "pasted") return String(pasted?.jd ?? "").trim() ? { jd: pasted.jd, role: pasted.title || source.title || null } : null;
  return null;
}

/** The posting and the page measure beside a resume PDF, as a tailoring run leaves them (the scorer reads them there). */
function preparePosting(dir, posting, { overwrite = false } = {}) {
  const write = (name, text) => {
    const f = path.join(dir, name);
    if (!overwrite && fs.existsSync(f)) return;
    try { if (fs.readFileSync(f, "utf8") === text) return; } catch { /* new */ }
    fs.writeFileSync(f, text);
  };
  if (posting) {
    write("jd.txt", posting.jd);
    write("meta.json", `${JSON.stringify({ role: posting.role ?? null, written_by: "resume-builder" }, null, 2)}\n`);
  }
  // Resume Ready counts the empty lines under the last one (page-fill.json, as the build writes it).
  const fill = path.join(dir, "page-fill.json");
  if (overwrite || !fs.existsSync(fill)) {
    try { const m = measurePdf(path.join(dir, PDF)); write("page-fill.json", `${JSON.stringify({ final_pages: m.pages, final_gap_pt: Math.max(0, m.bottom_gap_pt), written_by: "resume-builder" }, null, 2)}\n`); }
    catch { /* no poppler: Resume Ready skips the empty-line check */ }
  }
}

let atsCache = null;
const atsInputs = () => (atsCache ??= { config: loadAtsConfig(), bank: loadAtsBank() });

/**
 * The ATS score of the resume in dir, saved beside it as ats-score.json (so Job matching and Today read the same):
 * { posting, match: Job Match as resumeMatchOf gives it (score, required, preferred, coverage) or null, ready: Resume
 * Ready (status, reasons) or null, note, error }. Never throws: a resume that can't be scored still renders and saves.
 * A score saved for these exact inputs today is reused (scoreAndSaveRun), so a repeat costs a file hash.
 */
export function atsOf(dir, posting, { fit = null, overwrite = false } = {}) {
  const pdf = path.join(dir, PDF);
  try {
    preparePosting(dir, posting, { overwrite });
    const { saved } = scoreAndSaveRun(dir, atsInputs());
    const match = posting ? resumeMatchOf(pdf) : null;
    return { posting: Boolean(posting), match, ready: readyBrief(resumeReadyOf(pdf, fit)),
      note: !posting ? "No posting to score against" : match?.score == null ? (saved.note ?? "Job Match needs manual review") : null };
  } catch (e) {
    return { posting: Boolean(posting), match: null, ready: null, note: null, error: `Couldn't score this resume: ${String(e?.message || e).slice(0, 200)}` };
  }
}

// ── Resumes from a pasted job description ─────────────────────────────────────────────────────────────────────

export const PASTED_COLLECTION = "builder_resumes";
const pastedDir = (id) => path.join(OUT_ROOT, "pasted", String(id).replace(/[^a-f0-9]/g, ""));
/** A track's general resume or a pasted resume: both live in one folder, edits replace the PDF in place. */
const folderOf = (source) => source.kind === "track" ? (GENERAL_RESUMES[source.track] ? path.join(OUT_ROOT, "general", GENERAL_RESUMES[source.track].folder) : null)
  : source.kind === "pasted" ? pastedDir(source.pasted) : null;

// A role as a posting's heading writes it: a capitalised role noun ("Senior Data Engineer", not "a full-stack engineer").
const ROLE_WORDS = /\b(Engineer|Developer|Scientist|Analyst|Architect|Manager|Specialist|Consultant|Intern|Designer|Researcher|Administrator|Programmer)s?\b/;
const NOT_A_NAME = /^(the|our|this|us|you|your|role|team|job|company|position|opportunity|we|it)$/i;
const US_STATES = new Set("AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY".split(" "));
const tidy = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);

/** Company, role title and location as the posting's text gives them (a first guess you can correct). */
export function guessPosting(jd) {
  // Plain text: no HTML tags, no Markdown escapes ("Software Engineer\-React").
  const text = String(jd || "").replace(/\r/g, "").replace(/<\/(p|div|li|h\d)>|<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/\\([-+()#*_.!\[\]|\\])/g, "$1");
  const lines = text.split("\n").map((l) => l.replace(/^[#*\s-]+|[*\s]+$/g, "").trim()).filter(Boolean).slice(0, 60);
  const label = (re) => { for (const l of lines) { const m = l.match(re); if (m?.[1]?.trim()) return m[1].trim(); } return ""; };
  let title = label(/^(?:job\s*title|title|position|role(?:\s*name)?|job)\s*[:\-–]\s*(.{3,90})$/i);
  // The first short line naming a role, that isn't a requirement ("4+ years of software engineering…") or a sentence.
  if (!title) title = lines.find((l) => l.length <= 90 && l.split(/\s+/).length <= 12 && ROLE_WORDS.test(l) && !/[:.?!]$/.test(l)
    && !/^[\d\\(+]/.test(l) && !/https?:|www\./i.test(l) && !/\b(years?|experience|degree|you|we|our|will|with|ability|skills?|interview|compensation|salary|benefits|description|pay)\b/i.test(l) && /^[A-Z]/.test(l) && !/^(about|as a|in this|the|a|an|track \d)\b/i.test(l)) ?? "";
  title = title.replace(/\s+(?:at|@)\s+.+$/i, "").replace(/\s*[|(].*$/, "").replace(/[\\\s]+$/, "").trim();
  let company = label(/^(?:company|employer|organization)\s*[:\-–]\s*(.{2,60})$/i);
  // A name: capitalised words on one line ("Amazon Web Services", "Bank of America").
  const name = "([A-Z][\\w&.'’-]*(?:[ \\t]+(?:[A-Z][\\w&.'’-]*|of|and|&)){0,4})";
  const patterns = [
    [new RegExp(`${name}[ \\t]+(?:is|are)[ \\t]+(?:an|a|proud to be an?)[ \\t]+equal[ \\t]+(?:opportunity|employment)`), text], // most postings end with this
    [new RegExp(`\\bAbout[ \\t]+${name}`), text.slice(0, 6000)],
    [new RegExp(`\\b(?:[Aa]t|[Jj]oin|[Ww]elcome to|[Ww]hy)[ \\t]+${name}[,.!?]`), text.slice(0, 6000)],
    [new RegExp(`(?:^|\\n)${name}[ \\t]+is[ \\t]+(?:a|an|the|hiring)\\b`), text.slice(0, 6000)],
  ];
  for (const [re, hay] of patterns) {
    if (company) break;
    const m = hay.match(re);
    const c = m?.[1]?.replace(/\s+(?:and|of|&)$/i, "").trim();
    if (c && !NOT_A_NAME.test(c.split(/\s+/)[0])) company = c;
  }
  let location = label(/^(?:location|locations|office|based in)\s*[:\-–]\s*(.{2,60})$/i);
  if (!location) {
    for (const m of text.slice(0, 6000).matchAll(/\b([A-Z][a-zA-Z.]+(?:[ \t][A-Z][a-zA-Z.]+){0,2}),[ \t]?([A-Z]{2})\b/g)) if (US_STATES.has(m[2]) && !/^(USA?|United States)$/i.test(m[1])) { location = `${m[1]}, ${m[2]}`; break; }
  }
  if (!location && /\bremote\b/i.test(text.slice(0, 3000))) location = "Remote";
  location = location.replace(/\s*\(.*$/, "").replace(/\s+\d{5}(?:-\d{4})?\b.*$/, "");
  return { company: tidy(company, 60), title: tidy(title, 90), location: tidy(location, 60) };
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Build a resume for a pasted job description; returns { source } to open in the builder. email: the header's email
 * (blank: the resume profile's); another than the profile's re-renders the built resume with it before it's kept.
 */
export async function startPasted(db, { jd, company = "", title = "", location = "", email = "" } = {}) {
  const text = String(jd || "").replace(/\r/g, "").trim().slice(0, 30_000);
  if (text.length < 300) throw new BuilderError("Paste the whole job description: a few paragraphs at least.");
  const chosenEmail = tidy(email, 80);
  if (chosenEmail && !EMAIL.test(chosenEmail)) throw new BuilderError(`"${chosenEmail}" isn't an email address`);
  const ownEmail = chosenEmail && chosenEmail.toLowerCase() !== String(loadResumeProfile().email || "").toLowerCase() ? chosenEmail : null;
  const g = guessPosting(text);
  // The title steers the track and prints in the header, so it's never made up.
  const posting = { company: tidy(company, 60) || g.company || "Pasted job", title: tidy(title, 90) || g.title, location: tidy(location, 60) || g.location || null };
  if (!posting.title) throw new BuilderError("Add the role title (the posting's text doesn't say it).");
  await syncOverlay(db);
  const id = crypto.randomBytes(5).toString("hex");
  // Its own build folder, built fresh: a cached compile is copied in without the composition the builder edits.
  const buildDir = path.join(OUT_ROOT, "pasted", ".build", id);
  fs.mkdirSync(buildDir, { recursive: true });
  // The pipeline that builds Today's resumes: track, bullets and skills chosen for this posting. You chose it, so a
  // borderline fit still builds; a posting you can't apply to (eligibility) is refused with its reason.
  const { tailorOneAc } = await import("./tailor-ac.mjs");
  const result = await tailorOneAc({ ...posting, job_url: `pasted:${id}`, jd: text, force_borderline: true }, 1, buildDir, { sendPhase: () => {}, log: () => {} }, { planner: "v2", forceRecompile: true });
  try {
    if (result.status !== "ok" || !result.pdfPath || !fs.existsSync(result.pdfPath)) throw new BuilderError(result.error ? `Couldn't build it: ${result.error}` : `Couldn't build it (${result.status}).`);
    const dir = pastedDir(id);
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(result.pdfPath, path.join(dir, PDF));
    for (const f of ["composition.json", "resume.tex"]) fs.copyFileSync(path.join(path.dirname(result.pdfPath), f), path.join(dir, f));
  } finally {
    fs.rmSync(buildDir, { recursive: true, force: true });
  }
  const at = new Date().toISOString();
  await db.collection(PASTED_COLLECTION).insertOne({ _id: id, ...posting, jd: text, ...(ownEmail && { email: ownEmail }), edited: false, createdAt: at, updatedAt: at });
  const source = { kind: "pasted", pasted: id, company: posting.company, title: posting.title, location: posting.location };
  // Your email in the header: the built resume rendered again with it (the builder's own render, same template), kept
  // as the generated resume; the record's email is what the editor shows for it.
  if (ownEmail) {
    try {
      const base = await loadResume(db, source);
      const draft = await renderDraft(db, { source, headerTitle: base.headerTitle, email: ownEmail, city: base.city, skills: base.skills, sections: base.sections });
      if (draft.pages !== 1) throw new BuilderError(`With ${ownEmail} the resume runs to ${draft.pages ?? "?"} pages.`);
      const dir = pastedDir(id);
      for (const f of [PDF, "resume.tex", ...SCORE_FILES]) if (fs.existsSync(path.join(path.dirname(draft.pdfPath), f))) fs.copyFileSync(path.join(path.dirname(draft.pdfPath), f), path.join(dir, f));
    } catch (e) {
      await deletePasted(db, id);
      throw e instanceof BuilderError ? e : new BuilderError(`Couldn't put your email on it: ${String(e?.message || e).slice(0, 300)}`);
    }
  }
  return { ok: true, source };
}

/** Your pasted resumes, newest first. */
export async function listPasted(db) {
  const docs = await db.collection(PASTED_COLLECTION).find({}, { projection: { jd: 0 } }).sort({ createdAt: -1 }).limit(50).toArray();
  return { ok: true, email: loadResumeProfile().email || "", resumes: docs.map((d) => ({ id: d._id, company: d.company, title: d.title, location: d.location ?? null, edited: Boolean(d.edited), createdAt: d.createdAt, updatedAt: d.updatedAt, pdfPath: fs.existsSync(path.join(pastedDir(d._id), PDF)) ? path.join(pastedDir(d._id), PDF) : null })) };
}

/** Delete a pasted resume (its record and its folder). */
export async function deletePasted(db, id) {
  const dir = pastedDir(id);
  if (!String(id || "").match(/^[a-f0-9]{10}$/)) throw new BuilderError("Unknown resume");
  await db.collection(PASTED_COLLECTION).deleteOne({ _id: id });
  fs.rmSync(dir, { recursive: true, force: true });
  return { ok: true };
}

/** What the builder opens: { source, headerTitle, skills, sections, options, roles, current, jd, ats }. */
export async function loadResume(db, opts = {}) {
  const { posting, fit, ...resume } = await openResume(db, opts);
  return resume;
}

/** loadResume, plus what a draft is scored with: the posting ({ jd, role } or null) and the job's Fit. */
async function openResume(db, { jobUrl = null, track = null, appId = null, pasted = null } = {}) {
  if (db) await syncOverlay(db);
  // An application (a Today card) edits the resume of its job: the first of its job URLs that has one.
  if (!jobUrl && appId) {
    const app = await db.collection("applications").findOne({ _id: appId }, { projection: { jobUrls: 1 } });
    const urls = app?.jobUrls ?? [];
    const withResume = await db.collection("jobs").findOne({ job_url: { $in: urls }, "resume.status": "success", "resume.pdf_path": { $ne: null } }, { projection: { job_url: 1 } });
    if (!withResume) throw new BuilderError("This application's job has no resume yet.");
    jobUrl = withResume.job_url;
  }
  const bank = loadBank();
  let source, dir, jd = null, generated = null, posting = null, fit = null, pastedEmail = null;
  if (jobUrl) {
    const { doc } = await jobDoc(db, jobUrl);
    dir = path.dirname(doc.resume.pdf_path);
    generated = doc.resume.generated_pdf_path ?? null;
    source = { kind: "job", jobUrl, company: doc.company ?? "", title: doc.title ?? "", location: doc.location ?? null };
    jd = await jdOf(db, jobUrl);
    posting = postingFor(source, { doc, jd });
    fit = doc.fit ?? null;
  } else if (pasted) {
    const doc = await db.collection(PASTED_COLLECTION).findOne({ _id: String(pasted) });
    if (!doc) throw new BuilderError("That resume was deleted.");
    dir = pastedDir(doc._id);
    generated = fs.existsSync(path.join(dir, "generated", PDF)) ? path.join(dir, "generated", PDF) : null;
    source = { kind: "pasted", pasted: doc._id, company: doc.company ?? "", title: doc.title ?? "", location: doc.location ?? null };
    jd = doc.jd ?? null;
    posting = postingFor(source, { pasted: doc });
    pastedEmail = doc.email ?? null;
  } else if (track && GENERAL_RESUMES[track]) {
    dir = path.join(OUT_ROOT, "general", GENERAL_RESUMES[track].folder);
    generated = fs.existsSync(path.join(dir, "generated", PDF)) ? path.join(dir, "generated", PDF) : null;
    source = { kind: "track", track, company: "", title: GENERAL_RESUMES[track].title, location: null };
  } else throw new BuilderError("Open a job's resume, a track's general resume or a pasted one.");
  if (!fs.existsSync(path.join(dir, PDF))) throw new BuilderError("The resume file isn't on this server yet.");
  const c = compositionAt(dir);
  const kinds = roleKind(bank);
  const resumeTrack = classifyTrack(c.headerTitle || source.title);
  const allowed = new Set(allowedProjects(resumeTrack));
  // The header's email and city as this resume prints them (yours if you changed them, else the profile's / the posting's).
  const me = loadResumeProfile();
  return {
    ok: true,
    source,
    headerTitle: c.headerTitle,
    email: c.email ?? pastedEmail ?? me.email ?? "",
    city: c.city ?? resolveHeaderLocation(source.location, me.location) ?? "",
    skills: c.skills,
    // A project's tools line: yours (stack set) or the one the bullets give (stackAuto), as the PDF shows it.
    sections: c.sections.map((s) => ({ ...s, label: labelOf(s.role), heading: headingOf(s.bullets, s.role), stack: s.stack ?? null, stackAuto: autoTools(s.bullets, s.role) })),
    // Bullets this resume's track may use: a track's own bullets (tracks: [...]) only on that track's resumes.
    options: bankOptions(bankForTrack(bank, resumeTrack)),
    // Employers, and the projects this resume's track may print (allowedProjects): "Add a project" offers only these.
    roles: Object.entries(kinds).filter(([role, kind]) => kind === "experience" || allowed.has(role)).map(([role, kind]) => ({ role, kind, label: labelOf(role) })),
    track: resumeTrack,
    minProjects: RESUME_MIN_PROJECTS,
    current: { pdfPath: path.join(dir, PDF), edited: Boolean(generated), generatedPdfPath: generated, pages: pageCount(path.join(dir, PDF)), room: pageRoom(path.join(dir, PDF)) },
    jd: jd ? jd.slice(0, 20_000) : null,
    layout: layoutOf(bank),
    // The saved resume's ATS score (Job Match and Resume Ready), against the posting a draft is scored against too.
    ats: atsOf(dir, posting, { fit }),
    posting,
    fit,
    // Whether you already marked this resume's job applied ("Applied?" in the builder).
    applied: db ? await appliedStateOf(db, source) : null,
  };
}

// ── "Applied?": mark the job this resume is for as applied, with the link you applied through ────────────────────
// The same record as Today's "Mark applied" (a job_swipes row with direction "applied", which every screen's applied
// count reads), plus the posting's company/title and the resume it was sent with, so the tracker keeps consistent data.
/** What ties an applied record to its resume: the job's URL, or the pasted resume. A track resume is reused for many jobs, so it has none. */
const appliedRefOf = (source) => source.kind === "job" ? source.jobUrl : source.kind === "pasted" ? `pasted:${source.pasted}` : null;
function cleanLink(link) {
  const text = String(link ?? "").trim();
  if (!text) return null;
  let u;
  try { u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`); } catch { throw new BuilderError(`"${text.slice(0, 60)}" isn't a link`); }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new BuilderError("The link must start with https://");
  if (!u.hostname.includes(".")) throw new BuilderError(`"${text.slice(0, 60)}" isn't a link`);
  return u.href.slice(0, 2000);
}
async function appliedRecordOf(db, source) {
  const ref = appliedRefOf(source);
  return ref ? db.collection("job_swipes").findOne({ direction: "applied", resume_ref: ref }, { projection: { job_url: 1, applied_at: 1, swiped_at: 1, apply_link: 1 } }) : null;
}
async function appliedStateOf(db, source) {
  const row = await appliedRecordOf(db, source);
  return row ? { at: row.applied_at || row.swiped_at || null, link: row.apply_link ?? null } : null;
}
/**
 * Mark this resume's job applied. link (optional): where you applied, saved with the record. A job is recorded under its
 * own URL; a pasted resume under the link (else under the resume); a track resume once per submit. Marking the same
 * job or pasted resume again updates its one record, so it never counts twice.
 */
export async function markResumeApplied(db, { source, link = null } = {}, now = new Date()) {
  if (!source || !["job", "pasted", "track"].includes(source.kind)) throw new BuilderError("Open a resume first.");
  // Only a resume that exists (the same checks as opening it).
  const base = await openResume(db, source.kind === "job" ? { jobUrl: source.jobUrl } : source.kind === "pasted" ? { pasted: source.pasted } : { track: source.track });
  const src = base.source;
  const applyLink = cleanLink(link);
  const at = now.toISOString();
  const existing = await appliedRecordOf(db, src);
  const key = src.kind === "job" ? src.jobUrl : existing?.job_url ?? applyLink ?? (src.kind === "pasted" ? `pasted:${src.pasted}` : `track:${src.track}:${at}`);
  await db.collection("job_swipes").updateOne({ job_url: key }, {
    $set: { job_url: key, direction: "applied", swiped_at: at, applied_at: existing?.applied_at || at, date: at.slice(0, 10), source: "resume-builder",
      company: src.company || null, title: src.title || null, apply_link: applyLink ?? existing?.apply_link ?? null, resume_ref: appliedRefOf(src) },
  }, { upsert: true });
  const applied = { at: existing?.applied_at || at, link: applyLink ?? existing?.apply_link ?? null };
  return { ok: true, applied: src.kind === "track" ? null : applied };
}

// ── Your bullets: reworded or new, checked by the bank's rules (ac-bullet-rules.mjs) ──────────────────────────────

/** Technologies the text names (skills-library names found in it, as the bank lint matches them). */
function techsIn(text) {
  return [...new Set(loadSkills().map((sk) => sk.name).filter((n) => n && techPattern(n).test(text)))];
}

/**
 * What's wrong with a bullet you wrote, by the bank's rules (RESUME_BULLET_GUIDE.md): length, an approved action
 * verb (not Built / Developed / Trained), no puffery, at most 3 technologies, no "research" at Stony Brook. For the
 * bank (bankWide), also an opening verb no other bullet that can share a resume uses (the bank lint's rule).
 */
export function checkText(role, text, bank = loadBank(), { bankWide = true, acId = null } = {}) {
  const t = String(text || "").replace(/\s+/g, " ").trim();
  if (!t) return ["Write the bullet first."];
  const techs = techsIn(t);
  const issues = lintBullet({ id: acId ?? "new", role, signature_technologies: techs.slice(0, 3) }, t).issues
    .filter((i) => !/^signature tech mismatch/.test(i));
  if (techs.length > 3) issues.push(`names ${techs.length} technologies (${techs.join(", ")}); 3 at most`);
  if (bankWide) {
    const roles = resumeRoles(bank.bank_dir);
    const verb = bankVerb(t);
    const clash = bank.acs.find((a) => a.id !== acId && roles.has(a.role) && (a.variants || []).some((v) => bankVerb(v.text) === verb));
    if (clash && roles.has(role)) issues.push(`"${verb}" already opens ${clash.id} (bullets that can share a resume each need their own opening verb)`);
  }
  return issues;
}

/** Approved action verbs no bullet that can share a resume opens with yet (suggestions when yours is taken). */
export function freeVerbs(bank = loadBank(), limit = 14) {
  const roles = resumeRoles(bank.bank_dir);
  const used = new Set(bank.acs.filter((a) => roles.has(a.role)).flatMap((a) => (a.variants || []).map((v) => bankVerb(v.text))));
  const all = JSON.parse(fs.readFileSync(path.join(bank.bank_dir, "HARVARD_ACTION_VERBS.json"), "utf8"));
  const verbs = [...new Set(Object.values(all.categories).flat().map((v) => String(v)))].filter((v) => /^[A-Za-z]+$/.test(v) && !used.has(v.toLowerCase()) && !/^(built|developed|trained)$/i.test(v));
  return verbs.slice(0, limit);
}

/** A new bank entry for a bullet you wrote: its employer or project, technologies from the text, the role's usual scores. */
function newEntry(id, role, text, bank) {
  const techs = techsIn(text).slice(0, 3);
  const siblings = bank.acs.filter((a) => a.role === role && a.capabilities);
  const caps = {};
  for (const k of ["ai", "backend", "frontend", "data", "cloud", "ml"]) caps[k] = siblings.length ? Math.round(siblings.reduce((n, a) => n + (a.capabilities[k] ?? 0), 0) / siblings.length) : 60;
  return {
    id, role, slot_kind: siblings[0]?.slot_kind ?? (bank.acs.find((a) => a.role === role)?.slot_kind ?? "experience"),
    engineering_identity: siblings[0]?.engineering_identity ?? null, achievement_theme: "your-bullet", display_order: 900, wow_score: 0.7,
    metrics_claimed: [], concepts_claimed: [], signature_technologies: techs, fact: text, capabilities: caps, strength: { recruiter: 7 },
    ats_keywords: techs, facets: { default: { phrase: "your-bullet", keywords: techs.map((x) => x.toLowerCase()) } },
    variants: [{ facet: "default", emphasis: "default", strength: 8, text }], source: "resume-builder",
  };
}

/**
 * Save a bullet to the bank. mode "reword": your wording replaces that bank bullet's (this version of it) for every
 * future resume; mode "new": a new bank entry for that employer or project. Returns the bullet as the resume uses it.
 */
export async function saveBullet(db, { role, text, mode, acId = null, facet = null }) {
  const t = String(text || "").replace(/\s+/g, " ").trim();
  await syncOverlay(db);
  const bank = loadBank();
  if (!bank.acs.some((a) => a.role === role)) throw new BuilderError(`Unknown employer or project: ${role}`);
  const original = mode === "reword" ? bank.acs.find((a) => a.id === acId) : null;
  if (mode === "reword" && (!original || original.role !== role)) throw new BuilderError("That bullet isn't in the bank for this section.");
  const issues = checkText(role, t, bank, { acId: original?.id ?? null });
  if (issues.length) throw new BuilderError(`Not saved: ${issues.join("; ")}`);
  const col = db.collection(OVERLAY_COLLECTION);
  const at = new Date().toISOString();
  let bullet;
  if (mode === "reword") {
    const f = facet ?? original.variants?.[0]?.facet ?? "default";
    const previous = original.variants?.find((v) => (v.facet ?? "default") === f)?.text ?? null;
    await col.updateOne({ _id: `${acId}:${f}` }, { $set: { type: "reword", ac_id: acId, facet: f, text: t, updatedAt: at }, $setOnInsert: { previous, createdAt: at } }, { upsert: true });
    bullet = { ac_id: acId, facet: f, text: t };
  } else if (mode === "new") {
    const n = (await col.countDocuments({ type: "new" })) + 1;
    let id = `AC-U${String(n).padStart(3, "0")}`;
    while (bank.acs.some((a) => a.id === id) || await col.findOne({ _id: id })) id = `AC-U${String(Number(id.slice(4)) + 1).padStart(3, "0")}`;
    await col.insertOne({ _id: id, type: "new", ac: newEntry(id, role, t, bank), createdAt: at });
    bullet = { ac_id: id, facet: "default", text: t };
  } else throw new BuilderError("mode is reword or new");
  await syncOverlay(db);
  return { ok: true, bullet };
}

/** Plain text of a composition, for the JD skill match (what an ATS reads, near enough). */
const textOf = (c) => [c.headerTitle, ...c.sections.flatMap((s) => s.bullets.map((b) => b.text)), ...(c.skills || [])].filter(Boolean).join("\n");

/** Pages, from pdfinfo (tectonic compresses its page objects, so scanning the file for them undercounts). */
function pageCount(pdfPath) {
  const r = spawnSync("pdfinfo", [pdfPath], { encoding: "utf8" });
  const n = Number((r.stdout || "").match(/^Pages:\s+(\d+)/m)?.[1]);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** Room on the page, in bullet lines (10pt type on a 12pt baseline): lines free under the last text of a one-page
 *  resume, or negative, the lines past the first page. From the words' boxes (pdftotext -bbox); null when unreadable.
 *  The template's margins: resume-page.mjs. */
export function pageRoom(pdfPath) {
  const r = spawnSync("pdftotext", ["-bbox", pdfPath, "-"], { encoding: "utf8", maxBuffer: 16 << 20 });
  if (r.status !== 0 || !r.stdout) return null;
  const pages = r.stdout.split("<page ").slice(1).map((pg) => ({
    height: Number(pg.match(/height="([\d.]+)"/)?.[1]),
    bottom: Math.max(0, ...[...pg.matchAll(/yMax="([\d.]+)"/g)].map((m) => Number(m[1]))),
  }));
  if (!pages.length || !pages[0].height) return null;
  if (pages.length === 1) return Math.floor((pages[0].height - RESUME_BOTTOM_MARGIN_PT - pages[0].bottom) / 12);
  return -Math.ceil(pages.slice(1).reduce((n, p) => n + Math.max(0, p.bottom - RESUME_BOTTOM_MARGIN_PT), 0) / 12);
}

/**
 * The edit, checked against the bank: known bullets only (Phase 1), each section's own, no repeated opening verb, at
 * least RESUME_MIN_PROJECTS projects, each one a project the resume's track may print.
 */
function validate(edit, bank, track = classifyTrack(edit.headerTitle)) {
  const byId = new Map(bank.acs.map((a) => [a.id, a]));
  const problems = [];
  const allowed = allowedProjects(track);
  const projects = edit.sections.filter((s) => s.kind === "project");
  for (const p of projects) if (!allowed.includes(p.role)) problems.push(`${labelOf(p.role)} isn't a project this resume's track uses`);
  for (const s of edit.sections) if (roleKindOf(s.role, bank.bank_dir) !== s.kind) problems.push(`${labelOf(s.role)} is ${roleKindOf(s.role, bank.bank_dir) === "project" ? "a project" : "an employer"}, not ${s.kind === "project" ? "a project" : "an employer"}`);
  if (projects.length < RESUME_MIN_PROJECTS) problems.push(`A resume has at least ${RESUME_MIN_PROJECTS} projects; this one has ${projects.length}.`);
  const seen = new Map();
  // A bullet you reworded for the bank keeps its old wording valid on resumes built before (it was the bank's then).
  const earlier = new Map();
  for (const e of readOverlay()?.entries ?? []) if (e.type === "reword" && e.previous) earlier.set(e.ac_id, [...(earlier.get(e.ac_id) ?? []), String(e.previous).replace(/\s+/g, " ").trim()]);
  for (const s of edit.sections) {
    for (const b of s.bullets) {
      // Your wording for this resume only: the bullet rules instead of a bank match.
      if (b.custom) {
        for (const issue of checkText(s.role, b.text, bank, { bankWide: false })) problems.push(`"${b.text.slice(0, 40)}…": ${issue}`);
        const verb = openingVerb(b.text);
        if (seen.has(verb)) problems.push(`"${verb}" opens two bullets (${seen.get(verb)} and your edit)`);
        seen.set(verb, "your edit");
        continue;
      }
      const ac = byId.get(b.ac_id);
      if (!ac) { problems.push(`${b.ac_id} isn't in the bank`); continue; }
      if (ac.role !== s.role) problems.push(`${b.ac_id} belongs to ${labelOf(ac.role)}, not ${labelOf(s.role)}`);
      // Earlier wordings: in the overlay (previous) or, once exported to git, the variant's earlier_texts.
      const versions = [...(ac.variants || []).flatMap((v) => [v.text, ...(v.earlier_texts ?? [])]).map((t) => String(t).replace(/\s+/g, " ").trim()), ...(earlier.get(b.ac_id) ?? [])];
      if (!versions.includes(b.text.trim())) problems.push(`${b.ac_id}'s text isn't one of its bank versions`);
      const verb = openingVerb(b.text);
      if (seen.has(verb)) problems.push(`"${verb}" opens two bullets (${seen.get(verb)} and ${b.ac_id})`);
      seen.set(verb, b.ac_id);
    }
  }
  return problems;
}

// Every skills-library spelling (name, display name, alias) → its canonical name.
let skillSpellings = null;
const librarySkill = (item) => {
  skillSpellings ??= new Map(SKILLS_LIBRARY.flatMap((cat) => cat.skills.flatMap((sk) =>
    [sk.name, sk.displayName, ...(sk.aliases || [])].filter(Boolean).map((form) => [String(form).toLowerCase(), sk.name]))));
  return skillSpellings.get(String(item).trim().toLowerCase()) ?? null;
};

/**
 * Skills-line items your bank doesn't back on this resume (the truth rule the pipeline builds Skills by): a library
 * skill counts when this resume's bullets show it, or it is confirmed / approved with merged PRs and the JD asks
 * for it (ac-skills.mjs buildSkillsEvidenceAudit). Names outside the skills library can't be judged and pass.
 */
export function unbackedSkills(skillsLines, composition, bank, jd) {
  const covered = new Map(buildSkillsEvidenceAudit(composition, bank, jd || "").map((a) => [a.canonical, a.covered]));
  const out = [];
  for (const line of skillsLines || []) {
    for (const item of String(line).slice(String(line).indexOf(":") + 1).split(",").map((x) => x.trim()).filter(Boolean)) {
      const name = librarySkill(item);
      if (name && !covered.get(name) && !out.includes(item)) out.push(item);
    }
  }
  return out;
}

/**
 * Render an edit into a draft PDF and check it. edit = { source, headerTitle, skills, sections } as loadResume gave
 * it, changed. Returns { draftId, pdfPath, pages, problems, jdMatch: { before, after, missing, approved }, ats: { before, after, ms } }
 * (ats: the saved resume's and this draft's ATS score, as atsOf gives them). jdMatch.missing = skills the JD names with no
 * backing at all; approved = ones your approved skills bank backs with open source PRs ({ skill, name, category, source }),
 * which may go on a Skills line but never an employer bullet. skillWarnings: Skills-line items the bank doesn't back on
 * this resume (shown, not enforced; see unbackedSkills). headings: the open source project's printed heading.
 */
export async function renderDraft(db, edit) {
  if (db) await syncOverlay(db);
  const bank = loadBank();
  const base = await openResume(db, edit.source);
  const clean = {
    headerTitle: String(edit.headerTitle || base.headerTitle || "").trim().slice(0, 60),
    email: String(edit.email ?? base.email ?? "").trim().slice(0, 80),
    city: String(edit.city ?? base.city ?? "").trim().slice(0, 40),
    skills: (edit.skills || []).map((s) => String(s).trim()).filter((s) => s.includes(":")).slice(0, 8),
    sections: (edit.sections || []).map((s) => {
      const kind = s.kind === "project" ? "project" : "experience";
      const bullets = (s.bullets || []).map((b) => ({ ac_id: String(b.ac_id), facet: b.facet ?? null, text: String(b.text || "").replace(/\s+/g, " ").trim(), ...(b.custom ? { custom: true } : {}) }));
      // Your tools line (up to 8, short names). None: a project's comes from its bullets, as generated resumes do;
      // an employer prints none.
      const stack = Array.isArray(s.stack) ? [...new Set(s.stack.map((t) => String(t).trim().slice(0, 30)).filter(Boolean))].slice(0, 8) : [];
      return { role: s.role, kind, bullets, stack: stack.length ? stack : null };
    }),
  };
  const problems = validate(clean, bank, base.track);
  if (clean.email && !EMAIL.test(clean.email)) problems.push(`"${clean.email}" isn't an email address`);
  const composition = {
    experience: clean.sections.filter((s) => s.kind === "experience").map((s) => ({ role: s.role, bullets: s.bullets, stack: s.stack })),
    projects: clean.sections.filter((s) => s.kind === "project").map((s) => ({ role: s.role, bullets: s.bullets, stack: s.stack })),
  };
  const me = loadResumeProfile();
  const tex = assembleAcResume(composition, { headerTitle: clean.headerTitle, skillsLines: clean.skills, bank, location: base.source.location,
    profile: { ...me, email: clean.email || me.email }, city: clean.city || null });
  const draftId = crypto.createHash("sha256").update(JSON.stringify([edit.source, tex])).digest("hex").slice(0, 16);
  const dir = path.join(OUT_ROOT, ".builder-drafts", draftId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "resume.tex"), tex);
  fs.writeFileSync(path.join(dir, EDIT_FILE), JSON.stringify({ source: edit.source, ...clean, track: base.track, location: base.source.location, renderedAt: new Date().toISOString() }, null, 2));
  const pdfPath = path.join(dir, PDF);
  if (!fs.existsSync(pdfPath)) {
    const r = spawnSync("tectonic", ["resume.tex"], { cwd: dir, encoding: "utf8", timeout: 120_000 });
    if (r.status !== 0 || !fs.existsSync(path.join(dir, "resume.pdf"))) throw new BuilderError(`The resume didn't compile: ${(r.stderr || r.error || "").toString().slice(-400)}`);
    fs.renameSync(path.join(dir, "resume.pdf"), pdfPath);
  }
  const pages = pageCount(pdfPath);
  if (pages !== 1) problems.push(`It runs to ${pages ?? "?"} pages; one page only.`);
  let jdMatch = null;
  if (base.jd) {
    const skills = loadSkills();
    const before = jdSkillMatch(base.jd, textOf(base), skills);
    const after = jdSkillMatch(base.jd, textOf(clean), skills);
    const approvedSkills = loadApprovedSkills();
    const backing = (name) => {
      const forms = [name, ...((skills.find((sk) => sk.name === name)?.forms || []).map((f) => f.form))].map((f) => String(f).toLowerCase());
      return approvedSkills.find((a) => a.terms.some((t) => forms.includes(t.toLowerCase())));
    };
    const missing = after.missing.map((m) => ({ skill: m.skill, approved: backing(m.skill) }));
    jdMatch = { before: before.score, after: after.score,
      missing: missing.filter((m) => !m.approved).slice(0, 8).map((m) => m.skill),
      approved: missing.filter((m) => m.approved).slice(0, 8).map((m) => ({ skill: m.skill, name: m.approved.name, category: m.approved.category, source: m.approved.sources[0] })) };
  }
  // Each project's tools line as this draft prints it (the page shows the automatic one while you haven't set yours).
  const stacks = Object.fromEntries(clean.sections.map((s) => [s.role, s.stack ?? (s.kind === "project" ? autoTools(s.bullets, s.role) : [])]));
  const headings = Object.fromEntries(clean.sections.map((s) => [s.role, headingOf(s.bullets, s.role)]).filter(([, h]) => h));
  const skillWarnings = unbackedSkills(clean.skills, composition, bank, base.jd);
  // The draft's ATS score against the same posting (saved in the draft folder, so Save carries it with the PDF), and the
  // saved resume's for "before → after". About 0.1-0.2 s on top of a compile of a few seconds; reused for a repeat render.
  const started = Date.now();
  const after = atsOf(dir, base.posting, { fit: base.fit, overwrite: true });
  const ats = { before: base.ats, after, ms: Date.now() - started };
  return { ok: true, draftId, pdfPath, pages, room: pages ? pageRoom(pdfPath) : null, problems, jdMatch, stacks, headings, skillWarnings, ats };
}

const nextEditDir = (runDir) => {
  const base = path.join(runDir, "edits");
  fs.mkdirSync(base, { recursive: true });
  const n = fs.readdirSync(base).map(Number).filter(Number.isInteger).reduce((m, x) => Math.max(m, x), 0) + 1;
  return path.join(base, String(n));
};

/** The job's resume (every job doc of the posting) and its applications' resume point at pdfPath. */
async function pointJobAt(db, jobUrl, pdfPath, generated) {
  const now = new Date().toISOString();
  const set = { "resume.pdf_path": pdfPath, "resume.edited_at": generated ? now : null, "resume.generated_pdf_path": generated };
  await db.collection("jobs").updateMany({ job_url: jobUrl, "resume.status": "success" }, { $set: set });
  // Applications re-verify the file before they attach it (sha256 cleared); the file name stays the same.
  await db.collection("applications").updateMany({ jobUrls: jobUrl, status: { $nin: ["APPLIED", "SUBMITTING"] } },
    { $set: { "resume.path": pdfPath, "resume.sha256": null, "resume.fileName": PDF }, $unset: { "extension.resumeChoice": "" } });
}

/** What a resume's ATS score is read from, beside its PDF (atsOf writes them; a job's edit gets them with the folder). */
const SCORE_FILES = ["ats-score.json", "page-fill.json", "jd.txt", "meta.json"];

/** Keep a draft. Returns { pdfPath }. */
export async function saveDraft(db, { source, draftId }) {
  const draft = path.join(OUT_ROOT, ".builder-drafts", String(draftId || "").replace(/[^a-f0-9]/g, ""));
  const saved = readJson(path.join(draft, EDIT_FILE));
  if (!saved || !fs.existsSync(path.join(draft, PDF))) throw new BuilderError("That draft is gone; render it again.");
  if (JSON.stringify(saved.source) !== JSON.stringify(source)) throw new BuilderError("That draft belongs to another resume.");
  const problems = validate(saved, loadBank(), saved.track ?? classifyTrack(saved.headerTitle));
  if (problems.length || pageCount(path.join(draft, PDF)) !== 1) throw new BuilderError(`Not saved: ${problems[0] ?? "it isn't one page"}`);
  if (source.kind === "job") {
    const { doc } = await jobDoc(db, source.jobUrl);
    const current = doc.resume.pdf_path;
    const generated = doc.resume.generated_pdf_path ?? current;
    // Edits sit under the generated run's folder, never under another edit.
    const runDir = path.dirname(generated);
    const dest = nextEditDir(runDir);
    fs.cpSync(draft, dest, { recursive: true });
    const pdfPath = path.join(dest, PDF);
    if (!inOutRoot(pdfPath)) throw new BuilderError("Bad resume folder");
    await pointJobAt(db, source.jobUrl, pdfPath, generated);
    return { ok: true, pdfPath };
  }
  const dir = folderOf(source);
  if (!dir) throw new BuilderError("Unknown resume");
  // The first edit keeps the generated resume in generated/ (Revert puts it back).
  if (!fs.existsSync(path.join(dir, "generated", PDF))) {
    fs.mkdirSync(path.join(dir, "generated"), { recursive: true });
    for (const f of [PDF, "composition.json", "resume.tex", ...SCORE_FILES]) if (fs.existsSync(path.join(dir, f))) fs.copyFileSync(path.join(dir, f), path.join(dir, "generated", f));
  }
  for (const f of [PDF, EDIT_FILE, "resume.tex"]) fs.copyFileSync(path.join(draft, f), path.join(dir, f));
  // The draft's ATS score goes with its PDF (scored against this folder's posting, so it stays current here).
  for (const f of SCORE_FILES) if (fs.existsSync(path.join(draft, f))) fs.copyFileSync(path.join(draft, f), path.join(dir, f));
  if (source.kind === "pasted") await db.collection(PASTED_COLLECTION).updateOne({ _id: source.pasted }, { $set: { edited: true, updatedAt: new Date().toISOString() } });
  return { ok: true, pdfPath: path.join(dir, PDF) };
}

/**
 * Change the email printed on a job's resume: render the same content with the new address and keep that as the job's resume
 * (Revert still goes back to the generated one). Nothing else on the resume changes.
 */
export async function setResumeEmail(db, { jobUrl, email } = {}) {
  const clean = String(email ?? "").trim().slice(0, 80);
  if (!EMAIL.test(clean)) throw new BuilderError(`"${clean}" isn't an email address`);
  if (typeof jobUrl !== "string" || !/^https?:\/\//.test(jobUrl)) throw new BuilderError("Open a job first.");
  const base = await openResume(db, { jobUrl });
  if (base.source.kind !== "job") throw new BuilderError("Only a job's resume can be changed here.");
  if (base.email === clean) return { ok: true, unchanged: true, email: clean };
  const draft = await renderDraft(db, { source: base.source, headerTitle: base.headerTitle, email: clean, city: base.city, skills: base.skills, sections: base.sections });
  if (draft.problems.length) throw new BuilderError(`Email not changed: ${draft.problems[0]}`);
  await saveDraft(db, { source: base.source, draftId: draft.draftId });
  return { ok: true, email: clean };
}

// ── Swaps from Matching ("Better fit for this job"): one click makes them and keeps the result ────────────────────
// Only swaps Matching suggests for this job's resume as it is now (scripts/swap-store.mjs) are made, with the bank's
// own wording; the result is rendered and checked like a builder Save (one page, the bullet rules) and kept only if it
// passes. It is saved as an edit, so the resume it replaced stays on disk and Undo (undoJobSwaps) points back at it.
const SWAP_ID = /^[A-Za-z0-9._:-]{1,80}$/;

/** Make swaps on a job's resume. swaps: [{ role, drop, add, facet }]. Returns { applied, previous, pdfPath }. */
export async function applyJobSwaps(db, { jobUrl, swaps } = {}) {
  if (typeof jobUrl !== "string" || !/^https?:\/\//.test(jobUrl)) throw new BuilderError("Open a job first.");
  const refs = (Array.isArray(swaps) ? swaps : []).slice(0, 4)
    .map((r) => ({ role: String(r?.role ?? ""), drop: String(r?.drop ?? ""), add: String(r?.add ?? ""), facet: r?.facet == null || r.facet === "" ? null : String(r.facet) }))
    .filter((r) => SWAP_ID.test(r.role) && SWAP_ID.test(r.drop) && SWAP_ID.test(r.add) && (r.facet === null || SWAP_ID.test(r.facet)));
  if (!refs.length) throw new BuilderError("No swaps to make.");
  const { doc } = await jobDoc(db, jobUrl);
  const previous = doc.resume.pdf_path;
  const suggested = swapsFor(path.dirname(previous), { jd: (await jdOf(db, jobUrl)) ?? "", title: doc.title ?? "" }) ?? [];
  const wanted = refs.filter((r) => suggested.some((s) => s.role === r.role && s.drop.ac_id === r.drop && s.add.ac_id === r.add && (s.add.facet ?? null) === r.facet));
  const stale = "This resume changed since these swaps were suggested, so nothing was changed.";
  if (!wanted.length) throw new BuilderError(stale);
  const base = await openResume(db, { jobUrl });
  const sections = base.sections.map((s) => ({ ...s, bullets: s.bullets.map((b) => ({ ...b })) }));
  let applied = 0;
  for (const r of wanted) {
    const section = sections.find((s) => s.role === r.role);
    const at = section ? section.bullets.findIndex((b) => b.ac_id === r.drop) : -1;
    const wording = (base.options[r.role] ?? []).find((o) => o.ac_id === r.add && (o.facet ?? null) === r.facet);
    if (at < 0 || !wording || sections.some((s) => s.bullets.some((b) => b.ac_id === r.add))) continue;
    section.bullets[at] = { ac_id: wording.ac_id, facet: wording.facet, text: wording.text };
    applied++;
  }
  if (!applied) throw new BuilderError(stale);
  const draft = await renderDraft(db, { source: base.source, headerTitle: base.headerTitle, email: base.email, city: base.city, skills: base.skills, sections });
  if (draft.problems.length) throw new BuilderError(`Nothing was changed: ${draft.problems[0]}`);
  const { pdfPath } = await saveDraft(db, { source: base.source, draftId: draft.draftId });
  return { ok: true, applied, previous, pdfPath };
}

/** Undo swaps: the job's resume points back at `to`, the resume it had before (its generated one or an earlier edit). */
export async function undoJobSwaps(db, { jobUrl, to } = {}) {
  if (typeof jobUrl !== "string" || !/^https?:\/\//.test(jobUrl)) throw new BuilderError("Open a job first.");
  const { doc } = await jobDoc(db, jobUrl);
  const generated = doc.resume.generated_pdf_path ?? null;
  const target = path.resolve(String(to ?? ""));
  const editDir = path.dirname(target);
  const ok = generated && path.basename(target) === PDF && inOutRoot(target) && fs.existsSync(target)
    && (target === path.resolve(generated) || (path.dirname(editDir) === path.join(path.dirname(path.resolve(generated)), "edits") && /^\d+$/.test(path.basename(editDir))));
  if (!ok) throw new BuilderError("That resume can't be put back.");
  if (target === path.resolve(doc.resume.pdf_path)) return { ok: true, pdfPath: target };
  await pointJobAt(db, jobUrl, target, target === path.resolve(generated) ? null : generated);
  return { ok: true, pdfPath: target };
}

/** A job (or a track's general resume) back to the generated resume. */
export async function revertResume(db, source) {
  if (source.kind === "job") {
    const { doc } = await jobDoc(db, source.jobUrl);
    const generated = doc.resume.generated_pdf_path;
    if (!generated) return { ok: true, pdfPath: doc.resume.pdf_path };
    await pointJobAt(db, source.jobUrl, generated, null);
    return { ok: true, pdfPath: generated };
  }
  const dir = folderOf(source);
  if (!dir || !fs.existsSync(path.join(dir, "generated", PDF))) throw new BuilderError("No generated resume to go back to.");
  for (const f of [PDF, "composition.json", "resume.tex", ...SCORE_FILES]) if (fs.existsSync(path.join(dir, "generated", f))) fs.copyFileSync(path.join(dir, "generated", f), path.join(dir, f));
  fs.rmSync(path.join(dir, EDIT_FILE), { force: true });
  // A score the generated resume never had would belong to the edit: drop it (the builder scores the folder on open).
  for (const f of ["ats-score.json", "page-fill.json"]) if (!fs.existsSync(path.join(dir, "generated", f))) fs.rmSync(path.join(dir, f), { force: true });
  fs.rmSync(path.join(dir, "generated"), { recursive: true, force: true });
  if (source.kind === "pasted") await db.collection(PASTED_COLLECTION).updateOne({ _id: source.pasted }, { $set: { edited: false, updatedAt: new Date().toISOString() } });
  return { ok: true, pdfPath: path.join(dir, PDF) };
}
