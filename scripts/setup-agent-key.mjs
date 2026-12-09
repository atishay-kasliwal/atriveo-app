#!/usr/bin/env node
// Make (or rotate) one agent's key for the agents' door (docs/agent-access.md).
//   node scripts/setup-agent-key.mjs <name> [--rotate]      name: muse, dots, chatgpt, personal ...
// The key goes into an owner-only file and is never printed. The line printed is the key's SHA-256 (not a secret):
// add it to AGENT_KEYS on the server, comma-separated with the other agents'. Rotating makes a new key; the old one
// stops working once its AGENT_KEYS entry is replaced.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";

const args = process.argv.slice(2);
const name = args.find((a) => !a.startsWith("--"));
if (!name || !/^[a-z][a-z0-9-]{0,30}$/.test(name) || args.some((a) => a.startsWith("--") && a !== "--rotate")) {
  console.error("Usage: node scripts/setup-agent-key.mjs <name> [--rotate]   (name: lowercase letters, digits, dashes)");
  process.exit(1);
}
const dir = path.join(process.env.PLAYATRIVEO_HOME || path.join(os.homedir(), ".playatriveo"), "integrations");
fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
fs.chmodSync(dir, 0o700);
const file = path.join(dir, `agent-${name}.key`);
let key = fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim() : "";
if (key && !/^[a-f0-9]{64}$/.test(key)) { console.error(`${file} isn't a key file; look at it yourself.`); process.exit(1); }
if (!key || args.includes("--rotate")) {
  key = randomBytes(32).toString("hex");
  fs.writeFileSync(file, `${key}\n`, { mode: 0o600 });
}
fs.chmodSync(file, 0o600);
console.log(`Key file (keep private, give it to the agent): ${file}`);
console.log(`AGENT_KEYS entry: ${name}:${createHash("sha256").update(key).digest("hex")}`);
