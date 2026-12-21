import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Store } from "./data";
import { formatShow } from "./format";
import { mentionsCoordinator, projectComments } from "./task-feed";
import type { CommentRow } from "./types";

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "home-tasks-feed-"));
  dirs.push(dir);
  return dir;
}

function storedComments(dir: string): {
  id: string;
  created_at: string;
  seq?: number;
  citations?: unknown;
}[] {
  return readFileSync(join(dir, "tracker.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map(
      (line) =>
        JSON.parse(line) as {
          type: string;
          id: string;
          created_at: string;
          seq?: number;
          citations?: unknown;
        },
    )
    .filter((row) => row.type === "comment");
}

function comment(id: string, createdAt: string, body: string): CommentRow {
  return {
    id,
    task_id: "task",
    kind: "agent",
    author_name: "worker",
    preset_name: null,
    thread_id: null,
    body,
    notified_count: 0,
    created_at: createdAt,
    delivered_at: null,
    delivered_to: null,
    delivery_note: null,
  };
}

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("comment sequence projection", () => {
  test("uses the tracker's stable created_at/id order and cites only existing posts", () => {
    const first = comment("a", "2026-01-01T00:00:00.000Z", "first");
    const second = comment("c", "2026-01-01T00:00:00.000Z", "second #1");
    const third = comment("b", "2026-01-02T00:00:00.000Z", "third #1 #99 #0");

    const projected = projectComments([third, second, first]);

    expect(projected.map((item) => item.id)).toEqual(["a", "c", "b"]);
    expect(projected.map((item) => item.seq)).toEqual([1, 2, 3]);
    expect(projected[1]!.citations).toEqual([{ start: 7, end: 9, seq: 1 }]);
    expect(projected[2]!.citations).toEqual([{ start: 6, end: 8, seq: 1 }]);
  });

  test("stored sequences survive reordering and mixed legacy rows stay unique", () => {
    const first = comment("a", "2026-01-03T00:00:00.000Z", "first");
    first.seq = 2;
    const legacy = comment("b", "2026-01-01T00:00:00.000Z", "legacy");
    const third = comment("c", "2026-01-02T00:00:00.000Z", "third #2");
    third.seq = 1;

    const projected = projectComments([first, legacy, third]);

    expect(projected.map((item) => item.id)).toEqual(["c", "a", "b"]);
    expect(projected.map((item) => item.seq)).toEqual([1, 2, 3]);
    expect(projected[0]!.citations.map((item) => item.seq)).toEqual([2]);
  });

  test("duplicate stored sequences are rejected", () => {
    const first = comment("a", "2026-01-01T00:00:00.000Z", "first");
    const second = comment("b", "2026-01-02T00:00:00.000Z", "second");
    first.seq = 1;
    second.seq = 1;
    expect(() => projectComments([first, second])).toThrow("Duplicate comment sequence 1");
  });

  test("a citation becomes resolvable when its target exists", () => {
    const first = comment("a", "2026-01-01T00:00:00.000Z", "ready");
    const second = comment("b", "2026-01-02T00:00:00.000Z", "check #1 and #3");
    const third = comment("c", "2026-01-03T00:00:00.000Z", "done");

    expect(projectComments([first, second])[1]!.citations.map((item) => item.seq)).toEqual([1]);
    expect(
      projectComments([first, second, third])[1]!.citations.map((item) => item.seq),
    ).toEqual([1, 3]);
  });

  test("citation offsets address UTF-16 source text", () => {
    const [projected] = projectComments([
      comment("a", "2026-01-01T00:00:00.000Z", "📌 #1"),
    ]);
    expect(projected!.citations).toEqual([{ start: 3, end: 5, seq: 1 }]);
    expect("📌 #1".slice(3, 5)).toBe("#1");
  });

  test("showTask and formatShow share stored sequences and derived citations", () => {
    const dir = tempDir();
    const store = Store.load(dir);
    store.createProject({ name: "Alpha", prefix: "ALP" });
    store.createTask({ project: "ALP", title: "Public discussion" });
    const first = store.addComment("ALP-1", { body: "Ready", kind: "agent" });
    const second = store.addComment("ALP-1", {
      body: "Please review #1",
      kind: "agent",
    });
    store.db
      .prepare("UPDATE comments SET created_at = ? WHERE id = ?")
      .run("2026-01-01T00:00:00.000Z", first.id);
    store.db
      .prepare("UPDATE comments SET created_at = ? WHERE id = ?")
      .run("2026-01-02T00:00:00.000Z", second.id);
    store.save();

    const shown = Store.load(dir).showTask("ALP-1");
    expect(shown.comments.map((item) => item.seq)).toEqual([1, 2]);
    expect(shown.comments[1]!.citations.map((item) => item.seq)).toEqual([1]);
    expect(store.commentSequence(second.id)).toBe(2);
    expect(formatShow(shown)).toContain("#1 [2026-01-01 00:00]");
    expect(formatShow(shown)).toContain("#2 [2026-01-02 00:00]");
    expect(storedComments(dir).map((row) => row.seq)).toEqual([1, 2]);
    expect(storedComments(dir).every((row) => row.citations === undefined)).toBe(true);
  });

  test("the next comment backfills only its task and keeps citations stable", () => {
    const dir = tempDir();
    let store = Store.load(dir);
    store.createProject({ name: "Alpha", prefix: "ALP" });
    store.createTask({ project: "ALP", title: "Legacy discussion" });
    store.createTask({ project: "ALP", title: "Untouched discussion" });
    const first = store.addComment("ALP-1", { body: "Ready", kind: "agent" });
    const second = store.addComment("ALP-1", { body: "Review #1", kind: "agent" });
    store.addComment("ALP-2", { body: "Other task", kind: "agent" });
    store.db.prepare("UPDATE comments SET seq = NULL").run();
    store.db
      .prepare("UPDATE comments SET created_at = ? WHERE id = ?")
      .run("2026-01-01T00:00:00.000Z", first.id);
    store.db
      .prepare("UPDATE comments SET created_at = ? WHERE id = ?")
      .run("2026-01-02T00:00:00.000Z", second.id);
    store.save();
    expect(storedComments(dir).every((row) => row.seq === undefined)).toBe(true);

    store = Store.load(dir);
    expect(store.showTask("ALP-1").comments.map((item) => item.seq)).toEqual([1, 2]);
    const third = store.addComment("ALP-1", { body: "Done #1", kind: "agent" });
    store.db
      .prepare("UPDATE comments SET created_at = ? WHERE id = ?")
      .run("2026-01-03T00:00:00.000Z", third.id);
    store.save();

    const migrated = storedComments(dir);
    expect(migrated.find((row) => row.id === first.id)?.seq).toBe(1);
    expect(migrated.find((row) => row.id === second.id)?.seq).toBe(2);
    expect(migrated.find((row) => row.id === third.id)?.seq).toBe(3);
    const untouched = migrated.find(
      (row) =>
        row.id !== first.id && row.id !== second.id && row.id !== third.id,
    );
    expect(untouched?.seq).toBeUndefined();

    store.db
      .prepare("UPDATE comments SET created_at = ? WHERE id = ?")
      .run("2027-01-01T00:00:00.000Z", first.id);
    store.save();
    const shown = Store.load(dir).showTask("ALP-1");
    expect(shown.comments.map((item) => item.id)).toEqual([first.id, second.id, third.id]);
    expect(shown.comments.map((item) => item.seq)).toEqual([1, 2, 3]);
    expect(shown.comments[2]!.citations.map((item) => item.seq)).toEqual([1]);
  });
});

describe("coordinator mention boundaries", () => {
  test("matches only the coordinator doorbell", () => {
    for (const body of ["@coordinator", "please @Coordinator, review", "(@coordinator)"]) {
      expect(mentionsCoordinator(body)).toBe(true);
    }
    for (const body of [
      "mail@coordinator",
      "@coordinator-two",
      "@coordinators",
      "_@coordinator",
      "@all",
      "ordinary comment",
    ]) {
      expect(mentionsCoordinator(body)).toBe(false);
    }
  });
});
