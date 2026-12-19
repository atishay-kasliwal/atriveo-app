// Swap suggestions (Dec 18, 2026): true bank bullets that show what a posting asks for and the page leaves out,
// swapped 1-for-1 within the same employer or project. Read-only; nothing here writes a resume.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "./helpers.mjs";
import { suggestSwaps, figures } from "../../scripts/ats/swap-suggest.mjs";
import { loadBank } from "../../scripts/ac-bank.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const bank = loadBank();
const variant = (id, facet = "default") => {
  const ac = bank.acs.find((a) => a.id === id);
  const v = ac.variants.find((x) => (x.facet ?? "default") === facet) ?? ac.variants[0];
  return { ac_id: id, facet: v.facet ?? null, text: String(v.text).replace(/\s+/g, " ").trim() };
};
const accolite = [variant("AC-189"), variant("AC-190"), variant("AC-191")];
const restJob = { title: "Software Engineer", jd: "Software Engineer\nRequirements:\n- Building REST APIs in Python.\n- 2+ years of experience.\n", experience: [{ role: "accolite", bullets: accolite }], projects: [], skills: ["Languages: Python", "Additional Skills: REST"] };

test("a required skill listed only under Skills: left alone by default, a same-employer bullet when asked for", () => {
  assert.deepEqual(suggestSwaps(restJob, { config, bank }).swaps, [], "default: only what is missing from the page");
  const r = suggestSwaps(restJob, { config, bank, options: { skills_only: true } });
  assert.equal(r.swaps.length, 1);
  const [s] = r.swaps;
  assert.equal(s.role, "accolite");
  assert.equal(s.add.ac_id, "AC-192");
  assert.deepEqual(s.closes.map((c) => [c.label, c.was]), [["REST", "skills_only"]]);
  assert.ok(accolite.some((b) => b.text === s.drop.text), "drops a bullet that was on the page");
  assert.ok(s.length_delta <= 20);
});

test("a swap never removes the only bullet showing something the posting asks for", () => {
  const job = { ...restJob, jd: `${restJob.jd}- Experience with Docker, Kubernetes and Redis.\n` };
  for (const s of suggestSwaps(job, { config, bank, options: { skills_only: true } }).swaps) {
    assert.ok(!/Docker|Kubernetes/.test(s.drop.text), "the CI/CD bullet is the only Docker/Kubernetes proof");
    assert.ok(!/Redis/.test(s.drop.text) || /Redis/.test(s.add.text));
  }
});

test("the Lenovo page already shows everything the bank proves for that posting: no suggestion", () => {
  const jd = fs.readFileSync(path.join(here, "fixtures/jd-entry-level-ai-automation.txt"), "utf8");
  const page = { title: "AI Engineer", jd, skills: [],
    experience: [{ role: "stony-brook", bullets: [variant("AC-227", "ai"), variant("AC-025", "ai-track"), variant("AC-199", "ai-track"), variant("AC-023", "ai-track")] },
      { role: "wake-forest", bullets: [variant("AC-219", "ds"), variant("AC-202", "fde"), variant("AC-046", "ai")] }, { role: "accolite", bullets: accolite }],
    projects: [] };
  const r = suggestSwaps(page, { config, bank });
  assert.deepEqual(r.swaps, []);
});

test("figures: what identifies an achievement, not version numbers or small counts", () => {
  assert.deepEqual([...figures("3,000 employees, 10K+ calls, 350ms to 80ms, 18%, 200+ users")], ["3000", "10k", "350ms", "80ms", "18%", "200"]);
  assert.deepEqual([...figures("Python 3.14, 2 bugs, 4 unit tests")], []);
});

test("a missing skill gets a swap; the open-source bullets a track pins and a project's first bullet stay", () => {
  const job = { title: "Software Engineer", jd: "Software Engineer\nRequirements:\n- Building REST APIs in Python.\n", skills: [],
    experience: [{ role: "accolite", bullets: accolite }],
    projects: [{ role: "atriveo", bullets: [variant("AC-214", "swe"), variant("AC-057", "swe-security")] }, { role: "open-source", bullets: [variant("AC-324", "oss-airflow-cli"), variant("AC-258", "go-cli")] }] };
  const r = suggestSwaps(job, { config, bank });
  assert.ok(r.swaps.length >= 1);
  assert.equal(r.swaps[0].add.ac_id, "AC-192");
  assert.deepEqual(r.swaps[0].closes.map((c) => c.was), ["absent"]);
  for (const s of r.swaps) {
    assert.ok(!["AC-324", "AC-258"].includes(s.drop.ac_id), "SWE pins AC-324 and AC-258 for open source");
    assert.notEqual(s.drop.ac_id, "AC-214", "a project's first bullet introduces it");
  }
});

test("a theme needs real proof: a '3-point scale' is not distributed systems", () => {
  const job = { title: "Software Engineer", jd: "Software Engineer\nResponsibilities:\n- Build distributed systems at scale.\nRequirements:\n- Python.\n", skills: [], experience: [],
    projects: [{ role: "atriveo", bullets: [variant("AC-214", "swe"), variant("AC-057", "swe-security")] }] };
  assert.ok(!suggestSwaps(job, { config, bank }).swaps.some((s) => s.add.ac_id === "AC-241"));
});

// Dec 18, 2026 (the user's rating of the 63 live swaps): a swap must be worth more to the posting than the bullet it
// replaces (fix 1), and headline bullets go only for a required skill (fix 2). OLD = the rules before both fixes.
const OLD = { flagships: {}, min_value_gain: -99 };

// The Data Analyst page Strive Health and Careerstrengo got on Dec 18 (bullet ids), with a posting written for the test.
const daPage = {
  experience: [
    { role: "stony-brook", bullets: [variant("AC-215", "ds"), variant("AC-226", "ds"), variant("AC-216", "ds"), variant("AC-217", "ds")] },
    { role: "wake-forest", bullets: [variant("AC-220", "ds"), variant("AC-218", "ds"), variant("AC-221", "ds"), variant("AC-219", "ds")] },
    { role: "accolite", bullets: [variant("AC-223", "ds"), variant("AC-224", "ds"), variant("AC-222", "ds")] },
  ],
  projects: [{ role: "atriveo", bullets: [variant("AC-225", "ds"), variant("AC-052", "frontend")] }, { role: "bayesian-mmm", bullets: [variant("AC-097", "validation"), variant("AC-100", "optimization")] }],
  skills: ["Languages: Python, SQL, Java, Go, TypeScript, R, JavaScript, CSS, Shell Scripting",
    "Cloud & DevOps: GCP, Git, AWS, Observability, BigQuery, Docker, CI/CD, Azure, Kubernetes, EC2",
    "Data Science & Statistics: Statistical Analysis, A/B Testing, Hypothesis Testing",
    "Data Engineering: ETL Pipelines, dbt, Apache Kafka, Data Ingestion, Stream Processing"],
};

test("fix 1: a Data Analyst page keeps its SQL / KPI / Power BI bullet rather than trade it for cloud", () => {
  const job = { title: "Data Analyst", ...daPage,
    // What Careerstrengo's posting asked for: SQL, Python and GCP required; data pipelines and cloud deployment.
    jd: "Junior Data Analyst\nResponsibilities:\n- Build and maintain data pipelines for reporting.\n- Deploy analytics workloads to the cloud.\nRequirements:\n- SQL, Python and GCP.\n" };
  const old = suggestSwaps(job, { config, bank, options: OLD }).swaps;
  assert.ok(old.some((s) => s.drop.ac_id === "AC-223"), "the old rules made that trade");
  const now = suggestSwaps(job, { config, bank, options: { flagships: {} } }).swaps;
  assert.ok(!now.some((s) => s.drop.ac_id === "AC-223"), "without the flagship list too: the bullet is worth more to this posting");
  for (const s of now) assert.ok(s.value.after >= s.value.before + 1, "every swap left is worth more than what it replaces");
});

test("fix 1: a preferred skill alone never moves a bullet", () => {
  const job = { title: "Software Engineer", skills: [],
    jd: "Software Engineer\nRequirements:\n- Python.\nNice to have:\n- Azure.\n",
    experience: [{ role: "accolite", bullets: [variant("AC-189"), variant("AC-191"), variant("AC-190")] }], projects: [] };
  assert.ok(!suggestSwaps(job, { config, bank, options: OLD }).swaps.some((s) => s.closes.every((c) => c.class === "preferred")));
});

test("fix 2: a flagship bullet goes only for a required skill, not for a theme", () => {
  // Python and LLMs are on the page (Skills), so only the frontend theme is left out.
  const job = { title: "AI Engineer", skills: ["Languages: Python", "AI: LLMs"],
    jd: "AI Engineer\nResponsibilities:\n- Build frontend applications for internal teams.\nRequirements:\n- Python and LLMs.\n",
    experience: [{ role: "accolite", bullets: [variant("AC-190"), variant("AC-189")] }], projects: [] };
  assert.ok(suggestSwaps(job, { config, bank, options: OLD }).swaps.some((s) => s.drop.ac_id === "AC-190"), "the old rules dropped it for the theme");
  const now = suggestSwaps(job, { config, bank }).swaps;
  for (const s of now) assert.notEqual(s.drop.ac_id, "AC-190", "the British Telecom P99 bullet is a flagship");
  // With both Accolite bullets flagships (AC-190, AC-191: CI/CD 6 hours to 90 seconds), a theme moves nothing.
  const both = { ...job, experience: [{ role: "accolite", bullets: [variant("AC-190"), variant("AC-191")] }] };
  assert.deepEqual(suggestSwaps(both, { config, bank }).swaps, []);
  // The same flagship may go when what comes in is a required skill (REST below), if it is worth more.
  const rest = { ...restJob, experience: [{ role: "accolite", bullets: [variant("AC-190"), variant("AC-189"), variant("AC-191")] }], skills: [] };
  const r = suggestSwaps(rest, { config, bank });
  assert.ok(r.swaps.every((s) => s.closes.some((c) => c.class === "required") || s.drop.ac_id !== "AC-190"));
});
