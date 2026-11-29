import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "loops-"));
const stub = (name, body) => { const f = path.join(dir, name); fs.writeFileSync(f, `#!/bin/sh\n${body}\n`); fs.chmodSync(f, 0o755); return f; };
const run = (script, env) => spawnSync("sh", [script], { env: { ...process.env, LOOP_ONCE: "1", ...env }, encoding: "utf8", timeout: 20_000 });

test("scrape loop: the scrape with the configured arguments (no prune: after-scrape does that); exit code is the scrape's", () => {
  const log = path.join(dir, "py.log");
  const py = stub("py-ok", `echo "$@" >> ${log}; exit 0`);
  const r = run("deploy/scraper/loop.sh", { PY: py, SCRAPE_ARGS: "--pipeline important" });
  assert.equal(r.status, 0);
  assert.deepEqual(fs.readFileSync(log, "utf8").trim().split("\n"), ["-m job_pipeline.main --pipeline important"]);
  assert.match(r.stdout, /scrape cycle ok/);
});

test("scrape loop: a failed scrape reports the failure and waits the retry time", () => {
  const py = stub("py-fail", `case "$*" in *prune*) exit 0;; *) exit 3;; esac`);
  const r = run("deploy/scraper/loop.sh", { PY: py, RETRY_MIN: "7" });
  assert.equal(r.status, 3);
  assert.match(r.stdout, /FAILED \(exit 3\); retry in 420s/);
});


test("after-scrape loop: runs the steps in order, pruning last, and one failing step does not stop the rest", () => {
  const log = path.join(dir, "node.log");
  const node = stub("node-stub", `echo "$(basename $1)" >> ${log}; case "$1" in *board-match*) exit 5;; *) exit 0;; esac`);
  const r = run("deploy/scraper/after-scrape.sh", { NODE: node });
  assert.equal(r.status, 0);
  assert.deepEqual(fs.readFileSync(log, "utf8").trim().split("\n"), ["linkedin-apply-type.mjs", "linkedin-board-match.mjs", "fill-descriptions.mjs", "swelist-feed.mjs", "open-source-sync.mjs", "resume-enqueue.mjs", "repair-resume-paths.mjs", "resume-retention.mjs"]);
  assert.match(r.stdout, /linkedin-board-match failed \(exit 5\)/);
});
