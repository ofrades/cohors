/**
 * Workflow threads (praefectus, quaesitor, provocator) are created by the T3
 * server with no sidebar group, so the rex cannot see running work in the
 * sidebar (HOM-16). The board server calls this on an interval: every live
 * `workflow:` thread without a group joins the "Cohors" group.
 *
 * Uses the same `acp-mcp-call` route as the coordinator, so it only works when
 * the board was started from a T3 Code agent session (T3_ACP_* env present).
 */
import { acpMcpArgs, findAcpMcpConfig, runT3 } from "./coordinator";

export const COHORS_GROUP = {
  id: "c0e7a1d5-5c1e-4a3b-9b0e-2f6d7c8a9b10",
  name: "Cohors",
  icon: { kind: "lucide", name: "shield", color: "amber" },
} as const;

interface ListedThread {
  threadId: string;
  group?: { id: string } | null;
}

export interface GroupResult {
  available: boolean;
  grouped: string[];
  error?: string;
}

async function call(tool: string, payload: Record<string, unknown>): Promise<unknown> {
  const config = findAcpMcpConfig();
  if (!config) throw new Error("no T3 Code MCP endpoint in this environment");
  const result = await runT3(acpMcpArgs(config, tool, payload), 15_000, {
    ELECTRON_RUN_AS_NODE: "1",
  });
  if (result.code !== 0) throw new Error(result.stderr.trim().split("\n")[0] || `exit ${result.code}`);
  const parsed = JSON.parse(result.stdout) as { isError?: boolean; structuredContent?: unknown };
  if (parsed.isError) throw new Error(`${tool} failed`);
  return parsed.structuredContent;
}

/** Threads to group: live workflow threads that have no group yet. */
export function ungroupedWorkflowThreads(threads: ListedThread[]): string[] {
  return threads
    .filter((thread) => thread.threadId.startsWith("workflow:") && !thread.group)
    .map((thread) => thread.threadId);
}

export async function groupWorkflowThreads(): Promise<GroupResult> {
  if (!findAcpMcpConfig()) return { available: false, grouped: [] };
  try {
    const listed = (await call("t3_thread_list", {
      allProjects: true,
      statuses: ["running", "waiting", "starting", "queued", "preparing"],
      limit: 50,
    })) as { threads?: ListedThread[] };
    const grouped: string[] = [];
    for (const threadId of ungroupedWorkflowThreads(listed.threads ?? [])) {
      await call("t3_thread_group", { action: "group", threadId, group: COHORS_GROUP });
      grouped.push(threadId);
    }
    return { available: true, grouped };
  } catch (error) {
    return { available: true, grouped: [], error: (error as Error).message };
  }
}
