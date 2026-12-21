import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  DEFAULT_CONFIG,
  loadConfig,
  resolveBaseRef,
  resolveThreshold,
  saveConfig,
} from "./config";

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "cohors-config-test-"));
  dirs.push(dir);
  return dir;
}

function cleanup() {
  for (const dir of dirs) {
    try { rmSync(dir, { recursive: true, force: true }); } catch {}
  }
  dirs.length = 0;
}

describe("config", () => {
  test("loadConfig returns defaults when file does not exist", () => {
    const dir = tempDir();
    const config = loadConfig(dir);
    expect(config.duxRotationThreshold).toBe(5);
    expect(config.praefectusRotationThreshold).toBe(1);
    expect(config.defaultBaseRef).toBe("main");
    expect(config.boardRefreshSeconds).toBe(30);
    cleanup();
  });

  test("saveConfig writes and loadConfig reads back", () => {
    const dir = tempDir();
    saveConfig(dir, { duxRotationThreshold: 10, defaultBaseRef: "develop" });
    const config = loadConfig(dir);
    expect(config.duxRotationThreshold).toBe(10);
    expect(config.defaultBaseRef).toBe("develop");
    // Untouched fields keep defaults.
    expect(config.praefectusRotationThreshold).toBe(1);
    cleanup();
  });

  test("saveConfig merges routing partially", () => {
    const dir = tempDir();
    saveConfig(dir, {
      routing: {
        ...DEFAULT_CONFIG.routing,
        miles: { instanceId: "prov", model: "fast-model" },
      },
    });
    const config = loadConfig(dir);
    expect(config.routing.miles).toEqual({ instanceId: "prov", model: "fast-model" });
    expect(config.routing.dux).toBeUndefined(); // default preserved
    cleanup();
  });

  test("saveConfig merges with existing file values", () => {
    const dir = tempDir();
    saveConfig(dir, { duxRotationThreshold: 10 });
    saveConfig(dir, { boardRefreshSeconds: 60 });
    const config = loadConfig(dir);
    expect(config.duxRotationThreshold).toBe(10);
    expect(config.boardRefreshSeconds).toBe(60);
    cleanup();
  });

  test("loadConfig handles corrupt JSON gracefully", () => {
    const dir = tempDir();
    const path = join(dir, "config.json");
    writeFileSync(path, "not json{{{", "utf8");
    const config = loadConfig(dir);
    expect(config.duxRotationThreshold).toBe(5);
    cleanup();
  });

  test("resolveThreshold prefers env var over file value", () => {
    const config = { ...DEFAULT_CONFIG, duxRotationThreshold: 10 };
    const original = process.env.DUX_ROTATION_THRESHOLD;
    process.env.DUX_ROTATION_THRESHOLD = "20";
    expect(resolveThreshold(config, "duxRotationThreshold", "DUX_ROTATION_THRESHOLD")).toBe(20);
    if (original === undefined) delete process.env.DUX_ROTATION_THRESHOLD;
    else process.env.DUX_ROTATION_THRESHOLD = original;
  });

  test("resolveThreshold falls back to file value when env is unset", () => {
    const config = { ...DEFAULT_CONFIG, duxRotationThreshold: 10 };
    const original = process.env.DUX_ROTATION_THRESHOLD;
    delete process.env.DUX_ROTATION_THRESHOLD;
    expect(resolveThreshold(config, "duxRotationThreshold", "DUX_ROTATION_THRESHOLD")).toBe(10);
    if (original !== undefined) process.env.DUX_ROTATION_THRESHOLD = original;
  });

  test("resolveThreshold ignores invalid env values", () => {
    const config = { ...DEFAULT_CONFIG, duxRotationThreshold: 10 };
    const original = process.env.DUX_ROTATION_THRESHOLD;
    process.env.DUX_ROTATION_THRESHOLD = "abc";
    expect(resolveThreshold(config, "duxRotationThreshold", "DUX_ROTATION_THRESHOLD")).toBe(10);
    process.env.DUX_ROTATION_THRESHOLD = "-5";
    expect(resolveThreshold(config, "duxRotationThreshold", "DUX_ROTATION_THRESHOLD")).toBe(10);
    if (original === undefined) delete process.env.DUX_ROTATION_THRESHOLD;
    else process.env.DUX_ROTATION_THRESHOLD = original;
  });

  test("resolveBaseRef prefers env var", () => {
    const config = { ...DEFAULT_CONFIG, defaultBaseRef: "develop" };
    const original = process.env.DEFAULT_BASE_REF;
    process.env.DEFAULT_BASE_REF = "staging";
    expect(resolveBaseRef(config)).toBe("staging");
    if (original === undefined) delete process.env.DEFAULT_BASE_REF;
    else process.env.DEFAULT_BASE_REF = original;
  });

  test("resolveBaseRef falls back to file value", () => {
    const config = { ...DEFAULT_CONFIG, defaultBaseRef: "develop" };
    const original = process.env.DEFAULT_BASE_REF;
    delete process.env.DEFAULT_BASE_REF;
    expect(resolveBaseRef(config)).toBe("develop");
    if (original !== undefined) process.env.DEFAULT_BASE_REF = original;
  });
});
