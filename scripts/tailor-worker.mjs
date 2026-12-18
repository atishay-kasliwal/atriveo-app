#!/usr/bin/env node
/**
 * Persistent compile worker — drains Mongo queue without browser tab.
 * Supports cross-machine fleets: stable WORKER_ID, lease renewal, heartbeats.
 *
 * Usage:
 *   npm run tailor:worker              # loop forever
 *   npm run tailor:worker -- --once      # process one job and exit
 *   npm run tailor:worker -- --enqueue   # enqueue top jobs then drain once
 *
 * Env:
 *   WORKER_ID          — override stable id (default: ~/.atriveo/worker-id)
 *   WORKER_REQUIRE_DRIVE=0 — claim jobs even without the output root present (not recommended)
 *   TAILOR_OUT_ROOT    — PDF output root (must match across machines sharing storage)
 *   ARTIFACTS_ROOT     — manifest cache root
 */

import dotenv from "dotenv";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { closeMongo, withMongo } from "./mongo-client.mjs";
import { syncDefaultEmail } from "./resume-emails.mjs";
import { computeFit } from "./fit-store.mjs";
import { swapsFor } from "./swap-store.mjs";
import {
  claimNextJob,
  ensureResumeIndex,
  enqueueFreshSessionJobs,
  fetchDescription,
  renewJobLease,
  updateResumeState,
} from "./resume-queue.mjs";
import { resolveResumeSessionDir } from "./resume-path.mjs";
import { tailorOneAc } from "./tailor-ac.mjs";
import { syncOverlay } from "./ac-bank-overlay.mjs";
import { getArtifactsRoot, readManifest } from "./ac-artifact-store.mjs";
import { getWorkerId } from "./worker-id.mjs";
import { draftCoverLetter } from "./resume-cover.mjs";
import {
  ensureWorkerIndex,
  heartbeatWorker,
  markWorkerOffline,
  setWorkerBusy,
  setWorkerIdle,
} from "./worker-registry.mjs";

dotenv.config();

const OUT_ROOT = process.env.TAILOR_OUT_ROOT?.trim() || path.join(os.homedir(), "Documents", "tailored-resumes");
const POLL_MS = Number(process.env.WORKER_POLL_MS || 30_000);
// A lane: only jobs at or above this priority (e.g. 1001, the extension's Tailor), so they never wait behind bulk work.
const MIN_PRIORITY = process.env.RESUME_MIN_PRIORITY ? Number(process.env.RESUME_MIN_PRIORITY) : null;
const LEASE_SEC = Number(process.env.WORKER_LEASE_SEC || 900);
const HEARTBEAT_MS = Number(process.env.WORKER_HEARTBEAT_MS || 30_000);
const LEASE_RENEW_MS = Number(process.env.WORKER_LEASE_RENEW_MS || Math.min(120_000, (LEASE_SEC * 1000) / 4));
const PLANNER = process.env.TAILOR_PLANNER?.trim() || "v2";
const WORKER_ID = getWorkerId();
const REQUIRE_DRIVE = process.env.WORKER_REQUIRE_DRIVE !== "0";

const ONCE = process.argv.includes("--once");
const ENQUEUE = process.argv.includes("--enqueue");

function log(kind, msg) {
  const ts = new Date().toISOString().slice(0, 19);
  console.log(`[${ts}] [${kind}] ${msg}`);
}

function driveMounted() {
  try {
    return fs.existsSync(path.dirname(OUT_ROOT));
  } catch {
    return false;
  }
}

function workerProfile(status = "idle", currentJobUrl = null) {
  return {
    hostname: os.hostname(),
    planner: PLANNER,
    out_root: OUT_ROOT,
    artifacts_root: getArtifactsRoot(),
    drive_mounted: driveMounted(),
    status,
    current_job_url: currentJobUrl,
  };
}

function nextSeq(dateDir) {
  if (!fs.existsSync(dateDir)) return 1;
  // Structure: dateDir/company-slug/HH-MM_NN_role — count all run dirs across companies
  let total = 0;
  for (const entry of fs.readdirSync(dateDir)) {
    const coPath = path.join(dateDir, entry);
    try {
      if (fs.statSync(coPath).isDirectory()) total += fs.readdirSync(coPath).length;
    } catch { /* skip */ }
  }
  return total + 1;
}

async function processOneJob(db) {
  if (REQUIRE_DRIVE && !driveMounted()) {
    log("wait", `drive not mounted (${path.dirname(OUT_ROOT)}) — skipping claim`);
    return false;
  }

  const jobDoc = await claimNextJob(db, WORKER_ID, LEASE_SEC, { minPriority: MIN_PRIORITY });
  // Build with the email you chose for new resumes (this container's profile file is its own copy).
  if (jobDoc) await syncDefaultEmail(db).catch(() => {});
  if (!jobDoc?.job_url) return false;

  const jobUrl = jobDoc.job_url;
  const company = jobDoc.company || jobDoc.resume?.company || "unknown";
  const title = jobDoc.title || jobDoc.resume?.title || "role";
  log("claim", `${company} · ${title} · worker ${WORKER_ID} · ${jobUrl.slice(0, 60)}…`);

  await setWorkerBusy(db, WORKER_ID, jobUrl, workerProfile("busy", jobUrl));

  const jd = await fetchDescription(db, jobUrl);
  if (!jd || jd.length < 200) {
    await updateResumeState(db, jobUrl, {
      status: "failed",
      stage: "GATED",
      error: "JD not found or too short in Mongo descriptions",
      failure_reason: null,
      lease_until: null,
    });
    await setWorkerIdle(db, WORKER_ID, workerProfile());
    log("fail", `Missing JD for ${jobUrl}`);
    return true;
  }

  if (REQUIRE_DRIVE && !driveMounted()) {
    await updateResumeState(db, jobUrl, {
      status: "queued",
      lease_until: null,
      worker_id: null,
      error: "External drive not mounted",
    });
    await setWorkerIdle(db, WORKER_ID, workerProfile());
    throw new Error(`External drive not mounted: ${path.dirname(OUT_ROOT)}`);
  }

  const batchTime = jobDoc.batch_time || jobDoc.resume?.batch_time || null;
  const { dateDir, hour } = resolveResumeSessionDir(
    OUT_ROOT,
    batchTime,
    jobDoc.resume?.session_hour,
  );
  const storedSlot = Number(jobDoc.resume?.resume_slot);
  const seq = Number.isInteger(storedSlot) && storedSlot > 0
    ? storedSlot
    : nextSeq(dateDir);
  log("path", `${hour}h · slot ${seq} · ${dateDir}`);

  const ctx = {
    sendPhase: () => {},
    log: (kind, text) => log(kind, text),
  };

  let leaseTimer = null;
  try {
    await updateResumeState(db, jobUrl, { stage: "GATED" });

    leaseTimer = setInterval(() => {
      void renewJobLease(db, jobUrl, WORKER_ID, LEASE_SEC).then((ok) => {
        if (ok) log("lease", `renewed · ${company}`);
      }).catch(() => { /* mongo blip */ });
    }, LEASE_RENEW_MS);

    // Bullets you wrote or reworded in the resume builder (Mongo bank_overlay), so this resume can use them.
    await syncOverlay(db).catch((e) => log("warn", `bank overlay not refreshed: ${e.message || e}`));
    const result = await tailorOneAc(
      {
        company,
        title,
        job_url: jobUrl,
        jd,
        score_pct: jobDoc.score_pct ?? null,
        // Drives the resume header city — see ac-header-location.mjs.
        location: jobDoc.location ?? jobDoc.resume?.location ?? null,
        // A job flagged for a fresh build (e.g. after a template fix) skips the resume cache.
        force_recompile: jobDoc.force_recompile === true,
      },
      seq,
      dateDir,
      ctx,
      {
        planner: PLANNER,
        learn: process.env.TAILOR_LEARN === "1",
        forceRecompile: process.env.TAILOR_FORCE_RECOMPILE === "1",
      },
    );

    const success = result.status === "ok" && result.pdfPath;
    // On the Mac, send the new PDF to Oracle now (the resume sync, launchd com.atriveo.resume-sync) instead of
    // waiting up to 10 minutes: Apply with Atriveo attaches it from there. A sync already running is left alone.
    if (success && process.platform === "darwin") {
      spawn("launchctl", ["kickstart", `gui/${process.getuid?.() ?? ""}/com.atriveo.resume-sync`], { stdio: "ignore" }).on("error", () => {}).unref();
    }
    const fingerprint = result.fingerprint || null;
    const manifest = fingerprint ? readManifest(fingerprint) : null;
    // no-go and unsupported-jd are deterministic on JD content — retrying
    // them on the next hourly sweep will never succeed. Everything else
    // (tex-failed, ai-failed, transient errors) stays retry-eligible.
    const isPermanentFailure = result.status === "no-go" || result.status === "unsupported-jd";

    await updateResumeState(db, jobUrl, {
      status: success ? "success" : "failed",
      stage: success ? "SUCCESS" : (manifest?.stage || "PDF"),
      fingerprint,
      lease_until: null,
      worker_id: WORKER_ID,
      error: success ? null : (result.error || result.status),
      failure_reason: success ? null : (isPermanentFailure ? result.status : null),
      run_dir: result.dir || null,
      pdf_path: result.pdfPath || null,
      folder: result.folder || null,
      resume_slot: seq,
      session_hour: hour,
      batch_time: batchTime,
      cached: Boolean(result.cached),
      // "basic" when the posting failed the fit check and got the general resume.
      fallback: result.fallback || null,
    });

    // Fit (the master resume against this posting) is kept on the job so the Matching queue can sort by it. Best effort.
    if (success) { try { await db.collection("jobs").updateOne({ job_url: jobUrl }, { $set: { fit: computeFit(jd, title) } }); } catch { /* the queue computes it on demand */ } }
    // Swap suggestions for the Matching card, saved beside the resume (swaps.json). Best effort, like Fit.
    if (success && result.pdfPath) { try { swapsFor(path.dirname(result.pdfPath), { jd, title }); } catch { /* computed on demand */ } }
    if (success && result.pdfPath) await draftCoverLetter(db, { jobUrl, company, title, jd, dir: path.dirname(result.pdfPath) }, { log });

    log(
      success ? (result.cached ? "cache" : "done") : "fail",
      `${company} · ${result.cached ? "cache hit" : result.status}${result.fallback ? " · basic resume" : ""}${fingerprint ? ` · fp ${fingerprint.slice(0, 12)}…` : ""}`,
    );
  } finally {
    if (leaseTimer) clearInterval(leaseTimer);
    await setWorkerIdle(db, WORKER_ID, workerProfile());
  }

  return true;
}

async function main() {
  log("start", `worker ${WORKER_ID} · planner ${PLANNER} · out ${OUT_ROOT} · artifacts ${getArtifactsRoot()}`);

  let heartbeatTimer = null;

  await withMongo(async (db) => {
    await ensureResumeIndex(db);
    await ensureWorkerIndex(db);
    await heartbeatWorker(db, WORKER_ID, workerProfile());
    if (ENQUEUE) {
      const rawLimit = process.env.WORKER_ENQUEUE_LIMIT?.trim();
      const limit = rawLimit ? Number(rawLimit) : null;
      const results = await enqueueFreshSessionJobs(db, { limit: limit && limit > 0 ? limit : null });
      log("enqueue", `${results.filter((r) => !r.skipped).length} jobs queued`);
    }
  }, { appName: "AtriveoTailorWorker" });

  heartbeatTimer = setInterval(() => {
    void withMongo(async (db) => {
      await heartbeatWorker(db, WORKER_ID, workerProfile());
    }, { appName: "AtriveoTailorWorker" }).catch(() => { /* ignore */ });
  }, HEARTBEAT_MS);

  try {
    do {
      let processed = false;
      await withMongo(async (db) => {
        processed = await processOneJob(db);
      }, { appName: "AtriveoTailorWorker" });

      if (!processed) {
        if (ONCE) break;
        log("idle", `no queued jobs · sleeping ${POLL_MS / 1000}s`);
        await new Promise((r) => setTimeout(r, POLL_MS));
        continue;
      }
      if (ONCE) break;
    } while (true);

    log("exit", ONCE ? "after one pass" : "worker stopped");
  } finally {
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    await withMongo(async (db) => {
      await markWorkerOffline(db, WORKER_ID);
    }, { appName: "AtriveoTailorWorker" }).catch(() => { /* ignore */ });
  }
}

main()
  .catch((e) => {
    console.error(e.message || e);
    process.exit(1);
  })
  .finally(() => closeMongo());
