// Owner comments and failed hand-off notices reach the live coordinator.
//
// The coordinator registers its own thread in `data/coordinator.json` (local,
// gitignored; live handles stay out of git). After a user comment is written,
// `postComment` sends a short envelope to that thread and records delivery on
// the comment. A hand-off notice that cannot be sent is kept as a
// `handoff_notice` row instead. No watcher or daemon: both the CLI and the web
// board call these functions, and `coordinator catch-up` delivers whatever
// waited.

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  getDataDir,
  nowIso,
  Store,
  withWriteLock,
} from "./data";
import { agentContext } from "./identity";
import { findT3Binary, t3SpawnEnv } from "./overview";
import { mentionsCoordinator } from "./task-feed";
import type { CommentKind, CommentRow } from "./types";

export interface CoordinatorHandle {
  host: string;
  thread_id: string;
  link: string | null;
  title: string | null;
  registered_at: string;
  updated_at: string;
}

export interface CoordinatorSender {
  /** Whether a registered handle still names a live, unsettled thread. */
  live(threadId: string): Promise<{ live: boolean; reason?: string }>;
  send(threadId: string, message: string): Promise<void>;
}

export type DeliveryStatus =
  | "delivered"
  | "gated"
  | "already-delivered"
  | "missing-comment"
  | "missing-handoff"
  | "awaiting-coordinator";

export interface DeliveryResult {
  status: DeliveryStatus;
  note?: string;
  delivered_at?: string;
  delivered_to?: string;
}

export interface PostCommentInput {
  body: string;
  author?: string;
  kind?: CommentKind;
}

export interface PostCommentResult {
  comment: CommentRow;
  delivery: DeliveryResult;
  /** Set when an agent report stopped short of review and the coordinator was told. */
  handoff?: SendResult;
}

export interface PostCommentDeps {
  sender?: CoordinatorSender;
  /**
   * The thread the caller runs in. A hand-off notice is not sent back to the
   * coordinator's own thread. Defaults to the agent shell's thread id.
   */
  selfThread?: string | null;
}

const MAX_NOTE = 400;
const PROBE_TIMEOUT_MS = 8_000;
const SEND_TIMEOUT_MS = 15_000;
// Under load a first send can time out while the machine is busy. Retry once
// with a longer budget before the notice is kept for `coordinator catch-up`.
const SEND_RETRY_TIMEOUT_MS = 45_000;

export function coordinatorFile(dir = getDataDir()): string {
  return join(dir, "coordinator.json");
}

function validateHandleInput(input: {
  thread: string;
  host?: string;
}): { host: string; thread: string } {
  const thread = input.thread.trim();
  if (!thread) throw new Error("Coordinator thread id is required");
  if (thread.length > 256 || /\s/.test(thread)) {
    throw new Error("Coordinator thread id must be one token");
  }
  const host = (input.host ?? "t3").trim().toLowerCase();
  if (!/^[a-z][a-z0-9-]*$/.test(host)) {
    throw new Error(`Unknown coordinator host: ${input.host}`);
  }
  return { host, thread };
}

/** Read the registered handle. Missing file is null; malformed JSON throws. */
export function readCoordinatorHandle(dir = getDataDir()): CoordinatorHandle | null {
  const file = coordinatorFile(dir);
  if (!existsSync(file)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(
      `coordinator.json: invalid JSON (${(error as Error).message})`,
    );
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("coordinator.json: expected an object");
  }
  const row = parsed as Record<string, unknown>;
  if (typeof row.thread_id !== "string" || row.thread_id.trim() === "") {
    throw new Error("coordinator.json: missing thread_id");
  }
  return {
    host: typeof row.host === "string" ? row.host : "t3",
    thread_id: row.thread_id,
    link: typeof row.link === "string" ? row.link : null,
    title: typeof row.title === "string" ? row.title : null,
    registered_at:
      typeof row.registered_at === "string" ? row.registered_at : nowIso(),
    updated_at: typeof row.updated_at === "string" ? row.updated_at : nowIso(),
  };
}

export function writeCoordinatorHandle(
  dir: string,
  input: {
    thread: string;
    host?: string;
    link?: string | null;
    title?: string | null;
  },
): CoordinatorHandle {
  const { host, thread } = validateHandleInput(input);
  let previous: CoordinatorHandle | null = null;
  try {
    previous = readCoordinatorHandle(dir);
  } catch {
    // Replace a corrupt handle rather than make login impossible.
  }
  const now = nowIso();
  const handle: CoordinatorHandle = {
    host,
    thread_id: thread,
    link: input.link ?? null,
    title: input.title ?? null,
    registered_at:
      previous?.thread_id === thread ? previous.registered_at : now,
    updated_at: now,
  };
  mkdirSync(dir, { recursive: true });
  const file = coordinatorFile(dir);
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(handle, null, 2)}\n`);
  renameSync(temporary, file);
  return handle;
}

export function clearCoordinatorHandle(dir = getDataDir()): boolean {
  const file = coordinatorFile(dir);
  if (!existsSync(file)) return false;
  rmSync(file, { force: true });
  return true;
}

function firstLine(value: string): string {
  return (
    value
      .trim()
      .split("\n")
      .map((line) => line.trim())
      .find(Boolean) ?? ""
  );
}

function clipped(value: string): string {
  const oneLine = value.replace(/\s+/g, " ").trim();
  return oneLine.length > MAX_NOTE ? `${oneLine.slice(0, MAX_NOTE - 1)}…` : oneLine;
}

export async function runT3(
  args: string[],
  timeoutMs: number,
  extraEnv?: Record<string, string>,
): Promise<{ code: number; stdout: string; stderr: string }> {
  const child = Bun.spawn(args, {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env: extraEnv ? { ...t3SpawnEnv(), ...extraEnv } : t3SpawnEnv(),
  });
  const timer = setTimeout(() => child.kill(), timeoutMs);
  try {
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { code, stdout, stderr };
  } finally {
    clearTimeout(timer);
  }
}

export interface AcpMcpConfig {
  node: string;
  entrypoint: string | null;
}

export function findAcpMcpConfig(): AcpMcpConfig | null {
  // Explicit HOME_TASKS_T3 override (used by tests and custom setups) always wins.
  if (process.env.HOME_TASKS_T3) return null;
  const node = process.env.T3_ACP_MCP_NODE?.trim();
  const endpoint = process.env.T3_ACP_MCP_ENDPOINT?.trim();
  if (!node || !endpoint) return null;
  const entrypoint = process.env.T3_ACP_MCP_ENTRYPOINT?.trim() || null;
  return { node, entrypoint };
}

export function acpMcpArgs(config: AcpMcpConfig, tool: string, payload: Record<string, unknown>): string[] {
  return [
    config.node,
    ...(config.entrypoint ? [config.entrypoint] : []),
    "acp-mcp-call",
    tool,
    JSON.stringify(payload),
  ];
}

/**
 * The real sender: prefers `acp-mcp-call` against the live T3 Code server when
 * running inside a T3 Code agent session (avoids `ServerOwnsDatabaseError` when
 * the desktop server owns `~/.t3/userdata`), and falls back to `t3 thread show` /
 * `t3 thread send` outside T3 Code.
 */
export function createT3Sender(binary?: string | null): CoordinatorSender {
  const useAcpMcp = binary === undefined ? findAcpMcpConfig() : null;
  const cliBinary = binary === undefined ? findT3Binary() : binary;
  return {
    async live(threadId) {
      if (useAcpMcp) {
        let result: Awaited<ReturnType<typeof runT3>>;
        try {
          result = await runT3(
            acpMcpArgs(useAcpMcp, "t3_thread_read", {
              threadId,
              limit: 1,
            }),
            PROBE_TIMEOUT_MS,
            { ELECTRON_RUN_AS_NODE: "1" },
          );
        } catch (error) {
          return { live: false, reason: clipped((error as Error).message) };
        }
        if (result.code !== 0) {
          return {
            live: false,
            reason: `coordinator thread not found: ${firstLine(result.stderr) || firstLine(result.stdout) || `acp-mcp-call exited ${result.code}`}`,
          };
        }
        try {
          const parsed = JSON.parse(result.stdout) as {
            isError?: boolean;
            structuredContent?: { thread?: Record<string, unknown> };
            content?: Array<{ text?: string }>;
          };
          if (parsed.isError) {
            const errText = parsed.content?.map((c) => c.text).filter(Boolean).join(" ") || "acp-mcp-call error";
            return { live: false, reason: `coordinator thread not found: ${clipped(errText)}` };
          }
          const thread = parsed.structuredContent?.thread ?? {};
          if (thread.settled === true) {
            return { live: false, reason: "coordinator thread is settled" };
          }
          if (thread.archived === true) {
            return { live: false, reason: "coordinator thread is archived" };
          }
          return { live: true };
        } catch (error) {
          return {
            live: false,
            reason: `could not read thread state: ${clipped((error as Error).message)}`,
          };
        }
      }

      if (!cliBinary) return { live: false, reason: "t3 not found on PATH" };
      let result: Awaited<ReturnType<typeof runT3>>;
      try {
        result = await runT3(
          [cliBinary, "thread", "show", threadId, "--json"],
          PROBE_TIMEOUT_MS,
        );
      } catch (error) {
        return { live: false, reason: clipped((error as Error).message) };
      }
      if (result.code !== 0) {
        return {
          live: false,
          reason: `coordinator thread not found: ${firstLine(result.stderr) || firstLine(result.stdout) || `t3 exited ${result.code}`}`,
        };
      }
      try {
        const parsed = JSON.parse(result.stdout) as { thread?: Record<string, unknown> };
        const thread = parsed.thread ?? (parsed as Record<string, unknown>);
        if (thread.settled === true) {
          return { live: false, reason: "coordinator thread is settled" };
        }
        if (thread.archived === true) {
          return { live: false, reason: "coordinator thread is archived" };
        }
        return { live: true };
      } catch (error) {
        return {
          live: false,
          reason: `could not read thread state: ${clipped((error as Error).message)}`,
        };
      }
    },

    async send(threadId, message) {
      if (!useAcpMcp && !cliBinary) throw new Error("t3 not found on PATH");
      const timeouts = [SEND_TIMEOUT_MS, SEND_RETRY_TIMEOUT_MS];
      let failure: string | null = null;
      for (let attempt = 0; attempt < timeouts.length; attempt += 1) {
        try {
          const result = useAcpMcp
            ? await runT3(
                acpMcpArgs(useAcpMcp, "t3_thread_send", {
                  threadId,
                  message,
                  mode: "auto",
                }),
                timeouts[attempt]!,
                { ELECTRON_RUN_AS_NODE: "1" },
              )
            : await runT3(
                [cliBinary!, "thread", "send", threadId, message],
                timeouts[attempt]!,
              );
          if (result.code === 0) {
            if (!useAcpMcp) return;
            const parsed = JSON.parse(result.stdout) as {
              isError?: boolean;
              content?: Array<{ text?: string }>;
            };
            if (!parsed.isError) return;
            const errText = parsed.content?.map((c) => c.text).filter(Boolean).join(" ");
            failure ??= clipped(errText || "acp-mcp-call t3_thread_send returned error");
          } else {
            failure ??=
              firstLine(result.stderr) ||
              firstLine(result.stdout) ||
              `${useAcpMcp ? "acp-mcp-call" : "t3 thread send"} exited ${result.code}`;
          }
        } catch (error) {
          failure ??= clipped((error as Error).message);
        }
        if (attempt === timeouts.length - 1) {
          throw new Error(`${failure ?? "t3 thread send failed"} (retried once)`);
        }
      }
    },
  };
}

export function commentEnvelope(
  taskKey: string,
  author: string,
  createdAt: string,
): string {
  return [
    `[home-tasks] Owner comment on ${taskKey} by ${author} at ${createdAt}.`,
    `Read it: home-tasks show ${taskKey}`,
  ].join("\n");
}

function storeDelivery(
  dir: string,
  id: string,
  delivery: { deliveredTo: string } | { note: string },
  at = nowIso(),
): DeliveryResult {
  return withWriteLock(dir, () => {
    const store = Store.load(dir);
    const current = store.commentById(id);
    if (!current) return { status: "missing-comment" as const };
    if (current.delivered_at) {
      return {
        status: "already-delivered" as const,
        delivered_at: current.delivered_at,
        delivered_to: current.delivered_to ?? undefined,
        note: current.delivery_note ?? undefined,
      };
    }
    if ("deliveredTo" in delivery) {
      store.recordCommentDelivery(id, {
        deliveredAt: at,
        deliveredTo: delivery.deliveredTo,
      });
      store.save();
      return {
        status: "delivered" as const,
        delivered_at: at,
        delivered_to: delivery.deliveredTo,
      };
    }
    store.recordCommentDelivery(id, { note: clipped(delivery.note) });
    store.save();
    return { status: "awaiting-coordinator" as const, note: clipped(delivery.note) };
  });
}

/**
 * Deliver one already-written comment, at most once. Gating, the handle and
 * the sender are all checked here so the CLI and the board behave the same.
 */
export async function deliverComment(
  dir: string,
  id: string,
  deps: PostCommentDeps = {},
): Promise<DeliveryResult> {
  const store = Store.load(dir);
  const comment = store.commentById(id);
  if (!comment) return { status: "missing-comment" };
  if (comment.kind !== "user") return { status: "gated" };
  if (comment.delivered_at) {
    return {
      status: "already-delivered",
      delivered_at: comment.delivered_at,
      delivered_to: comment.delivered_to ?? undefined,
    };
  }

  const result = await sendToCoordinator(
    dir,
    commentEnvelope(comment.task_key, comment.author_name, comment.created_at),
    deps,
  );
  return "to" in result
    ? storeDelivery(dir, id, { deliveredTo: result.to })
    : storeDelivery(dir, id, { note: result.note });
}

export type SendResult =
  | { to: string }
  | { note: string; queued?: boolean; fallback?: { thread: string; message: string } };

/**
 * Send one message to the registered coordinator thread when it is live.
 * Never throws: a missing handle, a settled thread or a failed send comes
 * back as a note.
 */
export async function sendToCoordinator(
  dir: string,
  message: string,
  deps: PostCommentDeps = {},
): Promise<SendResult> {
  let handle: CoordinatorHandle | null;
  try {
    handle = readCoordinatorHandle(dir);
  } catch (error) {
    return { note: `coordinator handle unreadable: ${clipped((error as Error).message)}` };
  }
  if (handle === null) return { note: "no coordinator handle" };
  if (handle.host !== "t3") {
    return { note: `unsupported coordinator host: ${handle.host}` };
  }
  const sender = deps.sender ?? createT3Sender();
  let live: { live: boolean; reason?: string };
  try {
    live = await sender.live(handle.thread_id);
  } catch (error) {
    live = { live: false, reason: clipped((error as Error).message) };
  }
  if (!live.live) return { note: live.reason ?? "coordinator thread is not live" };
  try {
    await sender.send(handle.thread_id, message);
  } catch (error) {
    return { note: `send failed: ${clipped((error as Error).message)}` };
  }
  return { to: handle.thread_id };
}

// A worker report that stops short of review. The report shape is fixed in
// `cos/roles/orchestrator/SKILL.md` ("Outcome: done | blocked | needs decision"). The
// value must be the whole line, optionally followed by a reason after a
// bracket or punctuation, so "Outcome: blocked no longer" does not match.
// Fenced blocks (``` or ~~~, at any indent, closed or not) are ignored: they
// quote examples, not this report.
const STOPPED_OUTCOME =
  /^[ \t]*Outcome:[ \t]*(blocked|needs decision)[ \t]*(?:[(\[:;,.\u2013\u2014-].*)?$/im;

/** The outcome named by a worker report that needs the coordinator, if any. */
export function stoppedOutcome(body: string): string | null {
  return STOPPED_OUTCOME.exec(withoutFences(body))?.[1]?.toLowerCase() ?? null;
}

/** Drop fenced blocks; an unclosed fence runs to the end of the text. */
function withoutFences(body: string): string {
  const kept: string[] = [];
  let fence: string | null = null;
  for (const line of body.split("\n")) {
    const marker = /^[ \t]*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence === null) {
      if (marker) fence = marker[0]!.repeat(marker.length);
      else kept.push(line);
    } else if (marker && marker[0] === fence[0] && marker.length >= fence.length) {
      fence = null;
    }
  }
  return kept.join("\n");
}

/** The host thread this shell runs in, for the coordinator self-check. */
function currentThread(env: Record<string, string | undefined> = process.env): string | null {
  // Read directly, not through agentContext(): HOME_TASKS_OWNER=1 changes
  // comment identity, not which thread is running.
  return env.T3CODE_THREAD_ID?.trim() || null;
}

/**
 * `home-tasks update KEY --status in_review` is a hand-off every time it is
 * run, including a second hand-off after review fixes while the task is
 * already `in_review`, and a retry after a notice could not be sent.
 */
export async function notifyStatusHandoff(
  dir: string,
  taskKey: string,
  requestedStatus: string | undefined,
  by: string,
  deps: PostCommentDeps = {},
): Promise<SendResult | undefined> {
  if (requestedStatus !== "in_review") return undefined;
  return notifyHandoff(dir, taskKey, "moved to in_review", by, deps);
}

export function handoffEnvelope(
  taskKey: string,
  event: string,
  by: string,
  at: string = nowIso(),
): string {
  // The time is the hand-off's own, so a notice delivered late by catch-up
  // is not mistaken for a new change.
  const when = at.slice(0, 16).replace("T", " ") + " UTC";
  return [
    `[home-tasks] ${taskKey} ${event} (${by}) at ${when}.`,
    `Read the report: home-tasks show ${taskKey}`,
  ].join("\n");
}

/**
 * Keep one notice that could not be sent. Returns false when the task is gone
 * or the write fails; the caller still reports the original reason.
 */
function storeHandoffFailure(
  dir: string,
  taskKey: string,
  event: string,
  by: string,
  message: string,
  note: string,
): boolean {
  try {
    return withWriteLock(dir, () => {
      const store = Store.load(dir);
      if (!store.taskByKey(taskKey)) return false;
      store.addHandoffNotice(taskKey, {
        event,
        author: by,
        message,
        note: clipped(note),
      });
      store.save();
      return true;
    });
  } catch {
    return false;
  }
}

/**
 * Tell the coordinator a task thread has handed off: the task moved to
 * `in_review`, or a worker report says it is blocked or needs a decision.
 * Top-level task threads cannot wake the coordinator themselves; this does.
 * The notice is retried once, and a notice that still cannot be sent is kept
 * for `coordinator catch-up` and shown on the overview, so it is not lost.
 */
export async function notifyHandoff(
  dir: string,
  taskKey: string,
  event: string,
  by: string,
  deps: PostCommentDeps = {},
): Promise<SendResult> {
  const self = deps.selfThread === undefined ? currentThread() : deps.selfThread;
  let handle: CoordinatorHandle | null = null;
  try {
    handle = readCoordinatorHandle(dir);
  } catch {
    // sendToCoordinator reports it.
  }
  if (self && handle && self === handle.thread_id) {
    return { note: "the coordinator made this change itself" };
  }
  const message = handoffEnvelope(taskKey, event, by);
  const result = await sendToCoordinator(dir, message, deps);
  if (!("note" in result)) return result;
  if (!handle || handle.host !== "t3") return result;
  // The caller can send it itself (an agent's own t3_thread_send works where
  // the t3 CLI cannot reach the server).
  const fallback = { thread: handle.thread_id, message };
  return storeHandoffFailure(dir, taskKey, event, by, message, result.note)
    ? { ...result, queued: true, fallback }
    : { ...result, fallback };
}

function storeHandoffDelivery(
  dir: string,
  id: string,
  delivery: { deliveredTo: string } | { note: string },
  at = nowIso(),
): DeliveryResult {
  return withWriteLock(dir, () => {
    const store = Store.load(dir);
    const current = store.handoffById(id);
    if (!current) return { status: "missing-handoff" as const };
    if (current.delivered_at) {
      return {
        status: "already-delivered" as const,
        delivered_at: current.delivered_at,
        delivered_to: current.delivered_to ?? undefined,
      };
    }
    if ("deliveredTo" in delivery) {
      store.recordHandoffDelivery(id, {
        deliveredAt: at,
        deliveredTo: delivery.deliveredTo,
      });
      store.save();
      return {
        status: "delivered" as const,
        delivered_at: at,
        delivered_to: delivery.deliveredTo,
      };
    }
    const note = clipped(delivery.note);
    store.recordHandoffDelivery(id, { note });
    store.save();
    return { status: "awaiting-coordinator" as const, note };
  });
}

/** Deliver one stored hand-off notice, at most once. */
export async function deliverHandoff(
  dir: string,
  id: string,
  deps: PostCommentDeps = {},
): Promise<DeliveryResult> {
  const notice = Store.load(dir).handoffById(id);
  if (!notice) return { status: "missing-handoff" };
  if (notice.delivered_at) {
    return {
      status: "already-delivered",
      delivered_at: notice.delivered_at,
      delivered_to: notice.delivered_to ?? undefined,
    };
  }
  const result = await sendToCoordinator(dir, notice.message, deps);
  return "to" in result
    ? storeHandoffDelivery(dir, id, { deliveredTo: result.to })
    : storeHandoffDelivery(dir, id, { note: result.note });
}

export interface CatchUpEntry {
  id: string;
  kind: "comment" | "handoff";
  task_key: string;
  status: DeliveryStatus;
  note?: string;
}

export interface CatchUpResult {
  /** Owner comments and hand-off notices still waiting when catch-up started. */
  pending: number;
  delivered: number;
  /** How many of `pending` were owner comments and hand-off notices. */
  comments: number;
  handoffs: number;
  results: CatchUpEntry[];
}

/**
 * Deliver every owner comment and hand-off notice that waited for a live
 * coordinator. Each item is delivered at most once: a delivered row is kept
 * with `delivered_at` set, and a failed one stays pending for the next run.
 */
export async function catchUpPendingComments(
  dir: string,
  deps: PostCommentDeps = {},
): Promise<CatchUpResult> {
  const store = Store.load(dir);
  const pendingComments = store.pendingOwnerComments();
  const pendingHandoffs = store.pendingHandoffNotices();
  const sender = deps.sender ?? createT3Sender();
  const results: CatchUpEntry[] = [];
  for (const item of pendingComments) {
    const result = await deliverComment(dir, item.id, { sender });
    results.push({
      id: item.id,
      kind: "comment",
      task_key: item.task_key,
      status: result.status,
      note: result.note,
    });
  }
  for (const item of pendingHandoffs) {
    const result = await deliverHandoff(dir, item.id, { sender });
    results.push({
      id: item.id,
      kind: "handoff",
      task_key: item.task_key,
      status: result.status,
      note: result.note,
    });
  }
  return {
    pending: pendingComments.length + pendingHandoffs.length,
    delivered: results.filter((result) => result.status === "delivered").length,
    comments: pendingComments.length,
    handoffs: pendingHandoffs.length,
    results,
  };
}

/**
 * Write a comment, deliver the owner's own words, and send any explicit agent
 * hand-off. This is the single entry point for the CLI and the web board.
 */
export async function postComment(
  dir: string,
  key: string,
  input: PostCommentInput,
  deps: PostCommentDeps = {},
): Promise<PostCommentResult> {
  const comment = withWriteLock(dir, () => {
    const store = Store.load(dir);
    const added = store.addComment(key, input);
    store.save();
    return added;
  });
  const delivery = await deliverComment(dir, comment.id, deps);
  const store = Store.load(dir);
  const final = store.commentById(comment.id) ?? {
    ...comment,
    task_key: key.toUpperCase(),
  };
  const outcome = final.kind === "agent" ? stoppedOutcome(final.body) : null;
  let handoffEvent = outcome ? `reported "Outcome: ${outcome}"` : null;
  if (!handoffEvent && final.kind === "agent" && mentionsCoordinator(final.body)) {
    const seq = store.commentSequence(final.id);
    handoffEvent =
      seq === null
        ? "comment mentioned @coordinator"
        : `comment #${seq} mentioned @coordinator`;
  }
  const handoff = handoffEvent
    ? await notifyHandoff(
        dir,
        final.task_key,
        handoffEvent,
        final.author_name,
        deps,
      )
    : undefined;
  return { comment: final, delivery, handoff };
}
