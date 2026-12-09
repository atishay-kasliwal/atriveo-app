#!/usr/bin/env node
// See and cancel agents' sign-ins (ChatGPT, claude.ai). docs/agent-access.md#sign-in-chatgpt
//   node scripts/agent-oauth-admin.mjs list
//   node scripts/agent-oauth-admin.mjs revoke <sign-in id | agent name, e.g. chatgpt | all>
// On Oracle: docker exec atriveo-dashboard node /app/scripts/agent-oauth-admin.mjs list
import { closeMongo, withMongo } from "./mongo-client.mjs";
import { revokeGrants } from "./agent-oauth.mjs";

const [cmd, which] = process.argv.slice(2);
if (!["list", "revoke"].includes(cmd) || (cmd === "revoke" && !which)) {
  console.error("Usage: node scripts/agent-oauth-admin.mjs list | revoke <sign-in id | agent | all>");
  process.exit(1);
}
try {
  await withMongo(async (db) => {
    if (cmd === "list") {
      const rows = await db.collection("agent_oauth_tokens").find({}, { projection: { agent: 1, email: 1, createdAt: 1, lastUsedAt: 1, revoked: 1, revokedWhy: 1, refreshExpiresAt: 1 } }).sort({ createdAt: -1 }).limit(50).toArray();
      if (!rows.length) console.log("No sign-ins.");
      for (const r of rows) {
        const state = r.revoked ? `cancelled (${r.revokedWhy || ""})` : r.refreshExpiresAt < new Date() ? "expired" : "active";
        console.log(`${r._id}  ${r.agent}  ${state}  by ${r.email || "?"}  since ${r.createdAt?.toISOString?.() || "?"}  last used ${r.lastUsedAt?.toISOString?.() || "never"}`);
      }
    } else {
      console.log(`Cancelled ${await revokeGrants(db, which)} sign-in(s). The agent has to sign in again.`);
    }
  }, { appName: "AtriveoAgentsAdmin" });
} finally {
  await closeMongo();
}
