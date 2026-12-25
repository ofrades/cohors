// Attention-ordered overview: tasks joined to live agent threads, grouped by
// what needs the owner first. Modelled on Claude Code Projects' Overview pane.
//
// Threads come from T3 (`t3 thread list --json`) for the repos listed in
// `tracker/thread-sources.json`. A thread belongs to a task when its title
// contains the task key (for example "PROJ-53 Feature tranche 5"). The
// tracker works without T3: the overview then falls back to task status only.

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import type { PendingComment, PendingHandoff, TaskSummary } from "./types";

export type OverviewGroup =
  | "waiting"
  | "awaiting_coordinator"
  | "running"
  | "up_next"
  | "backlog";

export const OVERVIEW_GROUPS: OverviewGroup[] = [
  "waiting",
  "awaiting_coordinator",
  "running",
  "up_next",
  "backlog",
];

export const OVERVIEW_LABELS: Record<OverviewGroup, string> = {
  waiting: "Waiting on you 👑",
  awaiting_coordinator: "With the dux 🦅",
  running: "Running",
  up_next: "Up next",
  backlog: "Backlog",
};

/**
 * The dux puts this label on a task when only the owner can move it, and takes
 * it off once they answer. Nothing else puts a task under "Waiting on you":
 * failed runs, reviews, merges and thread clean-up are the dux's work.
 */
export const NEEDS_OWNER_LABEL = "needs-rex";

/** How long a delegate may work before its task counts as forgotten. */
const DELEGATE_QUIET_MS = 3 * 60 * 60 * 1000;

/** The work is built and checked, and goes live together with others: nobody works on it now. */
export const AWAITS_RELEASE_LABEL = "awaits-release";

export interface ThreadPullRequest {
  url: string;
  number: number | null;
  repository: string | null;
  state: string;
}

export interface ThreadInfo {
  id: string;
  title: string;
  link: string | null;
  status: string;
  settled: boolean;
  snoozed: boolean;
  archived: boolean;
  updated_at: string;
  pull_requests: ThreadPullRequest[];
  source: string;
  source_prefix: string | null;
}

export interface OverviewItem {
  group: OverviewGroup;
  reason: string;
  task: TaskSummary | null;
  threads: ThreadInfo[];
  project: string | null;
  updated_at: string;
  /** Set on rows in `awaiting_coordinator` that carry an owner comment. */
  comment?: PendingComment;
  /** Set on rows in `awaiting_coordinator` that carry a hand-off notice. */
  handoff?: PendingHandoff;
}

export interface ThreadSourceResult {
  available: boolean;
  threads: ThreadInfo[];
  errors: string[];
}

export interface Overview {
  groups: Record<OverviewGroup, OverviewItem[]>;
  threads_available: boolean;
  thread_errors: string[];
}

const RUNNING = new Set(["running", "starting", "queued"]);
const BROKEN = new Set(["failed", "interrupted"]);
const PRIORITY_RANK: Record<string, number> = {
  urgent: 0,
  high: 1,
  medium: 2,
  low: 3,
  none: 4,
};
const KEY_PATTERN = /\b([A-Z][A-Z0-9]{1,9}-\d+)\b/g;

export function taskKeysIn(title: string): string[] {
  return [...new Set([...title.matchAll(KEY_PATTERN)].map((match) => match[1]!))];
}

function isQuiet(thread: ThreadInfo): boolean {
  if (thread.archived) return true;
  if (thread.snoozed) return true;
  return thread.settled && !RUNNING.has(thread.status);
}

function openPr(threads: ThreadInfo[]): ThreadPullRequest | undefined {
  for (const thread of threads) {
    const pr = thread.pull_requests.find((item) => item.state === "open");
    if (pr) return pr;
  }
  return undefined;
}

function mergedPr(threads: ThreadInfo[]): ThreadPullRequest | undefined {
  for (const thread of threads) {
    const pr = thread.pull_requests.find((item) => item.state === "merged");
    if (pr) return pr;
  }
  return undefined;
}

function prLabel(pr: ThreadPullRequest): string {
  return pr.number ? `PR #${pr.number}` : "PR";
}

/**
 * Decide where one task (or one untracked thread when `task` is null) sits.
 * Returns null when nothing about it needs a place on the overview.
 */
export function classify(
  task: TaskSummary | null,
  threads: ThreadInfo[],
  threadsAvailable: boolean,
  openChildren = 0,
): { group: OverviewGroup; reason: string } | null {
  const live = threads.filter((thread) => !isQuiet(thread));
  const closed = task?.status === "done" || task?.status === "canceled";

  if (task && !closed && task.labels.includes(NEEDS_OWNER_LABEL)) {
    return { group: "waiting", reason: "Needs your decision" };
  }
  // A retry runs in a new thread, so a running thread outranks a failed one.
  if (live.some((thread) => RUNNING.has(thread.status))) {
    return { group: "running", reason: "Agent working" };
  }
  // A closed task's leftover thread, or a finished chat that belongs to no
  // task, asks nothing of anyone.
  if (!task || closed) return null;

  if (task.labels.includes(AWAITS_RELEASE_LABEL)) {
    return { group: "up_next", reason: "Built; waits for its release" };
  }

  const dux = (reason: string) => ({ group: "awaiting_coordinator" as const, reason });
  const broken = live.find((thread) => BROKEN.has(thread.status));
  if (broken) return dux(`Thread ${broken.status}`);
  const pr = openPr(live);
  if (pr) return dux(`${prLabel(pr)} open`);
  if (task.status === "in_review") return dux("Ready to review and merge");
  if (live.length > 0) return dux("Agent finished");
  const merged = mergedPr(threads);
  if (merged) return dux(`${prLabel(merged)} merged; mark done`);

  switch (task.status) {
    case "in_progress":
      // An umbrella task's work runs in its children, which carry their own
      // threads and places on the overview.
      if (openChildren > 0) return null;
      // `t3 thread list` leaves out the dux's own delegates, so a task without a
      // thread is theirs for a while; one that stays silent needs a look.
      if (threadsAvailable && threads.length === 0 && Date.now() - Date.parse(task.updated_at) < DELEGATE_QUIET_MS) {
        return { group: "running", reason: "With an agent of the dux" };
      }
      return threadsAvailable
        ? dux("In progress, no live thread")
        : { group: "running", reason: "In progress (no thread data)" };
    case "todo":
      return { group: "up_next", reason: "Todo" };
    case "backlog":
      return { group: "backlog", reason: "Backlog" };
    default:
      return null;
  }
}

function sortItems(group: OverviewGroup, items: OverviewItem[]): void {
  const priority = (item: OverviewItem) =>
    PRIORITY_RANK[item.task?.priority ?? "none"] ?? 4;
  if (group === "up_next" || group === "backlog") {
    items.sort(
      (a, b) =>
        priority(a) - priority(b) ||
        (a.task?.number ?? 0) - (b.task?.number ?? 0),
    );
    return;
  }
  items.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
}

function awaitingReason(note: string | null): string {
  const base = "Owner comment awaiting dux";
  if (!note || note === "pending") return base;
  return `${base} (${note.length > 120 ? `${note.slice(0, 119)}…` : note})`;
}

function handoffAwaitingReason(note: string | null): string {
  const base = "Hand-off notice awaiting dux";
  if (!note) return base;
  return `${base} (${note.length > 120 ? `${note.slice(0, 119)}…` : note})`;
}

/**
 * Join tasks to threads and group them. `tasks` should include every task,
 * closed ones too, so that an unsettled thread on a done task still shows.
 */
export function buildOverview(
  tasks: TaskSummary[],
  source: ThreadSourceResult,
  options: {
    project?: string;
    comments?: PendingComment[];
    handoffs?: PendingHandoff[];
  } = {},
): Overview {
  const project = options.project?.toUpperCase();
  const byKey = new Map(tasks.map((task) => [task.key, task]));
  const openChildren = new Map<string, number>();
  for (const task of tasks) {
    if (!task.parent_task_id) continue;
    if (task.status === "done" || task.status === "canceled") continue;
    openChildren.set(
      task.parent_task_id,
      (openChildren.get(task.parent_task_id) ?? 0) + 1,
    );
  }
  const threadsByTask = new Map<string, ThreadInfo[]>();
  const untracked: ThreadInfo[] = [];

  for (const thread of source.threads) {
    const keys = taskKeysIn(thread.title).filter((key) => byKey.has(key));
    if (keys.length === 0) {
      untracked.push(thread);
      continue;
    }
    for (const key of keys) {
      const list = threadsByTask.get(key) ?? [];
      list.push(thread);
      threadsByTask.set(key, list);
    }
  }

  const groups = Object.fromEntries(
    OVERVIEW_GROUPS.map((group) => [group, [] as OverviewItem[]]),
  ) as Record<OverviewGroup, OverviewItem[]>;

  for (const task of tasks) {
    if (project && task.project.toUpperCase() !== project) continue;
    const threads = (threadsByTask.get(task.key) ?? []).sort((a, b) =>
      b.updated_at.localeCompare(a.updated_at),
    );
    const placed = classify(
      task,
      threads,
      source.available,
      openChildren.get(task.id) ?? 0,
    );
    if (!placed) continue;
    const latest = [task.updated_at, ...threads.map((thread) => thread.updated_at)]
      .sort()
      .at(-1)!;
    groups[placed.group].push({
      ...placed,
      task,
      threads,
      project: task.project,
      updated_at: latest,
    });
  }

  for (const thread of untracked) {
    if (project && thread.source_prefix?.toUpperCase() !== project) continue;
    const placed = classify(null, [thread], source.available);
    if (!placed) continue;
    groups[placed.group].push({
      ...placed,
      task: null,
      threads: [thread],
      project: thread.source_prefix,
      updated_at: thread.updated_at,
    });
  }

  for (const comment of options.comments ?? []) {
    const task = byKey.get(comment.task_key);
    if (!task) continue;
    if (project && task.project.toUpperCase() !== project) continue;
    groups.awaiting_coordinator.push({
      group: "awaiting_coordinator",
      reason: awaitingReason(comment.delivery_note),
      task,
      threads: [],
      project: task.project,
      updated_at: comment.created_at,
      comment,
    });
  }

  for (const handoff of options.handoffs ?? []) {
    const task = byKey.get(handoff.task_key);
    // A notice about a closed task asks nothing of anyone any more.
    if (!task || task.status === "done" || task.status === "canceled") continue;
    if (project && task.project.toUpperCase() !== project) continue;
    groups.awaiting_coordinator.push({
      group: "awaiting_coordinator",
      reason: handoffAwaitingReason(handoff.delivery_note),
      task,
      threads: [],
      project: task.project,
      updated_at: handoff.created_at,
      handoff,
    });
  }

  for (const group of OVERVIEW_GROUPS) sortItems(group, groups[group]);
  return {
    groups,
    threads_available: source.available,
    thread_errors: source.errors,
  };
}

// ── T3 thread source ────────────────────────────────────────────────────────

export interface ThreadSourceConfig {
  label: string;
  path: string;
  prefix?: string;
}

function expandHome(path: string): string {
  return path === "~" || path.startsWith("~/")
    ? join(homedir(), path.slice(1))
    : path;
}

export function readThreadSources(trackerDir: string): ThreadSourceConfig[] {
  const file = join(trackerDir, "thread-sources.json");
  if (!existsSync(file)) return [];
  const parsed = JSON.parse(readFileSync(file, "utf8")) as {
    sources?: ThreadSourceConfig[];
  };
  return (parsed.sources ?? []).map((source) => ({
    ...source,
    path: expandHome(source.path),
  }));
}

export function findT3Binary(): string | null {
  const configured = process.env.HOME_TASKS_T3;
  if (configured) return configured;
  const found = Bun.which("t3");
  if (found) return found;
  const fallback = join(homedir(), ".local/bin/t3");
  return existsSync(fallback) ? fallback : null;
}

// Agent hosts export their own linker paths into every shell they run: the
// Mistral Vibe bundle, for one, prepends its `_internal` directory to
// `LD_LIBRARY_PATH`, whose libstdc++ is too old for the Electron binary behind
// `t3`. The CLI then dies before it can answer, so `t3` is spawned with the
// linker variables stripped.
const LINKER_VARIABLES = ["LD_LIBRARY_PATH", "LD_PRELOAD", "LD_AUDIT"];

export function t3SpawnEnv(
  env: Record<string, string | undefined> = process.env,
): Record<string, string> {
  const clean: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined || LINKER_VARIABLES.includes(name)) continue;
    clean[name] = value;
  }
  return clean;
}

function asPullRequests(raw: any): ThreadPullRequest[] {
  const list: any[] = [
    ...(Array.isArray(raw.pullRequests) ? raw.pullRequests : []),
    ...(raw.linkedPullRequest ? [raw.linkedPullRequest] : []),
  ];
  const seen = new Set<string>();
  const result: ThreadPullRequest[] = [];
  for (const pr of list) {
    if (!pr || typeof pr.url !== "string" || seen.has(pr.url)) continue;
    seen.add(pr.url);
    result.push({
      url: pr.url,
      number: typeof pr.number === "number" ? pr.number : null,
      repository: typeof pr.repository === "string" ? pr.repository : null,
      state: String(pr.state ?? "unknown"),
    });
  }
  return result;
}

export function parseT3Threads(
  json: string,
  source: ThreadSourceConfig,
): ThreadInfo[] {
  const rows = JSON.parse(json) as any[];
  if (!Array.isArray(rows)) return [];
  return rows
    .filter((row) => row && typeof row.threadId === "string")
    .map((row) => ({
      id: row.threadId,
      title: String(row.title ?? ""),
      link: typeof row.link === "string" ? row.link : null,
      status: String(row.status ?? "unknown"),
      settled: row.settled === true,
      snoozed: row.snoozed === true,
      archived: row.archived === true,
      updated_at: String(row.updatedAt ?? row.createdAt ?? ""),
      pull_requests: asPullRequests(row),
      source: source.label,
      source_prefix: source.prefix ?? null,
    }));
}

async function listSource(
  binary: string,
  source: ThreadSourceConfig,
): Promise<ThreadInfo[]> {
  const child = Bun.spawn(
    [binary, "thread", "list", "--json", "--project", source.path],
    { stdout: "pipe", stderr: "pipe", env: t3SpawnEnv() },
  );
  const timer = setTimeout(() => child.kill(), 8000);
  try {
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    const output = stdout.trim();
    if (code !== 0 || !output.startsWith("[")) {
      throw new Error((stderr || output || `exit ${code}`).trim().split("\n")[0]);
    }
    return parseT3Threads(output, source);
  } finally {
    clearTimeout(timer);
  }
}

/** The dux's own thread is always there: it is no work of its own. */
function coordinatorThread(): string | null {
  const file = join(process.env.HOME_TASKS_DATA ?? join(TRACKER_DIR, "data"), "coordinator.json");
  if (!existsSync(file)) return null;
  return (JSON.parse(readFileSync(file, "utf8")) as { thread_id?: string }).thread_id ?? null;
}

export async function loadThreads(
  sources: ThreadSourceConfig[],
): Promise<ThreadSourceResult> {
  if (sources.length === 0) {
    return { available: false, threads: [], errors: ["No thread sources configured"] };
  }
  const binary = findT3Binary();
  if (!binary) {
    return { available: false, threads: [], errors: ["t3 not found on PATH"] };
  }
  const results = await Promise.allSettled(
    sources.map((source) => listSource(binary, source)),
  );
  const threads = new Map<string, ThreadInfo>();
  const coordinator = coordinatorThread();
  const errors: string[] = [];
  let anyOk = false;
  results.forEach((result, index) => {
    const source = sources[index]!;
    if (result.status === "rejected") {
      errors.push(`${source.label}: ${String(result.reason?.message ?? result.reason)}`);
      return;
    }
    anyOk = true;
    for (const thread of result.value) {
      if (thread.id === coordinator) continue;
      // A child repo inside Home can resolve to its own project or to Home's;
      // keep the more specific source when the same thread appears twice.
      const existing = threads.get(thread.id);
      if (!existing || (!existing.source_prefix && thread.source_prefix)) {
        threads.set(thread.id, thread);
      }
    }
  });
  return { available: anyOk, threads: [...threads.values()], errors };
}

// ── Runner shared by the CLI and the web board ──────────────────────────────

export const TRACKER_DIR = join(import.meta.dir, "..");

export async function overviewFor(
  tasks: TaskSummary[],
  project?: string,
  threads?: ThreadSourceResult,
  comments?: PendingComment[],
  handoffs?: PendingHandoff[],
): Promise<Overview> {
  const source = threads ?? (await loadThreads(readThreadSources(TRACKER_DIR)));
  return buildOverview(tasks, source, { project, comments, handoffs });
}
