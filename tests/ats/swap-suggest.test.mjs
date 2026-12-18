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

test("a required skill listed only under Skills gets a same-employer bullet that shows it", () => {
  const r = suggestSwaps(restJob, { config, bank });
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
  for (const s of suggestSwaps(job, { config, bank }).swaps) {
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
