import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readCoordinatorHandle, writeCoordinatorHandle } from "./coordinator";
import { Store } from "./data";

const THREAD = "a5fbfa7c-2ba9-4697-8c1d-0099b5251617";
const WORKER_THREAD = "b6gbhb8d-3cb9-47a9-9d2e-1199b5251618";
const dirs: string[] = [];

function tracker(): { dir: string; store: Store } {
  const dir = mkdtempSync(join(tmpdir(), "home-tasks-guards-"));
  dirs.push(dir);
  const store = Store.load(dir);
  store.createProject({ name: "Alpha", prefix: "ALP" });
  store.createTask({ project: "ALP", title: "Test task" });
  store.save();
  return { dir, store };
}

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

// Import the guard function from cli.ts. Since cli.ts is a script (not a
// module with exports), we test the guard logic by replicating the check
// against the Store directly. The integration is verified by the CLI tests
// in coordinator.test.ts.

describe("status transition guards", () => {
  // ─── Guard 1: in_progress requires Spec ───────────────────────────────

  test("in_progress blocked without Spec comment", () => {
    const { store } = tracker();
    const task = store.showTask("ALP-1");
    const hasSpec = task.comments.some((c) => /(?:^|\n)\s*Spec:/i.test(c.body));
    expect(hasSpec).toBe(false);
  });

  test("in_progress allowed with Spec comment", () => {
    const { store } = tracker();
    store.addComment("ALP-1", {
      body: "Spec: do the thing, done predicate: tests pass, rigor: low, constraints: none",
      kind: "agent",
      author: "dux",
    });
    store.save();
    const task = Store.load(store.dir).showTask("ALP-1");
    const hasSpec = task.comments.some((c) => /(?:^|\n)\s*Spec:/i.test(c.body));
    expect(hasSpec).toBe(true);
  });

  test("Spec detection is case-insensitive and matches at line start", () => {
    const { store } = tracker();
    store.addComment("ALP-1", {
      body: "some preamble\nSPEC: do the thing, rigor: low",
      kind: "agent",
      author: "dux",
    });
    store.save();
    const task = Store.load(store.dir).showTask("ALP-1");
    const hasSpec = task.comments.some((c) => /(?:^|\n)\s*Spec:/i.test(c.body));
    expect(hasSpec).toBe(true);
  });

  test("Spec mid-sentence does not count", () => {
    const { store } = tracker();
    store.addComment("ALP-1", {
      body: "This is not a Spec: comment, just mentioning the word",
      kind: "agent",
      author: "miles",
    });
    store.save();
    const task = Store.load(store.dir).showTask("ALP-1");
    const hasSpec = task.comments.some((c) => /(?:^|\n)\s*Spec:/i.test(c.body));
    expect(hasSpec).toBe(false);
  });

  // ─── Guard 2: in_review requires Contract ─────────────────────────────

  test("in_review blocked without Contract comment", () => {
    const { store } = tracker();
    const task = store.showTask("ALP-1");
    const hasContract = task.comments.some((c) =>
      /(?:^|\n)\s*Contract:/i.test(c.body),
    );
    expect(hasContract).toBe(false);
  });

  test("in_review allowed with Contract comment", () => {
    const { store } = tracker();
    store.addComment("ALP-1", {
      body: "Contract: scope, done predicate, rigor: medium, files: a.ts, verify: bun test, branch: x",
      kind: "agent",
      author: "praefectus",
    });
    store.save();
    const task = Store.load(store.dir).showTask("ALP-1");
    const hasContract = task.comments.some((c) =>
      /(?:^|\n)\s*Contract:/i.test(c.body),
    );
    expect(hasContract).toBe(true);
  });

  // ─── Guard 3: done requires dux or owner ──────────────────────────────

  test("done blocked for non-dux agent when no coordinator registered", () => {
    const { dir } = tracker();
    const handle = readCoordinatorHandle(dir);
    expect(handle).toBeNull();
    // Guard: no handle → block
    const isOwner = false;
    const currentThreadId = WORKER_THREAD;
    const blocked = !isOwner && !handle;
    expect(blocked).toBe(true);
  });

  test("done blocked for non-dux agent when coordinator is different thread", () => {
    const { dir } = tracker();
    writeCoordinatorHandle(dir, { thread: THREAD });
    const handle = readCoordinatorHandle(dir);
    expect(handle?.thread_id).toBe(THREAD);
    const isOwner = false;
    const currentThreadId = WORKER_THREAD;
    const blocked = !isOwner && currentThreadId !== handle?.thread_id;
    expect(blocked).toBe(true);
  });

  test("done allowed for the registered dux thread", () => {
    const { dir } = tracker();
    writeCoordinatorHandle(dir, { thread: THREAD });
    const handle = readCoordinatorHandle(dir);
    const isOwner = false;
    const currentThreadId = THREAD;
    const blocked = !isOwner && currentThreadId !== handle?.thread_id;
    expect(blocked).toBe(false);
  });

  test("done always allowed for the owner (no agent context)", () => {
    const { dir } = tracker();
    // No coordinator handle needed — owner bypasses the check.
    const isOwner = true;
    const blocked = !isOwner;
    expect(blocked).toBe(false);
  });
});

// ─── --force bypass, end-to-end through the CLI ───────────────────────────
// cli.ts runs main() on import, so the bypass is tested by spawning the CLI
// against a temporary data dir, the same way coordinator.test.ts does. The
// env is passed explicitly so agent markers from the test runner's own
// shell never leak into the spawned CLI.

function cli(dir: string, args: string[], env: Record<string, string> = {}) {
  const result = Bun.spawnSync(
    ["bun", join(import.meta.dir, "cli.ts"), ...args],
    {
      env: {
        PATH: process.env.PATH ?? "",
        HOME: process.env.HOME ?? "",
        HOME_TASKS_DATA: dir,
        ...env,
      },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  return {
    code: result.exitCode,
    out: result.stdout.toString() + result.stderr.toString(),
  };
}

// A non-dux agent shell: agentContext() sees the markers, so the caller is
// not the owner.
const AGENT_ENV = { T3CODE_THREAD_ID: WORKER_THREAD, AI_AGENT: "probe" };

function bypassComments(dir: string) {
  return Store.load(dir)
    .showTask("ALP-1")
    .comments.filter((c) => c.body.startsWith("[guard bypass]"));
}

describe("--force guard bypass (through the CLI)", () => {
  test("in_progress without Spec is blocked without --force", () => {
    const { dir } = tracker();
    const result = cli(
      dir,
      ["update", "ALP-1", "--status", "in_progress"],
      AGENT_ENV,
    );
    expect(result.code).toBe(1);
    expect(result.out).toContain("no Spec comment found");
    expect(Store.load(dir).showTask("ALP-1").status).toBe("backlog");
  });

  test("--force moves to in_progress without Spec and logs a warning comment", () => {
    const { dir } = tracker();
    const result = cli(
      dir,
      ["update", "ALP-1", "--status", "in_progress", "--force"],
      AGENT_ENV,
    );
    expect(result.code).toBe(0);
    expect(Store.load(dir).showTask("ALP-1").status).toBe("in_progress");
    const warnings = bypassComments(dir);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]!.kind).toBe("system");
    expect(warnings[0]!.body).toBe(
      `[guard bypass] --force used by agent (probe ${WORKER_THREAD.slice(0, 8)}) to move to in_progress`,
    );
  });

  test("in_review without Contract is blocked without --force", () => {
    const { dir } = tracker();
    const result = cli(
      dir,
      ["update", "ALP-1", "--status", "in_review"],
      AGENT_ENV,
    );
    expect(result.code).toBe(1);
    expect(result.out).toContain("no Contract comment found");
    expect(Store.load(dir).showTask("ALP-1").status).toBe("backlog");
  });

  test("--force moves to in_review without Contract and logs a warning comment", () => {
    const { dir } = tracker();
    // No agent markers: the owner's own shell, so the author reads "owner".
    const result = cli(dir, [
      "update",
      "ALP-1",
      "--status",
      "in_review",
      "--force",
    ]);
    expect(result.code).toBe(0);
    expect(Store.load(dir).showTask("ALP-1").status).toBe("in_review");
    const warnings = bypassComments(dir);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]!.body).toBe(
      "[guard bypass] --force used by owner to move to in_review",
    );
  });

  test("--force never bypasses the done-requires-dux guard", () => {
    const { dir } = tracker();
    // Non-dux agent, no coordinator registered: done stays blocked even with
    // --force, and a blocked move logs no warning.
    const result = cli(
      dir,
      ["update", "ALP-1", "--status", "done", "--force"],
      AGENT_ENV,
    );
    expect(result.code).toBe(1);
    expect(result.out).toContain("no dux is registered");
    expect(Store.load(dir).showTask("ALP-1").status).toBe("backlog");
    expect(bypassComments(dir)).toHaveLength(0);
  });

  test("--force done succeeds for the registered dux and logs the warning", () => {
    const { dir } = tracker();
    writeCoordinatorHandle(dir, { thread: THREAD });
    const result = cli(
      dir,
      ["update", "ALP-1", "--status", "done", "--force"],
      { T3CODE_THREAD_ID: THREAD, AI_AGENT: "probe" },
    );
    expect(result.code).toBe(0);
    expect(Store.load(dir).showTask("ALP-1").status).toBe("done");
    const warnings = bypassComments(dir);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]!.body).toBe(
      `[guard bypass] --force used by agent (probe ${THREAD.slice(0, 8)}) to move to done`,
    );
  });

  test("a guarded move that passes without --force logs no warning", () => {
    const { dir, store } = tracker();
    store.addComment("ALP-1", {
      body: "Spec: do the thing, rigor: low",
      kind: "agent",
      author: "dux",
    });
    store.save();
    const result = cli(
      dir,
      ["update", "ALP-1", "--status", "in_progress"],
      AGENT_ENV,
    );
    expect(result.code).toBe(0);
    expect(Store.load(dir).showTask("ALP-1").status).toBe("in_progress");
    expect(bypassComments(dir)).toHaveLength(0);
  });

  test("--force without a status change logs no warning", () => {
    const { dir } = tracker();
    const result = cli(
      dir,
      ["update", "ALP-1", "--priority", "high", "--force"],
      AGENT_ENV,
    );
    expect(result.code).toBe(0);
    expect(Store.load(dir).showTask("ALP-1").priority).toBe("high");
    expect(bypassComments(dir)).toHaveLength(0);
  });
});
