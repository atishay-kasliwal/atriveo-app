// Dec 18, 2026: an entry-level AI Engineer posting about agents and business-process automation (Lenovo, Morrisville).
// It exposed a duplicated LLM requirement, unknown skills dropped without a trace, no vocabulary for agents/automation/RPA,
// Generative AI half-credited despite LLM bullets, and "0-2 years" read as "0+".
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "./helpers.mjs";
import { parseJobDescription } from "../../scripts/ats/jd-parse.mjs";
import { skillEvidence } from "../../scripts/ats/evidence.mjs";
import { scoreFit } from "../../scripts/ats/fit.mjs";
import { compactFit } from "../../scripts/fit-store.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const jd = fs.readFileSync(path.join(here, "fixtures/jd-entry-level-ai-automation.txt"), "utf8");
const fit = () => scoreFit(jd, { title: "AI Engineer", asOf: "2026-12-18" });
const labels = (r) => r.ledger.skills.map((s) => s.label);

test("a spelled-out skill with its abbreviation in brackets is one requirement", () => {
  const p = parseJobDescription("Requirements:\n- Familiarity with Generative AI, Large Language Models (LLMs), and AI applications.\n", config);
  const llm = p.required.filter((r) => r.alternatives.some((a) => /^llms?$/i.test(a)));
  assert.equal(llm.length, 1);
  assert.deepEqual(llm[0].alternatives, ["LLM"]);
  assert.ok(!labels(fit()).includes("LLMs"));
});

test("agents, workflow automation, RPA and data pipelines are scored, not skipped", () => {
  const r = fit();
  for (const skill of ["AI Agents", "Workflow Automation", "RPA", "Data Pipelines"]) assert.ok(labels(r).includes(skill), skill);
  const by = Object.fromEntries(r.ledger.skills.map((s) => [s.label, s.status]));
  assert.equal(by["AI Agents"], "matched");
  assert.equal(by["Data Pipelines"], "matched");
  assert.equal(by.RPA, "missing", "no RPA tool in the bank: a real gap stays visible");
  const concepts = r.categories.find((c) => c.key === "experience_alignment").items.map((i) => i.label);
  assert.ok(concepts.includes("Process automation") && concepts.includes("System integration"));
});

test("an LLM bullet proves Generative AI in full, but a posting saying LLM never asks for Generative AI", () => {
  assert.equal(skillEvidence(["Generative AI"], { experience: [{ company: "X", bullets: ["Built an LLM agent serving 200 users."] }], projects: [], skills: { items: [] } }, config).kind, "equivalent");
  const p = parseJobDescription("Requirements:\n- Experience with LLM applications in Python.\n", config);
  assert.ok(!p.required.some((r) => r.alternatives.includes("Generative AI")));
});

test("listed items the dictionary does not know are reported as not scored, generic tails are not", () => {
  const p = parseJobDescription("Requirements:\n- Basic understanding of APIs, widget orchestration, and software development principles.\n- Familiarity with TensorFlow, PyTorch, or similar frameworks.\n", config);
  assert.deepEqual(p.unscored, ["widget orchestration"]);
  assert.deepEqual(fit().ledger.unscored, ["AI applications"]);
});

test("0-2 years keeps its top; over the band is a heads-up that never changes Fit", () => {
  const r = fit();
  const p = parseJobDescription(jd, config);
  assert.equal(p.years.minimum, 0);
  assert.equal(p.years.maximum, 2);
  assert.ok(p.entry_level);
  assert.equal(r.heads_up.length, 1);
  assert.equal(r.heads_up[0].type, "over_band");
  assert.match(r.heads_up[0].reason, /^Over the band: the posting asks for 0–2 years, entry level; .* Fit is not lowered\.$/);
  assert.equal(r.categories.find((c) => c.key === "seniority").lost, 0);
  const stored = compactFit(r);
  assert.deepEqual(stored.heads_up.map((h) => h.type), ["over_band"]);
  assert.deepEqual(stored.ledger.unscored, ["AI applications"]);
});

test("a range you are inside, or past by no more than the slack, raises nothing", () => {
  const base = "AI Engineer\nRequirements:\n- Python and PyTorch.\n";
  assert.equal(scoreFit(`${base}- 3-6 years of experience.\n`, { title: "AI Engineer", asOf: "2026-12-18" }).heads_up.length, 0);
  assert.equal(scoreFit(`${base}- 3-4 years of experience.\n`, { title: "AI Engineer", asOf: "2026-12-18" }).heads_up.length, 0);
  assert.equal(scoreFit(`${base}- 5+ years of experience.\n`, { title: "AI Engineer", asOf: "2026-12-18" }).heads_up.length, 0);
});
