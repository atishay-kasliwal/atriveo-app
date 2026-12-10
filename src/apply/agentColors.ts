import { PALETTE } from "./network";

// Each agent's colour (Dots blue, Muse violet), shared by the Agents page and the Bank page's proposals.
export const hash = (s: string) => { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; };
export const AGENT_COLOR: Record<string, string> = { dots: "#60a5fa", muse: "#c084fc", you: "#fafafa", atriveo: "#4ade80" };
export const agentColor = (a: string) => AGENT_COLOR[a] ?? PALETTE[hash(a) % PALETTE.length]!;
