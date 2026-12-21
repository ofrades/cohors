import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  clearOnboarding,
  pendingOnboarding,
  requestOnboarding,
} from "./onboarding";

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "cohors-onboarding-test-"));
  dirs.push(dir);
  return dir;
}

function cleanup() {
  for (const dir of dirs) {
    try { rmSync(dir, { recursive: true, force: true }); } catch {}
  }
  dirs.length = 0;
}

describe("onboarding queue", () => {
  test("empty when no queue file exists", () => {
    const dir = tempDir();
    expect(pendingOnboarding(dir)).toEqual([]);
    cleanup();
  });

  test("request appends and pending reads back", () => {
    const dir = tempDir();
    requestOnboarding(dir, { scope: "global", source: "board-settings" });
    const queue = pendingOnboarding(dir);
    expect(queue).toHaveLength(1);
    expect(queue[0]!.scope).toBe("global");
    expect(queue[0]!.source).toBe("board-settings");
    expect(queue[0]!.requestedAt).toBeTruthy();
    cleanup();
  });

  test("identical pending scope is not duplicated (debounce)", () => {
    const dir = tempDir();
    requestOnboarding(dir, { scope: "global", source: "board-settings" });
    requestOnboarding(dir, { scope: "global", source: "board-settings" });
    expect(pendingOnboarding(dir)).toHaveLength(1);
    cleanup();
  });

  test("different scopes coexist", () => {
    const dir = tempDir();
    requestOnboarding(dir, { scope: "global", source: "board-settings" });
    requestOnboarding(dir, { scope: "artifex", source: "board-settings" });
    expect(pendingOnboarding(dir)).toHaveLength(2);
    cleanup();
  });

  test("clear removes everything", () => {
    const dir = tempDir();
    requestOnboarding(dir, { scope: "global", source: "test" });
    requestOnboarding(dir, { scope: "miles", source: "test" });
    const remaining = clearOnboarding(dir);
    expect(remaining).toEqual([]);
    expect(pendingOnboarding(dir)).toEqual([]);
    cleanup();
  });

  test("clear with scope removes only that scope", () => {
    const dir = tempDir();
    requestOnboarding(dir, { scope: "global", source: "test" });
    requestOnboarding(dir, { scope: "miles", source: "test" });
    const remaining = clearOnboarding(dir, "miles");
    expect(remaining).toHaveLength(1);
    expect(remaining[0]!.scope).toBe("global");
    cleanup();
  });

  test("corrupt queue file reads as empty", () => {
    const dir = tempDir();
    writeFileSync(join(dir, "onboarding-queue.json"), "not json{{{", "utf8");
    expect(pendingOnboarding(dir)).toEqual([]);
    cleanup();
  });
});
