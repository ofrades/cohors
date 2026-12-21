import { describe, expect, test } from "bun:test";

import {
  buildOverview,
  parseT3Threads,
  t3SpawnEnv,
  taskKeysIn,
  type ThreadInfo,
} from "./overview";
import type { TaskStatus, TaskSummary } from "./types";

let number = 0;
function task(status: TaskStatus, extra: Partial<TaskSummary> = {}): TaskSummary {
  number += 1;
  const project = extra.project ?? "ALP";
  return {
    key: `${project}-${extra.number ?? number}`,
    id: `t${number}`,
    project,
    project_name: project,
    number: extra.number ?? number,
    title: `Task ${number}`,
    description: "",
    status,
    priority: "none",
    due_date: null,
    parent_task_id: null,
    labels: [],
    comment_count: 0,
    attachment_count: 0,
    rigor: null,
    created_at: "2026-11-01T00:00:00.000Z",
    updated_at: "2026-11-01T00:00:00.000Z",
    ...extra,
  };
}

function thread(title: string, extra: Partial<ThreadInfo> = {}): ThreadInfo {
  return {
    id: `th-${title}-${Math.random()}`,
    title,
    link: null,
    status: "completed",
    settled: false,
    snoozed: false,
    archived: false,
    updated_at: "2026-11-10T00:00:00.000Z",
    pull_requests: [],
    source: "Alpha",
    source_prefix: "ALP",
    ...extra,
  };
}

function place(tasks: TaskSummary[], threads: ThreadInfo[], available = true) {
  const overview = buildOverview(tasks, { available, threads, errors: [] });
  const where = new Map<string, string>();
  for (const [group, items] of Object.entries(overview.groups)) {
    for (const item of items) {
      where.set(item.task?.key ?? item.threads[0]!.title, `${group}: ${item.reason}`);
    }
  }
  return where;
}

describe("taskKeysIn", () => {
  test("finds keys anywhere in a thread title", () => {
    expect(taskKeysIn("ALP-53 Literature tranche 5")).toEqual(["ALP-53"]);
    expect(taskKeysIn("Review ALP-8 and ALP-2")).toEqual(["ALP-8", "ALP-2"]);
    expect(taskKeysIn("no key here, e.g. p95-200")).toEqual([]);
  });
});

describe("buildOverview", () => {
  test("a failed thread puts its task in Waiting on you, ahead of a running one", () => {
    const t = task("in_progress", { number: 1 });
    const where = place([t], [
      thread("ALP-1 a", { status: "running" }),
      thread("ALP-1 b", { status: "failed" }),
    ]);
    expect(where.get("ALP-1")).toBe("waiting: Thread failed");
  });

  test("a running thread means Running, whatever the task status says", () => {
    const where = place([task("todo", { number: 2 })], [
      thread("ALP-2 work", { status: "running", settled: true }),
    ]);
    expect(where.get("ALP-2")).toBe("running: Agent working");
  });

  test("open PR and in_review land in Ready for review", () => {
    const where = place(
      [task("in_progress", { number: 3 }), task("in_review", { number: 4 })],
      [
        thread("ALP-3 fix", {
          pull_requests: [{ url: "u", number: 37, repository: "r", state: "open" }],
        }),
      ],
    );
    expect(where.get("ALP-3")).toBe("review: PR #37 open");
    expect(where.get("ALP-4")).toBe("review: Handed off for review");
  });

  test("a finished, unsettled thread is the owner's turn", () => {
    const where = place([task("in_progress", { number: 5 })], [thread("ALP-5 x")]);
    expect(where.get("ALP-5")).toBe("waiting: Agent finished; your turn");
  });

  test("in_progress with only settled threads is Stalled", () => {
    const where = place([task("in_progress", { number: 6 })], [
      thread("ALP-6 x", { settled: true }),
    ]);
    expect(where.get("ALP-6")).toBe("stalled: In progress, no live thread");
  });

  test("an in_progress umbrella with open children is not stalled", () => {
    const parent = task("in_progress", { number: 9, id: "parent-9" });
    const open = task("in_review", { number: 10, id: "c10", parent_task_id: "parent-9" });
    const where = place([parent, open], []);
    expect(where.has("ALP-9")).toBe(false);
    expect(where.get("ALP-10")).toBe("review: Handed off for review");

    const finished = task("done", { number: 11, id: "c11", parent_task_id: "parent-9" });
    expect(place([parent, finished], []).get("ALP-9")).toBe(
      "stalled: In progress, no live thread",
    );
  });

  test("without thread data, in_progress is not called stalled", () => {
    const where = place([task("in_progress", { number: 7 })], [], false);
    expect(where.get("ALP-7")).toBe("running: In progress (no thread data)");
  });

  test("a merged PR on an open task suggests marking it done", () => {
    const where = place([task("in_progress", { number: 8 })], [
      thread("ALP-8 x", {
        settled: true,
        pull_requests: [{ url: "u", number: 9, repository: "r", state: "merged" }],
      }),
    ]);
    expect(where.get("ALP-8")).toBe("review: PR #9 merged; mark done");
  });

  test("done tasks show only while a thread is unsettled", () => {
    const where = place(
      [task("done", { number: 10 }), task("done", { number: 11 })],
      [thread("ALP-10 x"), thread("ALP-11 x", { settled: true })],
    );
    expect(where.get("ALP-10")).toBe("waiting: Task closed; settle the thread");
    expect(where.has("ALP-11")).toBe(false);
  });

  test("snoozed and archived threads are quiet", () => {
    const where = place([task("in_progress", { number: 12 })], [
      thread("ALP-12 a", { snoozed: true, status: "failed" }),
      thread("ALP-12 b", { archived: true }),
    ]);
    expect(where.get("ALP-12")).toBe("stalled: In progress, no live thread");
  });

  test("untracked live threads appear; settled ones do not", () => {
    const where = place([], [
      thread("Kanban vs lists", { status: "running" }),
      thread("Old chat", { settled: true }),
    ]);
    expect(where.get("Kanban vs lists")).toBe("running: Agent working");
    expect(where.has("Old chat")).toBe(false);
  });

  test("todo sorts by priority; backlog is separate", () => {
    const overview = buildOverview(
      [
        task("todo", { number: 20, priority: "low" }),
        task("todo", { number: 21, priority: "urgent" }),
        task("backlog", { number: 22 }),
      ],
      { available: true, threads: [], errors: [] },
    );
    expect(overview.groups.up_next.map((item) => item.task!.key)).toEqual(["ALP-21", "ALP-20"]);
    expect(overview.groups.backlog.map((item) => item.task!.key)).toEqual(["ALP-22"]);
  });

  test("project filter drops other projects and Home-only threads", () => {
    const overview = buildOverview(
      [task("todo", { number: 30 }), task("todo", { project: "BET", number: 31 })],
      {
        available: true,
        threads: [thread("Home chat", { status: "running", source_prefix: null })],
        errors: [],
      },
      { project: "alp" },
    );
    const keys = Object.values(overview.groups).flat().map((item) => item.task?.key ?? "thread");
    expect(keys).toEqual(["ALP-30"]);
  });
});

describe("parseT3Threads", () => {
  test("reads T3 JSON and merges linked and listed PRs", () => {
    const rows = parseT3Threads(
      JSON.stringify([
        {
          threadId: "abc",
          title: "ALP-1 x",
          link: "https://app.t3.codes/threads/p/abc",
          status: "completed",
          settled: false,
          snoozed: false,
          updatedAt: "2026-11-16T00:00:00.000Z",
          pullRequests: [{ url: "https://github.com/o/r/pull/1", number: 1, state: "open" }],
          linkedPullRequest: { url: "https://github.com/o/r/pull/1", number: 1, state: "open" },
        },
      ]),
      { label: "Alpha", path: "/x", prefix: "ALP" },
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.pull_requests).toHaveLength(1);
    expect(rows[0]!.source_prefix).toBe("ALP");
  });
});

describe("t3SpawnEnv", () => {
  test("drops the linker paths an agent host exports into every shell", () => {
    const env = t3SpawnEnv({
      PATH: "/usr/bin",
      LD_LIBRARY_PATH: "/home/x/.t3/tools/mistral-vibe/_internal",
      LD_PRELOAD: "/tmp/hook.so",
      LD_AUDIT: "",
    });
    expect(env).toEqual({ PATH: "/usr/bin" });
  });

  test("keeps undefined variables out of the child environment", () => {
    expect(t3SpawnEnv({ PATH: "/usr/bin", HOME: undefined })).toEqual({ PATH: "/usr/bin" });
  });
});
