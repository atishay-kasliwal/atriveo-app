// The error every agent tool throws: a code, a message for the user and `next`, what the agent must do now.
// Its own module so agent-mcp.mjs and agent-workflow.mjs can both use it without importing each other.
export class AgentToolError extends Error {
  constructor(code, message, next) { super(message); this.code = code; this.next = next; }
}
