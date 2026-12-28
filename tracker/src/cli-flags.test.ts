import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Store } from "./data";

const CLI = join(import.meta.dir, "cli.ts");
const dirs: string[] = [];

function setupTracker(): string {
  const dir = mkdtempSync(join(tmpdir(), "cohors-flags-"));
  dirs.push(dir);
  const store = Store.load(dir);
  store.createProject({ name: "App A", prefix: "PRJA" });
  store.createTask({ project: "PRJA", title: "Existing task" });
  store.save();
  return dir;
}

function runCli(dir: string, args: string[]) {
  const res = Bun.spawnSync(["bun", CLI, ...args], {
    env: { ...process.env, HOME_TASKS_DATA: dir },
  });
  return {
    code: res.exitCode,
    stdout: new TextDecoder().decode(res.stdout),
    stderr: new TextDecoder().decode(res.stderr),
  };
}

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("CLI unknown flag refusal and newer cohors commands", () => {
  test("create refuses --body with a clear error instead of dropping it", () => {
    const dir = setupTracker();
    const res = runCli(dir, [
      "create",
      "--project",
      "PRJA",
      "--title",
      "Do not lose text",
      "--body",
      "important text",
    ]);
    expect(res.code).not.toBe(0);
    expect(res.stderr).toContain("Unknown flag --body for 'create'");
    expect(res.stderr).toContain("--description");
    expect(Store.load(dir).listTasks({ all: true })).toHaveLength(1);
  });

  test("create accepts --description inline and --description-file", () => {
    const dir = setupTracker();
    const inline = runCli(dir, [
      "create",
      "--project",
      "PRJA",
      "--title",
      "Inline desc",
      "--description",
      "Kept inline text",
    ]);
    expect(inline.code).toBe(0);
    expect(Store.load(dir).showTask("PRJA-2").description).toBe("Kept inline text");

    const filePath = join(dir, "desc.txt");
    writeFileSync(filePath, "Kept file text");
    const fromFile = runCli(dir, [
      "create",
      "--project",
      "PRJA",
      "--title",
      "File desc",
      "--description-file",
      filePath,
    ]);
    expect(fromFile.code).toBe(0);
    expect(Store.load(dir).showTask("PRJA-3").description).toBe("Kept file text");
  });

  test("newer cohors commands work with their documented flags and refuse unknown ones", () => {
    const dir = setupTracker();
    expect(runCli(dir, ["resolve-models"]).code).toBe(0);
    expect(runCli(dir, ["onboarding", "pending", "--json"]).code).toBe(0);
    expect(runCli(dir, ["onboarding", "clear", "--scope", "miles"]).code).toBe(0);

    const cases: Array<[string[], string]> = [
      [["list", "--bogus"], "Unknown flag --bogus for 'list'"],
      [["update", "PRJA-1", "--body", "x"], "Unknown flag --body for 'update'"],
      [["comment", "PRJA-1", "--description", "x"], "Unknown flag --description for 'comment'"],
      [["inbox", "pull", "--nope"], "Unknown flag --nope for 'inbox pull'"],
      [["inbox", "show", "PRJA-1", "--bad"], "Unknown flag --bad for 'inbox show'"],
      [["onboarding", "pending", "--bad"], "Unknown flag --bad for 'onboarding pending'"],
      [["onboarding", "clear", "--bad"], "Unknown flag --bad for 'onboarding clear'"],
      [["resolve-models", "--bad"], "Unknown flag --bad for 'resolve-models'"],
      [["group-workflows", "--bad"], "Unknown flag --bad for 'group-workflows'"],
      [["export", "--force"], "Unknown flag --force for 'export'"],
    ];

    for (const [args, expected] of cases) {
      const res = runCli(dir, args);
      expect(res.code).not.toBe(0);
      expect(res.stderr).toContain(expected);
    }
  });
});
