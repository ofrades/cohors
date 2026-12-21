import { describe, expect, test } from "bun:test";

import { DEFAULT_CONFIG, type CohorsConfig } from "./config";
import {
  matchesPreference,
  resolveModels,
  resolveOne,
  type CapabilitiesSnapshot,
} from "./resolver";

const snapshot: CapabilitiesSnapshot = {
  models: [
    { instanceId: "mistral-sub", model: "mistral-5-0-flash" },
    { instanceId: "mistral-sub", model: "deepseek-v4-1-flash" },
    { instanceId: "mistral-sub", model: "glm-5-3-flash" },
    { instanceId: "claude-sub", model: "haiku-5-5" },
    { instanceId: "claude-sub", model: "opus-5-5" },
    { instanceId: "antigravity", model: "gemini-4-neon" },
    { instanceId: "codex-sub", model: "gpt-6-3-astra" },
    { instanceId: "pi", model: "helium" },
  ],
};

function configWith(routing: Partial<CohorsConfig["routing"]>): CohorsConfig {
  return {
    ...DEFAULT_CONFIG,
    routing: { ...DEFAULT_CONFIG.routing, ...routing },
  };
}

describe("matchesPreference", () => {
  test("matches case-insensitive substring against instanceId/model", () => {
    const entry = { instanceId: "mistral-sub", model: "mistral-5-0-flash" };
    expect(matchesPreference(entry, "mistral")).toBe(true);
    expect(matchesPreference(entry, "MISTRAL-5")).toBe(true);
    expect(matchesPreference(entry, "flash")).toBe(true);
    expect(matchesPreference(entry, "opus")).toBe(false);
  });

  test("matches against instanceId too", () => {
    const entry = { instanceId: "antigravity", model: "gemini-4-neon" };
    expect(matchesPreference(entry, "antigravity")).toBe(true);
    expect(matchesPreference(entry, "neon")).toBe(true);
  });
});

describe("resolveOne", () => {
  test("empty preferences resolve to null", () => {
    expect(resolveOne([], snapshot)).toBeNull();
  });

  test("first matching preference wins", () => {
    const result = resolveOne(["opus", "mistral"], snapshot);
    expect(result).toEqual({ instanceId: "claude-sub", model: "opus-5-5" });
  });

  test("falls through to next preference when first has no match", () => {
    const result = resolveOne(["nonexistent", "deepseek"], snapshot);
    expect(result).toEqual({ instanceId: "mistral-sub", model: "deepseek-v4-1-flash" });
  });

  test("returns null when nothing matches", () => {
    expect(resolveOne(["nonexistent"], snapshot)).toBeNull();
  });

  test("exclude skips the exact instanceId+model", () => {
    const author = { instanceId: "mistral-sub", model: "mistral-5-0-flash" };
    const result = resolveOne(["mistral"], snapshot, author);
    // First "mistral" match is the author's model — skipped, next wins.
    expect(result).toEqual({ instanceId: "mistral-sub", model: "deepseek-v4-1-flash" });
  });

  test("exclude allows same provider, different model", () => {
    const author = { instanceId: "mistral-sub", model: "mistral-5-0-flash" };
    const result = resolveOne(["deepseek"], snapshot, author);
    expect(result).toEqual({ instanceId: "mistral-sub", model: "deepseek-v4-1-flash" });
  });
});

describe("resolveModels", () => {
  test("empty preferences resolve everything to null", () => {
    const result = resolveModels(configWith({}), snapshot);
    expect(result.praefectus).toBeNull();
    expect(result.quaesitor).toBeNull();
    expect(result.provocator).toBeNull();
    expect(result.warnings).toHaveLength(0);
  });

  test("resolves each role from its own list", () => {
    const result = resolveModels(
      configWith({
        workers: ["mistral-5"],
        reviewers: ["deepseek"],
        coordination: ["neon"],
      }),
      snapshot,
    );
    expect(result.praefectus).toEqual({ instanceId: "antigravity", model: "gemini-4-neon" });
    expect(result.quaesitor).toEqual({ instanceId: "mistral-sub", model: "deepseek-v4-1-flash" });
  });

  test("reviewer differs from author model, same provider allowed", () => {
    const result = resolveModels(
      configWith({
        reviewers: ["mistral"],
        coordination: ["mistral-5"],
      }),
      snapshot,
    );
    expect(result.praefectus).toEqual({ instanceId: "mistral-sub", model: "mistral-5-0-flash" });
    // Reviewer list "mistral" first matches the author's model — excluded,
    // so the next mistral-sub model wins. Same provider, different model.
    expect(result.quaesitor).toEqual({ instanceId: "mistral-sub", model: "deepseek-v4-1-flash" });
    expect(result.quaesitor!.model).not.toBe(result.praefectus!.model);
  });

  test("provocator differs from both author and quaesitor when possible", () => {
    const result = resolveModels(
      configWith({
        reviewers: ["mistral"],
        coordination: ["mistral-5"],
      }),
      snapshot,
    );
    // quaesitor gets deepseek (first non-author mistral match),
    // provocator should get glm (next distinct).
    expect(result.provocator).toEqual({ instanceId: "mistral-sub", model: "glm-5-3-flash" });
  });

  test("warns when coordination preference matches nothing", () => {
    const result = resolveModels(
      configWith({ coordination: ["nonexistent"] }),
      snapshot,
    );
    expect(result.praefectus).toBeNull();
    expect(result.warnings.some((w) => w.includes("coordination"))).toBe(true);
  });

  test("warns when reviewer can only match the author's model", () => {
    const singleModelSnapshot: CapabilitiesSnapshot = {
      models: [{ instanceId: "only", model: "solo-model" }],
    };
    const result = resolveModels(
      configWith({ reviewers: ["solo"], coordination: ["solo"] }),
      singleModelSnapshot,
    );
    expect(result.praefectus).toEqual({ instanceId: "only", model: "solo-model" });
    expect(result.quaesitor).toBeNull();
    expect(result.warnings.some((w) => w.includes("reviewers"))).toBe(true);
  });
});
