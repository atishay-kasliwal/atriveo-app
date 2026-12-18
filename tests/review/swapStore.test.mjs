// Swap suggestions saved beside a resume (scripts/swap-store.mjs) and carried to the builder (src/apply/resumeSwaps.ts).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { swapsFor, savedSwaps, pageAt, SWAPS_FILE } from "../../scripts/swap-store.mjs";
import { loadBank } from "../../scripts/ac-bank.mjs";
const { encodeSwaps, decodeSwaps, applySwaps } = await import("../../src/apply/resumeSwaps.ts");

const bank = loadBank();
const variant = (id) => { const ac = bank.acs.find((a) => a.id === id); const v = ac.variants[0]; return { ac_id: id, facet: v.facet ?? null, text: String(v.text).replace(/\s+/g, " ").trim() }; };
const jd = "Software Engineer\nRequirements:\n- Building REST APIs in Python.\n";
const composition = { skills: [], composition: { experience: [{ role: "accolite", bullets: [variant("AC-189"), variant("AC-190"), variant("AC-191")] }], projects: [] } };
const folder = () => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), "swaps-")); fs.writeFileSync(path.join(dir, "composition.json"), JSON.stringify(composition)); return dir; };

test("computed once, saved beside the resume, reused while nothing changed", () => {
  const dir = folder();
  assert.equal(savedSwaps(dir, { jd, title: "Software Engineer" }), undefined);
  const swaps = swapsFor(dir, { jd, title: "Software Engineer" });
  assert.equal(swaps.length, 1);
  assert.equal(swaps[0].label.length > 0, true);
  assert.deepEqual(swaps[0].closes, ["REST"]);
  assert.ok(fs.existsSync(path.join(dir, SWAPS_FILE)));
  assert.deepEqual(savedSwaps(dir, { jd, title: "Software Engineer" }), swaps);
  assert.equal(savedSwaps(dir, { jd: `${jd}- Go.\n`, title: "Software Engineer" }), undefined, "another posting is not this answer");
});

test("your saved edit (builder.json) is the page; changing it makes the saved answer stale", () => {
  const dir = folder();
  swapsFor(dir, { jd, title: "Software Engineer" });
  const sections = [{ role: "accolite", kind: "experience", bullets: [variant("AC-189"), variant("AC-192"), variant("AC-191")] }];
  fs.writeFileSync(path.join(dir, "builder.json"), JSON.stringify({ sections, skills: [] }));
  assert.equal(pageAt(dir).source, "builder.json");
  assert.equal(savedSwaps(dir, { jd, title: "Software Engineer" }), undefined);
  assert.deepEqual(swapsFor(dir, { jd, title: "Software Engineer" }), [], "REST is on the page now");
});

test("the builder link names bank bullets only; the wording comes from the bank options", () => {
  const dir = folder();
  const swaps = swapsFor(dir, { jd, title: "Software Engineer" });
  const refs = decodeSwaps(encodeSwaps(swaps));
  assert.deepEqual(refs.map((r) => [r.role, r.drop, r.add]), [["accolite", swaps[0].drop.ac_id, "AC-192"]]);
  const sections = [{ role: "accolite", bullets: composition.composition.experience[0].bullets }];
  const options = { accolite: bank.acs.filter((a) => a.role === "accolite").flatMap((a) => a.variants.filter((v) => v.text).map((v) => ({ ac_id: a.id, facet: v.facet ?? null, text: String(v.text).replace(/\s+/g, " ").trim() }))) };
  const r = applySwaps(sections, options, refs);
  assert.equal(r.applied, 1);
  assert.equal(r.sections[0].bullets.find((b) => b.ac_id === "AC-192").text, swaps[0].add.text);
  assert.equal(sections[0].bullets.some((b) => b.ac_id === "AC-192"), false, "the original sections are untouched");
  assert.equal(applySwaps(r.sections, options, refs).skipped, 1, "already applied: skipped, not doubled");
  assert.deepEqual(decodeSwaps("accolite~AC-190~<script>~x"), []);
  assert.deepEqual(decodeSwaps("accolite~AC-190~AC-192~has space"), []);
});
