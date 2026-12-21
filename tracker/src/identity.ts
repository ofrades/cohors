// Who is writing a comment. The tracker delivers `kind=user` comments to the
// coordinator as the owner's own words, so an agent shell must never post one:
// agents default to `kind=agent`, are refused `kind=user`, and name their
// thread in the author label when the host exposes it.

import type { CommentKind } from "./types";

type Env = Record<string, string | undefined>;

// Variables the agent hosts set in every tool shell. Any one marks the shell
// as an agent's; the owner's own terminal sets none of them.
const AGENT_MARKERS = [
  "AI_AGENT",
  "T3CODE_THREAD_ID",
  "CLAUDECODE",
  "CODEX_THREAD_ID",
  "CODEX_SANDBOX",
  "OPENCODE",
  "OPENCODE_SESSION_ID",
] as const;

export interface AgentContext {
  /** The agent host's own label, e.g. `claude-code_2-1-325_agent`. */
  agent: string;
  /** The host thread the shell belongs to, when the host says. */
  thread: string | null;
}

export function agentContext(env: Env = process.env): AgentContext | null {
  // The owner's escape hatch for a terminal that inherited a marker (for
  // example one opened from inside an agent host). This is a guard against
  // accidents, not a boundary: an agent could set it too.
  if (env.HOME_TASKS_OWNER === "1") return null;
  const marker = AGENT_MARKERS.find((name) => env[name]?.trim());
  if (!marker) return null;
  const agent = env.AI_AGENT?.trim() || marker.toLowerCase();
  const thread =
    env.T3CODE_THREAD_ID?.trim() ||
    env.CODEX_THREAD_ID?.trim() ||
    env.OPENCODE_SESSION_ID?.trim() ||
    null;
  return { agent, thread };
}

export interface CommentIdentity {
  kind: CommentKind;
  author: string;
}

export function commentIdentity(
  flags: { kind?: string; author?: string },
  env: Env = process.env,
): CommentIdentity {
  const kind = flags.kind ?? undefined;
  if (kind !== undefined && !["user", "agent", "system"].includes(kind)) {
    throw new Error(`Unknown comment kind: ${kind}`);
  }
  const ctx = agentContext(env);
  if (!ctx) {
    return {
      kind: (kind as CommentKind | undefined) ?? "user",
      author: flags.author ?? env.USER ?? "owner",
    };
  }
  if (kind === "user") {
    throw new Error(
      "Agents cannot post kind=user comments: those are delivered to the " +
        "coordinator as the owner's own words. Use --kind agent and an " +
        '--author such as "PROJ-75 worker (model-name)".',
    );
  }
  const short = ctx.thread ? ` ${ctx.thread.slice(0, 8)}` : "";
  return {
    kind: (kind as CommentKind | undefined) ?? "agent",
    author: flags.author ?? `agent (${ctx.agent}${short})`,
  };
}
