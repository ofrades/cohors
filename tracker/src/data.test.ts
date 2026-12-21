import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Store } from "./data";

const dirs: string[] = [];

function tracker(): { dir: string; store: Store } {
  const dir = mkdtempSync(join(tmpdir(), "home-tasks-rigor-"));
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

describe("rigor extraction from task comments", () => {
  test("returns null when no Spec or Contract comment exists", () => {
    const { store } = tracker();
    const task = store.listTasks()[0]!;
    expect(task.rigor).toBeNull();
  });

  test("extracts rigor: low from a Spec comment", () => {
    const { store } = tracker();
    const task = store.listTasks()[0]!;
    store.addComment(task.key, {
      body: "Spec: fix the login button, done predicate: `bun test` passes, rigor: low, constraints: none",
      kind: "agent",
      author: "dux",
    });
    store.save();
    const updated = Store.load(store.dir).listTasks()[0]!;
    expect(updated.rigor).toBe("low");
  });

  test("extracts rigor: medium from a Contract comment", () => {
    const { store } = tracker();
    const task = store.listTasks()[0]!;
    store.addComment(task.key, {
      body: "Contract: add auth, done predicate: POST /login returns 200, rigor: medium, files: src/auth.ts, verify: bun test, branch: feat/auth",
      kind: "agent",
      author: "praefectus",
    });
    store.save();
    const updated = Store.load(store.dir).listTasks()[0]!;
    expect(updated.rigor).toBe("medium");
  });

  test("extracts rigor: high from a Spec comment", () => {
    const { store } = tracker();
    const task = store.listTasks()[0]!;
    store.addComment(task.key, {
      body: "Spec: migrate database, done predicate: all 42 migrations pass on fresh install, rigor: high, constraints: no downtime",
      kind: "agent",
      author: "dux",
    });
    store.save();
    const updated = Store.load(store.dir).listTasks()[0]!;
    expect(updated.rigor).toBe("high");
  });

  test("uses the most recent Spec/Contract comment when multiple exist", () => {
    const { store } = tracker();
    const task = store.listTasks()[0]!;
    store.addComment(task.key, {
      body: "Spec: initial scope, rigor: low, done predicate: tests pass",
      kind: "agent",
      author: "dux",
    });
    store.save();
    // Second comment supersedes the first.
    store.addComment(task.key, {
      body: "Contract: refined scope, rigor: high, done predicate: all migrations pass, files: a.ts, verify: bun test, branch: x",
      kind: "agent",
      author: "praefectus",
    });
    store.save();
    const updated = Store.load(store.dir).listTasks()[0]!;
    expect(updated.rigor).toBe("high");
  });

  test("returns null when Spec comment has no rigor field", () => {
    const { store } = tracker();
    const task = store.listTasks()[0]!;
    store.addComment(task.key, {
      body: "Spec: fix the bug, done predicate: tests pass, constraints: none",
      kind: "agent",
      author: "dux",
    });
    store.save();
    const updated = Store.load(store.dir).listTasks()[0]!;
    expect(updated.rigor).toBeNull();
  });

  test("returns null when rigor value is invalid", () => {
    const { store } = tracker();
    const task = store.listTasks()[0]!;
    store.addComment(task.key, {
      body: "Spec: fix the bug, rigor: extreme, done predicate: tests pass",
      kind: "agent",
      author: "dux",
    });
    store.save();
    const updated = Store.load(store.dir).listTasks()[0]!;
    expect(updated.rigor).toBeNull();
  });

  test("case-insensitive rigor extraction", () => {
    const { store } = tracker();
    const task = store.listTasks()[0]!;
    store.addComment(task.key, {
      body: "Spec: fix the bug, RIGOR: Medium, done predicate: tests pass",
      kind: "agent",
      author: "dux",
    });
    store.save();
    const updated = Store.load(store.dir).listTasks()[0]!;
    expect(updated.rigor).toBe("medium");
  });

  test("ignores non-Spec/Contract comments for rigor extraction", () => {
    const { store } = tracker();
    const task = store.listTasks()[0]!;
    store.addComment(task.key, {
      body: "Just a regular comment mentioning rigor: high but not a spec",
      kind: "agent",
      author: "miles",
    });
    store.save();
    const updated = Store.load(store.dir).listTasks()[0]!;
    expect(updated.rigor).toBeNull();
  });
});
