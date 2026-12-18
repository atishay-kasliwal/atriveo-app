#!/usr/bin/env node
// Read-only report of swap suggestions over tailored runs. Writes the report file only; never touches a resume.
//   node scripts/ats/swap-report.mjs <runs.jsonl | run-dir ...> [--out report.json] [--limit N]
// A .jsonl line is { dir, title, jd, experience, projects, skills } (the composition's content); a run dir holds
// composition.json, meta.json and jd.txt as the resume worker writes them.
import fs from "node:fs";
import path from "node:path";
import { suggestSwaps } from "./swap-suggest.mjs";
import { loadAtsConfig } from "./config.mjs";
import { loadBank } from "../ac-bank.mjs";
import { loadTracks } from "../ac-tracks.mjs";

const args = process.argv.slice(2);
const flag = (k, d = null) => { const i = args.indexOf(k); return i >= 0 ? args.splice(i, 2)[1] : d; };
const out = flag("--out", "swap-report.json");
const limit = Number(flag("--limit", Infinity));
const runs = args.flatMap((a) => a.endsWith(".jsonl")
  ? fs.readFileSync(a, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))
  : [(() => { const c = JSON.parse(fs.readFileSync(path.join(a, "composition.json"), "utf8")); const m = JSON.parse(fs.readFileSync(path.join(a, "meta.json"), "utf8"));
      return { dir: a, title: m.role, company: m.company, jd: fs.readFileSync(path.join(a, "jd.txt"), "utf8"), experience: c.composition?.experience ?? [], projects: c.composition?.projects ?? [], skills: c.skills ?? c.composition?.skills ?? [] }; })()]).slice(0, limit);

const config = loadAtsConfig(), bank = loadBank(), tracks = loadTracks();
const rows = [];
for (const run of runs) {
  try { rows.push({ dir: run.dir, company: run.company, ...suggestSwaps(run, { config, bank, options: { tracks } }) }); }
  catch (e) { rows.push({ dir: run.dir, company: run.company, title: run.title, error: String(e?.message || e) }); }
}
fs.writeFileSync(out, JSON.stringify({ generated_at: new Date().toISOString(), n: rows.length, rows }, null, 1));
const withSwaps = rows.filter((r) => r.swaps?.length);
console.log(`${rows.length} runs, ${withSwaps.length} with a suggestion, ${rows.filter((r) => r.error).length} errors -> ${out}`);
