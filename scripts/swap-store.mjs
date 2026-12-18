// Swap suggestions kept beside a tailored resume (swaps.json), so the Matching card reads them without recomputing.
// The page is read as the builder shows it: your saved edit (builder.json) when there is one, else the generated
// composition.json. A saved file is reused only while that page, the posting, the bank, the scoring config and the
// swap rules are unchanged; otherwise it is computed again. Read-only for the resume itself: nothing here edits it.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { suggestSwaps, SWAP_DEFAULTS } from "./ats/swap-suggest.mjs";
import { loadAtsConfig } from "./ats/config.mjs";
import { fitIdentity } from "./ats/fit.mjs";
import { loadBank } from "./ac-bank.mjs";
import { loadTracks } from "./ac-tracks.mjs";
import { PROJECT_SLUG_TO_NAME, ROLE_SLUG_TO_NAME } from "./ac-role-meta.mjs";

export const SWAPS_FILE = "swaps.json";
const SHAPE = 1;
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex").slice(0, 24);
const labelOf = (role) => ROLE_SLUG_TO_NAME[role] || PROJECT_SLUG_TO_NAME[role] || role;

let ctx;
const context = () => (ctx ??= { config: loadAtsConfig(), bank: loadBank(), tracks: loadTracks() });
export const resetSwapContext = () => { ctx = undefined; };

/** The page in a resume folder as the builder shows it, in the shape suggestSwaps reads; null when there is none. */
export function pageAt(dir) {
  const edit = readJson(path.join(dir, "builder.json"));
  const bullets = (b) => (b.bullets || []).map((x) => ({ ac_id: x.ac_id ?? null, facet: x.facet ?? null, text: x.text }));
  if (edit?.sections) return {
    source: "builder.json", skills: edit.skills ?? [],
    experience: edit.sections.filter((s) => s.kind === "experience").map((s) => ({ role: s.role, bullets: bullets(s) })),
    projects: edit.sections.filter((s) => s.kind === "project").map((s) => ({ role: s.role, bullets: bullets(s) })),
  };
  const run = readJson(path.join(dir, "composition.json"));
  if (!run?.composition) return null;
  return {
    source: "composition.json", skills: run.skills ?? run.composition.skills ?? [],
    experience: (run.composition.experience || []).map((s) => ({ role: s.role, bullets: bullets(s) })),
    projects: (run.composition.projects || []).map((s) => ({ role: s.role, bullets: bullets(s) })),
  };
}

/** What the Matching card needs: each swap with its employer or project name and what it shows. */
export const compactSwaps = (result) => (result?.swaps || []).map((s) => ({
  role: s.role, label: labelOf(s.role),
  drop: { ac_id: s.drop.ac_id, facet: s.drop.facet ?? null, text: s.drop.text },
  add: { ac_id: s.add.ac_id, facet: s.add.facet ?? null, text: s.add.text },
  closes: s.closes.map((c) => c.label),
}));

/**
 * Swap suggestions for the resume in `dir` against this posting, from swaps.json when it is current, else computed and
 * saved there. Returns [] when there is nothing to suggest and null when the folder has no page to read.
 */
export function swapsFor(dir, { jd, title }) {
  const page = pageAt(dir);
  if (!page || !jd) return null;
  const c = context();
  const pageBytes = fs.readFileSync(path.join(dir, page.source));
  const key = sha(JSON.stringify([SHAPE, sha(pageBytes), sha(String(jd)), title, fitIdentity(), c.bank.bank_version, SWAP_DEFAULTS]));
  const file = path.join(dir, SWAPS_FILE);
  const saved = readJson(file);
  if (saved?.key === key) return saved.swaps;
  const swaps = compactSwaps(suggestSwaps({ title, jd, ...page }, { config: c.config, bank: c.bank, options: { tracks: c.tracks } }));
  try { fs.writeFileSync(file, JSON.stringify({ key, computed_at: new Date().toISOString(), swaps })); } catch { /* read-only folder: still returned */ }
  return swaps;
}

/** Only a saved, current answer (no computing): for pages that must stay fast. undefined when not saved yet. */
export function savedSwaps(dir, { jd, title }) {
  const page = pageAt(dir);
  if (!page || !jd) return null;
  const saved = readJson(path.join(dir, SWAPS_FILE));
  if (!saved) return undefined;
  const c = context();
  const key = sha(JSON.stringify([SHAPE, sha(fs.readFileSync(path.join(dir, page.source))), sha(String(jd)), title, fitIdentity(), c.bank.bank_version, SWAP_DEFAULTS]));
  return saved.key === key ? saved.swaps : undefined;
}
