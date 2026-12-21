import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  catchUpPendingComments,
  clearCoordinatorHandle,
  createT3Sender,
  deliverComment,
  notifyHandoff,
  notifyStatusHandoff,
  postComment,
  stoppedOutcome,
  readCoordinatorHandle,
  writeCoordinatorHandle,
  type CoordinatorSender,
} from "./coordinator";
import { Store } from "./data";
import { buildOverview } from "./overview";

const THREAD = "a5fbfa7c-2ba9-4697-8c1d-0099b5251617";
const dirs: string[] = [];

function tracker(): { dir: string; store: Store } {
  const dir = mkdtempSync(join(tmpdir(), "home-tasks-coordinator-"));
  dirs.push(dir);
  const store = Store.load(dir);
  store.createProject({ name: "Alpha", prefix: "ALP" });
  store.createTask({ project: "ALP", title: "Owner comments reach the coordinator" });
  store.save();
  return { dir, store };
}

class FakeSender implements CoordinatorSender {
  sent: { thread: string; message: string }[] = [];
  liveResult: { live: boolean; reason?: string } = { live: true };
  sendError: string | null = null;

  async live(_thread: string) {
    return this.liveResult;
  }

  async send(thread: string, message: string) {
    if (this.sendError) throw new Error(this.sendError);
    this.sent.push({ thread, message });
  }
}

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("owner comment delivery", () => {
  test("only kind=user comments are delivered", async () => {
    const { dir } = tracker();
    writeCoordinatorHandle(dir, { thread: THREAD });
    const sender = new FakeSender();

    for (const kind of ["agent", "system"] as const) {
      const { comment } = await postComment(
        dir,
        "ALP-1",
        { body: `${kind} note`, kind },
        { sender },
      );
      expect(comment.delivered_at).toBeNull();
      expect(comment.delivery_note).toBeNull();
    }

    expect(sender.sent).toHaveLength(0);
    expect(Store.load(dir).pendingOwnerComments()).toHaveLength(0);
  });

  test("a user comment reaches the live coordinator and is marked delivered", async () => {
    const { dir } = tracker();
    writeCoordinatorHandle(dir, { thread: THREAD, title: "Coordinate" });
    const sender = new FakeSender();

    const { comment, delivery } = await postComment(
      dir,
      "ALP-1",
      { body: "Please look at this today.", author: "owner" },
      { sender },
    );

    expect(delivery.status).toBe("delivered");
    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0]!.thread).toBe(THREAD);
    expect(sender.sent[0]!.message).toBe(
      `[home-tasks] Owner comment on ALP-1 by owner at ${comment.created_at}.\n` +
        "Read it: home-tasks show ALP-1",
    );

    expect(comment.delivered_at).not.toBeNull();
    expect(comment.delivered_to).toBe(THREAD);
    expect(comment.delivery_note).toBeNull();
    expect(Store.load(dir).pendingOwnerComments()).toHaveLength(0);
  });

  test("without a handle the comment stays on the overview for the coordinator", async () => {
    const { dir } = tracker();
    const sender = new FakeSender();

    const { comment, delivery } = await postComment(
      dir,
      "ALP-1",
      { body: "No coordinator is around." },
      { sender },
    );

    expect(delivery.status).toBe("awaiting-coordinator");
    expect(sender.sent).toHaveLength(0);
    expect(comment.delivered_at).toBeNull();
    expect(comment.delivery_note).toContain("no coordinator handle");

    const store = Store.load(dir);
    const pending = store.pendingOwnerComments();
    expect(pending).toHaveLength(1);
    expect(pending[0]!.task_key).toBe("ALP-1");

    const overview = buildOverview(
      store.listTasks({ all: true }),
      { available: false, threads: [], errors: [] },
      { comments: pending },
    );
    expect(overview.groups.awaiting_coordinator).toHaveLength(1);
    expect(overview.groups.awaiting_coordinator[0]!.task!.key).toBe("ALP-1");
    expect(overview.groups.awaiting_coordinator[0]!.reason).toContain(
      "Owner comment awaiting dux",
    );
    expect(overview.groups.awaiting_coordinator[0]!.comment!.body).toBe(
      "No coordinator is around.",
    );
  });

  test("a settled coordinator thread falls back instead of sending", async () => {
    const { dir } = tracker();
    writeCoordinatorHandle(dir, { thread: THREAD });
    const sender = new FakeSender();
    sender.liveResult = { live: false, reason: "coordinator thread is settled" };

    const { comment } = await postComment(
      dir,
      "ALP-1",
      { body: "Wake up" },
      { sender },
    );

    expect(sender.sent).toHaveLength(0);
    expect(comment.delivered_at).toBeNull();
    expect(comment.delivery_note).toContain("settled");
    expect(Store.load(dir).pendingOwnerComments()).toHaveLength(1);
  });

  test("a failed send keeps the comment undelivered and visible", async () => {
    const { dir } = tracker();
    writeCoordinatorHandle(dir, { thread: THREAD });
    const sender = new FakeSender();
    sender.sendError = "server unavailable";

    const { comment } = await postComment(
      dir,
      "ALP-1",
      { body: "Retry later" },
      { sender },
    );

    expect(comment.delivered_at).toBeNull();
    expect(comment.delivery_note).toContain("send failed: server unavailable");
    expect(Store.load(dir).pendingOwnerComments()).toHaveLength(1);
  });

  test("a comment and a hand-off notice are caught up together", async () => {
    const { dir } = tracker();
    writeCoordinatorHandle(dir, { thread: THREAD });
    const sender = new FakeSender();
    sender.liveResult = { live: false, reason: "coordinator thread is settled" };
    await postComment(dir, "ALP-1", { body: "Later" }, { sender });
    await notifyHandoff(dir, "ALP-1", "moved to in_review", "agent", {
      sender,
      selfThread: "f898a5f9-0000-4000-8000-000000000000",
    });
    expect(Store.load(dir).pendingOwnerComments()).toHaveLength(1);
    expect(Store.load(dir).pendingHandoffNotices()).toHaveLength(1);

    sender.liveResult = { live: true };
    const result = await catchUpPendingComments(dir, { sender });
    expect(result.pending).toBe(2);
    expect(result.delivered).toBe(2);
    expect(result.comments).toBe(1);
    expect(result.handoffs).toBe(1);
    expect(sender.sent).toHaveLength(2);
  });

  test("a comment that waited is delivered on catch-up", async () => {
    const { dir } = tracker();
    const sender = new FakeSender();
    const { comment } = await postComment(
      dir,
      "ALP-1",
      { body: "Later, when you are around" },
      { sender },
    );
    expect(sender.sent).toHaveLength(0);

    writeCoordinatorHandle(dir, { thread: THREAD });
    const result = await catchUpPendingComments(dir, { sender });

    expect(result.pending).toBe(1);
    expect(result.delivered).toBe(1);
    expect(sender.sent).toHaveLength(1);
    expect(Store.load(dir).pendingOwnerComments()).toHaveLength(0);
    expect(Store.load(dir).commentById(comment.id)!.delivered_at).not.toBeNull();
  });

  test("delivery is idempotent", async () => {
    const { dir } = tracker();
    writeCoordinatorHandle(dir, { thread: THREAD });
    const sender = new FakeSender();

    const { comment } = await postComment(
      dir,
      "ALP-1",
      { body: "Once only" },
      { sender },
    );
    const again = await deliverComment(dir, comment.id, { sender });

    expect(sender.sent).toHaveLength(1);
    expect(again.status).toBe("already-delivered");
    expect(again.delivered_at).toBe(comment.delivered_at);
    expect(again.delivered_to).toBe(THREAD);
  });

  test("the handle file is local state and can be cleared", () => {
    const { dir } = tracker();
    expect(readCoordinatorHandle(dir)).toBeNull();
    writeCoordinatorHandle(dir, {
      thread: THREAD,
      title: "Coordinate Cross-Repo Work",
    });
    expect(readCoordinatorHandle(dir)!.thread_id).toBe(THREAD);
    expect(clearCoordinatorHandle(dir)).toBe(true);
    expect(readCoordinatorHandle(dir)).toBeNull();
    expect(clearCoordinatorHandle(dir)).toBe(false);
  });

  test("the real sender says t3 is unavailable instead of throwing", async () => {
    const sender = createT3Sender(null);
    expect((await sender.live(THREAD)).live).toBe(false);
    await expect(sender.send(THREAD, "hello")).rejects.toThrow("t3 not found");
  });
});

describe("task hand-off notices", () => {
  const WORKER = "f898a5f9-0000-4000-8000-000000000000";

  test("a worker report that is blocked or needs a decision wakes the coordinator", async () => {
    const { dir } = tracker();
    writeCoordinatorHandle(dir, { thread: THREAD });
    const sender = new FakeSender();

    const { delivery, handoff } = await postComment(
      dir,
      "ALP-1",
      {
        body: "Task: ALP-1\nOutcome: needs decision\nNext: owner picks a device",
        kind: "agent",
        author: "ALP-1 worker (deepseek)",
      },
      { sender, selfThread: WORKER },
    );

    expect(delivery.status).toBe("gated");
    expect(handoff).toEqual({ to: THREAD });
    expect(sender.sent).toEqual([
      {
        thread: THREAD,
        message:
          expect.stringMatching(
            /^\[home-tasks\] ALP-1 reported "Outcome: needs decision" \(ALP-1 worker \(deepseek\)\) at \d{4}-\d\d-\d\d \d\d:\d\d UTC\.\nRead the report: home-tasks show ALP-1$/,
          ),
      },
    ]);
  });

  test("an agent @coordinator mention hands off its public comment once", async () => {
    const { dir } = tracker();
    writeCoordinatorHandle(dir, { thread: THREAD });
    const sender = new FakeSender();
    const first = await postComment(
      dir,
      "ALP-1",
      { body: "Ready", kind: "agent" },
      { sender, selfThread: WORKER },
    );
    const store = Store.load(dir);
    store.db
      .prepare("UPDATE comments SET created_at = ? WHERE id = ?")
      .run("2000-01-01T00:00:00.000Z", first.comment.id);
    store.save();
    const secret = "BODY MUST STAY ON THE TASK";

    const { delivery, handoff } = await postComment(
      dir,
      "ALP-1",
      {
        body: `@coordinator review #1 ${secret}`,
        kind: "agent",
        author: "ALP-1 worker",
      },
      { sender, selfThread: WORKER },
    );

    expect(delivery.status).toBe("gated");
    expect(handoff).toEqual({ to: THREAD });
    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0]!.message).toContain("ALP-1 comment #2 mentioned @coordinator");
    expect(sender.sent[0]!.message).toContain("Read the report: home-tasks show ALP-1");
    expect(sender.sent[0]!.message).not.toContain(secret);
  });

  test("an owner @coordinator comment uses owner delivery only", async () => {
    const { dir } = tracker();
    writeCoordinatorHandle(dir, { thread: THREAD });
    const sender = new FakeSender();

    const { delivery, handoff } = await postComment(
      dir,
      "ALP-1",
      { body: "@coordinator owner words", kind: "user" },
      { sender, selfThread: WORKER },
    );

    expect(delivery.status).toBe("delivered");
    expect(handoff).toBeUndefined();
    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0]!.message).toContain("Owner comment on ALP-1");
    expect(sender.sent[0]!.message).not.toContain("mentioned @coordinator");
  });

  test("an Outcome takes precedence over a simultaneous coordinator mention", async () => {
    const { dir } = tracker();
    writeCoordinatorHandle(dir, { thread: THREAD });
    const sender = new FakeSender();

    const { handoff } = await postComment(
      dir,
      "ALP-1",
      { body: "Outcome: blocked\n@coordinator", kind: "agent" },
      { sender, selfThread: WORKER },
    );

    expect(handoff).toEqual({ to: THREAD });
    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0]!.message).toContain('reported "Outcome: blocked"');
    expect(sender.sent[0]!.message).not.toContain("mentioned @coordinator");
  });

  test("a failed coordinator mention uses the existing durable hand-off queue", async () => {
    const { dir } = tracker();
    writeCoordinatorHandle(dir, { thread: THREAD });
    const sender = new FakeSender();
    sender.sendError = "offline";

    const { handoff } = await postComment(
      dir,
      "ALP-1",
      { body: "@coordinator please decide", kind: "agent" },
      { sender, selfThread: WORKER },
    );

    expect(handoff).toMatchObject({ queued: true });
    const pending = Store.load(dir).pendingHandoffNotices();
    expect(pending).toHaveLength(1);
    expect(pending[0]!.event).toBe("comment #1 mentioned @coordinator");
    expect(pending[0]!.message).not.toContain("please decide");
  });

  test("a done report and ordinary agent comments send nothing", async () => {
    const { dir } = tracker();
    writeCoordinatorHandle(dir, { thread: THREAD });
    const sender = new FakeSender();
    for (const body of ["Task: ALP-1\nOutcome: done", "Started; 3 of 5 units written."]) {
      const { handoff } = await postComment(
        dir,
        "ALP-1",
        { body, kind: "agent" },
        { sender, selfThread: WORKER },
      );
      expect(handoff).toBeUndefined();
    }
    expect(sender.sent).toHaveLength(0);
  });

  test("the outcome line is read from the report shape only", () => {
    expect(stoppedOutcome("Outcome: blocked")).toBe("blocked");
    expect(stoppedOutcome("Task: X\n  outcome: Needs decision (D1)")).toBe("needs decision");
    expect(stoppedOutcome("Outcome: blocked \u2014 no device attached")).toBe("blocked");
    expect(stoppedOutcome("Outcome: blocked: needs the drive")).toBe("blocked");
    expect(stoppedOutcome("Outcome: done")).toBeNull();
    expect(stoppedOutcome("The outcome: blocked by nothing")).toBeNull();
    expect(stoppedOutcome("Outcome: blocked no longer")).toBeNull();
    expect(stoppedOutcome("> Outcome: blocked")).toBeNull();
    expect(
      stoppedOutcome("Shape:\n```\nOutcome: blocked\n```\nOutcome: done"),
    ).toBeNull();
    expect(stoppedOutcome("  ```text\n  Outcome: blocked\n  ```")).toBeNull();
    expect(stoppedOutcome("~~~\nOutcome: needs decision\n~~~")).toBeNull();
    expect(stoppedOutcome("Example:\n```\nOutcome: blocked")).toBeNull();
    expect(stoppedOutcome("```\nOutcome: blocked\n```\nOutcome: blocked")).toBe("blocked");
  });

  test("every in_review update is a hand-off, including a repeat after fixes", async () => {
    const { dir } = tracker();
    writeCoordinatorHandle(dir, { thread: THREAD });
    const sender = new FakeSender();
    const deps = { sender, selfThread: WORKER };
    expect(await notifyStatusHandoff(dir, "ALP-1", "in_review", "w", deps)).toEqual({ to: THREAD });
    expect(await notifyStatusHandoff(dir, "ALP-1", "in_review", "w", deps)).toEqual({ to: THREAD });
    expect(await notifyStatusHandoff(dir, "ALP-1", "done", "w", deps)).toBeUndefined();
    expect(await notifyStatusHandoff(dir, "ALP-1", undefined, "w", deps)).toBeUndefined();
    expect(sender.sent).toHaveLength(2);
  });

  test("a failed send is stored for catch-up, never thrown", async () => {
    const { dir } = tracker();
    writeCoordinatorHandle(dir, { thread: THREAD });
    const sender = new FakeSender();
    sender.sendError = "t3 thread send exited 1";
    expect(
      await notifyStatusHandoff(dir, "ALP-1", "in_review", "w", { sender, selfThread: WORKER }),
    ).toEqual({
      note: "send failed: t3 thread send exited 1",
      queued: true,
      fallback: { thread: THREAD, message: expect.stringContaining("ALP-1 moved to in_review") },
    });

    const pending = Store.load(dir).pendingHandoffNotices();
    expect(pending).toHaveLength(1);
    expect(pending[0]!.event).toBe("moved to in_review");
    expect(pending[0]!.delivery_note).toBe("send failed: t3 thread send exited 1");
    expect(pending[0]!.message).toContain("[home-tasks] ALP-1 moved to in_review (w) at ");
  });

  test("a missing coordinator handle is not queued as a failed hand-off notice", async () => {
    const { dir } = tracker();
    const sender = new FakeSender();
    const res = await notifyStatusHandoff(dir, "ALP-1", "in_review", "w", {
      sender,
      selfThread: WORKER,
    });
    expect(res).toEqual({ note: "no coordinator handle" });
    expect(Store.load(dir).pendingHandoffNotices()).toHaveLength(0);
  });

  test("a failed notice shows on the overview before catch-up delivers it", async () => {
    const { dir } = tracker();
    writeCoordinatorHandle(dir, { thread: THREAD });
    const sender = new FakeSender();
    sender.sendError = "server unavailable";
    await notifyHandoff(dir, "ALP-1", "moved to in_review", "agent", {
      sender,
      selfThread: WORKER,
    });

    const store = Store.load(dir);
    const overview = buildOverview(
      store.listTasks({ all: true }),
      { available: false, threads: [], errors: [] },
      { handoffs: store.pendingHandoffNotices() },
    );
    expect(overview.groups.awaiting_coordinator).toHaveLength(1);
    const item = overview.groups.awaiting_coordinator[0]!;
    expect(item.task!.key).toBe("ALP-1");
    expect(item.reason).toContain("Hand-off notice awaiting dux");
    expect(item.reason).toContain("server unavailable");
    expect(item.handoff!.event).toBe("moved to in_review");
    expect(item.handoff!.author_name).toBe("agent");
    expect(item.comment).toBeUndefined();
  });

  test("catch-up delivers a stored notice at most once", async () => {
    const { dir } = tracker();
    writeCoordinatorHandle(dir, { thread: THREAD });
    const failing = new FakeSender();
    failing.sendError = "busy";
    const queued = await notifyHandoff(dir, "ALP-1", "reported \"Outcome: blocked\"", "worker", {
      sender: failing,
      selfThread: WORKER,
    });
    expect(queued).toMatchObject({ queued: true });
    expect(Store.load(dir).pendingHandoffNotices()).toHaveLength(1);

    const sender = new FakeSender();
    const first = await catchUpPendingComments(dir, { sender });
    expect(first.pending).toBe(1);
    expect(first.delivered).toBe(1);
    expect(first.results[0]!.kind).toBe("handoff");
    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0]!.message).toContain(
      '[home-tasks] ALP-1 reported "Outcome: blocked" (worker) at ',
    );

    const notice = Store.load(dir).pendingHandoffNotices();
    expect(notice).toHaveLength(0);

    const second = await catchUpPendingComments(dir, { sender });
    expect(second.pending).toBe(0);
    expect(second.delivered).toBe(0);
    expect(sender.sent).toHaveLength(1);
  });

  test("a notice that was sent leaves nothing for catch-up", async () => {
    const { dir } = tracker();
    writeCoordinatorHandle(dir, { thread: THREAD });
    const sender = new FakeSender();
    expect(
      await notifyHandoff(dir, "ALP-1", "moved to in_review", "agent", {
        sender,
        selfThread: WORKER,
      }),
    ).toEqual({ to: THREAD });
    expect(sender.sent).toHaveLength(1);
    expect(Store.load(dir).pendingHandoffNotices()).toHaveLength(0);

    const catchUp = await catchUpPendingComments(dir, { sender });
    expect(catchUp.pending).toBe(0);
    expect(sender.sent).toHaveLength(1);
  });

  test("an agent report that fails to send is stored as a hand-off notice", async () => {
    const { dir } = tracker();
    writeCoordinatorHandle(dir, { thread: THREAD });
    const sender = new FakeSender();
    sender.sendError = "t3 thread send exited 143";
    const { handoff } = await postComment(
      dir,
      "ALP-1",
      {
        body: "Task: ALP-1\nOutcome: needs decision\nNext: pick a device",
        kind: "agent",
        author: "ALP-1 worker (deepseek)",
      },
      { sender, selfThread: WORKER },
    );
    expect(handoff).toMatchObject({
      note: "send failed: t3 thread send exited 143",
      queued: true,
    });
    const pending = Store.load(dir).pendingHandoffNotices();
    expect(pending).toHaveLength(1);
    expect(pending[0]!.event).toBe('reported "Outcome: needs decision"');
    expect(pending[0]!.task_key).toBe("ALP-1");
  });

  test("the self-check reads T3CODE_THREAD_ID even when HOME_TASKS_OWNER=1", async () => {
    const { dir } = tracker();
    writeCoordinatorHandle(dir, { thread: THREAD });
    const sender = new FakeSender();
    const saved = { id: process.env.T3CODE_THREAD_ID, owner: process.env.HOME_TASKS_OWNER };
    process.env.T3CODE_THREAD_ID = THREAD;
    process.env.HOME_TASKS_OWNER = "1";
    try {
      expect(await notifyStatusHandoff(dir, "ALP-1", "in_review", "owner", { sender })).toEqual({
        note: "the coordinator made this change itself",
      });
    } finally {
      if (saved.id === undefined) delete process.env.T3CODE_THREAD_ID;
      else process.env.T3CODE_THREAD_ID = saved.id;
      if (saved.owner === undefined) delete process.env.HOME_TASKS_OWNER;
      else process.env.HOME_TASKS_OWNER = saved.owner;
    }
    expect(sender.sent).toHaveLength(0);
  });

  test("the coordinator's own status change does not wake itself", async () => {
    const { dir } = tracker();
    writeCoordinatorHandle(dir, { thread: THREAD });
    const sender = new FakeSender();
    const result = await notifyHandoff(dir, "ALP-1", "moved to in_review", "agent", {
      sender,
      selfThread: THREAD,
    });
    expect(result).toEqual({ note: "the coordinator made this change itself" });
    expect(sender.sent).toHaveLength(0);
  });

  test("with a settled coordinator the notice is kept for catch-up, while a missing handle is not queued", async () => {
    const { dir } = tracker();
    const sender = new FakeSender();
    expect(
      await notifyHandoff(dir, "ALP-1", "moved to in_review", "agent", { sender, selfThread: WORKER }),
    ).toEqual({ note: "no coordinator handle" });

    writeCoordinatorHandle(dir, { thread: THREAD });
    sender.liveResult = { live: false, reason: "coordinator thread is settled" };
    expect(
      await notifyHandoff(dir, "ALP-1", "moved to in_review", "agent", { sender, selfThread: WORKER }),
    ).toEqual({
      note: "coordinator thread is settled",
      queued: true,
      fallback: { thread: THREAD, message: expect.stringContaining("ALP-1 moved to in_review") },
    });
    expect(sender.sent).toHaveLength(0);
    expect(Store.load(dir).pendingHandoffNotices()).toHaveLength(1);
  });
});

describe("the real t3 sender retries once", () => {
  function script(dir: string, body: string): string {
    const bin = join(dir, "t3-retry");
    writeFileSync(bin, `#!/bin/sh\n${body}\n`);
    chmodSync(bin, 0o755);
    return bin;
  }

  test("a first send that fails is retried and then succeeds", async () => {
    const { dir } = tracker();
    const state = join(dir, "attempts");
    const bin = script(
      dir,
      `if [ "$2" = "send" ]; then
  n=$(cat "${state}" 2>/dev/null || echo 0)
  n=$((n + 1))
  echo "$n" > "${state}"
  if [ "$n" -eq 1 ]; then echo "timed out" >&2; exit 1; fi
  exit 0
fi
exit 1`,
    );
    await createT3Sender(bin).send(THREAD, "hello");
    expect(readFileSync(state, "utf8").trim()).toBe("2");
  });

  test("a send that fails twice is reported as one retried failure", async () => {
    const { dir } = tracker();
    const bin = script(dir, `echo "busy" >&2\nexit 1`);
    await expect(createT3Sender(bin).send(THREAD, "hello")).rejects.toThrow(
      "busy (retried once)",
    );
  });
});

describe("the CLI hands off through a real t3 call", () => {
  // A stand-in `t3`: answers `thread show` as live and records each send.
  function fakeT3(dir: string): { bin: string; log: string } {
    const log = join(dir, "t3.log");
    const bin = join(dir, "t3");
    writeFileSync(
      bin,
      `#!/bin/sh
if [ "$2" = "show" ]; then echo '{"thread":{"settled":false,"archived":false}}'; exit 0; fi
if [ "$2" = "send" ]; then printf '%s\\t%s\\n' "$3" "$4" | tr '\\n' ' ' >> "${log}"; echo >> "${log}"; exit 0; fi
exit 1
`,
    );
    chmodSync(bin, 0o755);
    return { bin, log };
  }

  function cli(dir: string, t3: string, args: string[], thread = "worker-thread-0001") {
    const result = Bun.spawnSync(
      ["bun", join(import.meta.dir, "cli.ts"), ...args],
      {
        env: {
          PATH: process.env.PATH ?? "",
          HOME: process.env.HOME ?? "",
          HOME_TASKS_DATA: dir,
          HOME_TASKS_T3: t3,
          T3CODE_THREAD_ID: thread,
          AI_AGENT: "probe",
        },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    return { code: result.exitCode, out: result.stdout.toString() + result.stderr.toString() };
  }

  test("two in_review updates send two notices; other updates send none", () => {
    const { dir, store } = tracker();
    writeCoordinatorHandle(dir, { thread: THREAD });
    const { bin, log } = fakeT3(dir);

    // Guard: in_review requires a Contract comment.
    store.addComment("ALP-1", {
      body: "Contract: scope, done predicate, rigor: low, files: a.ts, verify: bun test, branch: x",
      kind: "agent",
      author: "praefectus",
    });
    store.save();

    expect(cli(dir, bin, ["update", "ALP-1", "--status", "in_review"]).out).toContain(
      "status=in_review priority=none (coordinator notified)",
    );
    expect(cli(dir, bin, ["update", "ALP-1", "--status", "in_review"]).out).toContain(
      "(coordinator notified)",
    );
    expect(cli(dir, bin, ["update", "ALP-1", "--priority", "low"]).out).not.toContain("notified");
    expect(Store.load(dir).showTask("ALP-1").status).toBe("in_review");

    const sends = readFileSync(log, "utf8").trim().split("\n");
    expect(sends).toHaveLength(2);
    for (const line of sends) {
      expect(line).toContain(THREAD);
      expect(line).toContain("[home-tasks] ALP-1 moved to in_review (agent (probe worker-t)) at ");
    }
  });

  test("the coordinator's own shell and a blocked report behave as documented", () => {
    const { dir, store } = tracker();
    writeCoordinatorHandle(dir, { thread: THREAD });
    const { bin, log } = fakeT3(dir);

    // Guard: in_review requires a Contract comment.
    store.addComment("ALP-1", {
      body: "Contract: scope, done predicate, rigor: low, files: a.ts, verify: bun test, branch: x",
      kind: "agent",
      author: "praefectus",
    });
    store.save();

    expect(cli(dir, bin, ["update", "ALP-1", "--status", "in_review"], THREAD).out).toContain(
      "(coordinator not notified: the coordinator made this change itself)",
    );
    const report = cli(dir, bin, [
      "comment", "ALP-1", "--kind", "agent", "--body", "Task: ALP-1\nOutcome: blocked (no drive)",
    ]);
    expect(report.code).toBe(0);
    expect(report.out).toContain("Comment added to ALP-1 (coordinator notified)");
    const sends = readFileSync(log, "utf8").trim().split("\n");
    expect(sends).toHaveLength(1);
    expect(sends[0]).toContain('ALP-1 reported "Outcome: blocked"');
  });
});
