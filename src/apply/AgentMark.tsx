import { AGENT_COLOR, agentColor } from "./agentColors";

// Each agent's picture, shared by the Agents page and the Bank page's proposals.
const name = (agent: string) => (agent === "you" ? "You" : agent.replace(/^./, (c) => c.toUpperCase()));

/** Each agent's picture: Dots a grid of dots, Muse a spark, you a person; any other agent its first letter. */
export function AgentMark({ agent, size = 20 }: { agent: string; size?: number }) {
  const r = size * 0.28;
  if (agent === "dots") {
    const dots = [];
    for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) dots.push(<circle key={`${x}${y}`} cx={10 + x * 10} cy={10 + y * 10} r={(x + y) % 2 ? 2.6 : 3.4} fill="#0b1a2e" />);
    return <svg className="aw-mark" width={size} height={size} viewBox="0 0 40 40" role="img" aria-label="Dots"><rect width="40" height="40" rx={r * 40 / size} fill={AGENT_COLOR.dots} />{dots}</svg>;
  }
  if (agent === "muse") {
    return <svg className="aw-mark" width={size} height={size} viewBox="0 0 40 40" role="img" aria-label="Muse"><rect width="40" height="40" rx={r * 40 / size} fill={AGENT_COLOR.muse} /><path d="M20 7c1.4 7.2 5.8 11.6 13 13-7.2 1.4-11.6 5.8-13 13-1.4-7.2-5.8-11.6-13-13 7.2-1.4 11.6-5.8 13-13z" fill="#1e0b2e" /></svg>;
  }
  if (agent === "you") {
    return <svg className="aw-mark" width={size} height={size} viewBox="0 0 40 40" role="img" aria-label="You"><rect width="40" height="40" rx={r * 40 / size} fill="#fafafa" /><circle cx="20" cy="15" r="6" fill="#09090b" /><path d="M9 33c1.6-6.4 6-9.5 11-9.5s9.4 3.1 11 9.5z" fill="#09090b" /></svg>;
  }
  return <svg className="aw-mark" width={size} height={size} viewBox="0 0 40 40" role="img" aria-label={name(agent)}><rect width="40" height="40" rx={r * 40 / size} fill={agentColor(agent)} /><text x="20" y="27" textAnchor="middle" fontSize="18" fontWeight="700" fill="#09090b">{agent.slice(0, 1).toUpperCase()}</text></svg>;
}

