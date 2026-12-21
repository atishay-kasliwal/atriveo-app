// Outside your roles (Dec 21, 2026): a posting whose title is not a role your bank supports had a Fit in the 80s
// (nursing residencies at 86, a BIM modeler at 80), because a posting with no skill requirements is scored on soft
// categories only. Its Fit is now held at scoring.fit.outside_roles.cap, with a heads-up; the job is never hidden.
import test from "node:test";
import assert from "node:assert/strict";
import { scoreFit, outsideRoles, fitIdentity } from "../../scripts/ats/fit.mjs";
import { familyFor } from "../../scripts/ats/match.mjs";
import { loadAtsConfig } from "../../scripts/ats/config.mjs";
import { buildMaster } from "../../scripts/ats/master.mjs";
import { compactFit } from "../../scripts/fit-store.mjs";

const cfg = loadAtsConfig().scoring;
const master = buildMaster();
const outside = (t) => outsideRoles(t, familyFor(t, cfg.job_match.role), master, cfg.fit.outside_roles);

test("titles from Matching in December: the non-tech ones are outside, every tech one stays", () => {
  for (const t of ["New Grad RN Residency Freestanding ER Centre Point", "DECEMBER 2026 RN NEW GRAD ONLY (LGH B21 Orthopedics, FT, 7p-7a)",
    "New Grad Field Engineer I (Heavy Civil Construction)", "New Grad- BIM Modeler", "Design Engineer I - Traffic Control/Permitting (New Grads Welcome!)",
    "New Grad Summer 2027 - Financial Service Professional (Tempe)", "Data Annotation Analyst", "Mechanical Research Engineer",
    "FRISCO - Land/Site Development, New Grad", "Revenue Analyst"]) assert.equal(outside(t), true, t);
  for (const t of ["Software Engineer", "Data Analyst", "AI Engineer", "Forward Deployed Engineer", "Research Engineer", "Python Engineer - Remote",
    "Software Engr II", "Member of Technical Staff - Post-Training Infrastructure", "Full-Stack Engineer", "Machine Learning Operations-Engineer II",
    "Systems Engineer II (C++/Python) - WFH", "Summer 2027 Electrical/Software Engineering Co-op", "MCU Software Security Summer Intern",
    "AI Researcher - New Grad (BS/MS)", "Inference Engineer | GPU | LLM Inference", "Solutions Engineer", "Customer Success Engineer",
    "Software Engineer, Salesforce"]) assert.equal(outside(t), false, t);
});

test("no title: not judged", () => {
  assert.equal(outside(""), false);
  assert.equal(outside(null), false);
});

const civil = "Field Engineer\nResponsibilities:\n- Prepare documentation and testing reports for construction work.\n- Review drawings and specifications with the project team.\nRequirements:\n- Bachelor's degree in Civil Engineering.\n- 0-2 years of experience.\n";

test("a construction posting is held at the cap and says why; the same posting under a tech title is not", () => {
  const f = scoreFit(civil, { title: "New Grad Field Engineer I (Heavy Civil Construction)" });
  assert.equal(f.outside_roles, true);
  assert.ok(f.uncapped_score > cfg.fit.outside_roles.cap, `uncapped ${f.uncapped_score}: the soft categories alone score it high`);
  assert.equal(f.score, cfg.fit.outside_roles.cap);
  assert.equal(f.heads_up[0].type, "outside_roles");
  assert.match(f.heads_up[0].reason, /^Outside your roles: "New Grad Field Engineer I \(Heavy Civil Construction\)" .* held at 45 \(it would be \d+\)\.$/);
  const tech = scoreFit(civil, { title: "Software Engineer" });
  assert.equal(tech.outside_roles, false);
  assert.equal(tech.uncapped_score, undefined);
  assert.ok(!tech.heads_up.some((h) => h.type === "outside_roles"));
});

test("the cap only lowers: Fit is the smaller of the cap and the uncapped score", () => {
  for (const jd of [civil, "Nurse\nRequirements:\n- Haskell, Erlang, COBOL, Fortran, Scala and Elixir.\n- 10+ years of experience.\n"]) {
    const f = scoreFit(jd, { title: "New Grad RN" });
    assert.equal(f.outside_roles, true);
    assert.equal(f.score, Math.min(f.uncapped_score, cfg.fit.outside_roles.cap));
  }
});

test("the saved Fit keeps the flag and the heads-up Matching shows", () => {
  const saved = compactFit(scoreFit(civil, { title: "New Grad BIM Modeler" }));
  assert.equal(saved.outside_roles, true);
  assert.equal(saved.score, 45);
  assert.ok(saved.heads_up.some((h) => h.type === "outside_roles" && /BIM Modeler/.test(h.reason)));
});

test("saved Fits recompute: the stored shape moved to 7", () => {
  assert.equal(fitIdentity().shape, 7);
});
