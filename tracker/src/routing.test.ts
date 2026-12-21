import { describe, expect, test } from "bun:test";

import { DEFAULT_CONFIG, type CohorsConfig } from "./config";
import {
  buildDelegateTarget,
  buildWorkflowModels,
  parseSnapshot,
  sameModel,
} from "./routing";

function configWith(
  routing: CohorsConfig["routing"],
): CohorsConfig {
  return { ...DEFAULT_CONFIG, routing };
}

describe("sameModel", () => {
  test("same instanceId+model is the same model", () => {
    const a = { instanceId: "p", model: "m" };
    expect(sameModel(a, { instanceId: "p", model: "m" })).toBe(true);
    expect(sameModel(a, { instanceId: "p", model: "other" })).toBe(false);
    expect(sameModel(a, { instanceId: "other", model: "m" })).toBe(false);
    expect(sameModel(a, undefined)).toBe(false);
    expect(sameModel(undefined, undefined)).toBe(false);
  });
});

describe("buildWorkflowModels", () => {
  test("empty routing produces empty models and no warnings", () => {
    const result = buildWorkflowModels(configWith({}));
    expect(result.models).toEqual({});
    expect(result.warnings).toHaveLength(0);
  });

  test("converts Record options to the workflow array shape", () => {
    const result = buildWorkflowModels(
      configWith({
        praefectus: {
          instanceId: "antigravity",
          model: "gemini-4-neon",
          options: { effort: "high", fastMode: false },
        },
      }),
    );
    expect(result.models.praefectus).toEqual({
      providerInstanceId: "antigravity",
      model: "gemini-4-neon",
      options: [
        { id: "effort", value: "high" },
        { id: "fastMode", value: false },
      ],
    });
  });

  test("omits options when empty", () => {
    const result = buildWorkflowModels(
      configWith({ quaesitor: { instanceId: "p", model: "m", options: {} } }),
    );
    expect(result.models.quaesitor).toEqual({ providerInstanceId: "p", model: "m" });
  });

  test("warns when a reviewer shares the author's exact model", () => {
    const author = { instanceId: "p", model: "m" };
    const result = buildWorkflowModels(
      configWith({ praefectus: author, quaesitor: { ...author } }),
    );
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain("quaesitor");
    expect(result.warnings[0]).toContain("not independent");
  });

  test("same provider, different model is fine (no warning)", () => {
    const result = buildWorkflowModels(
      configWith({
        praefectus: { instanceId: "p", model: "m1" },
        quaesitor: { instanceId: "p", model: "m2" },
        provocator: { instanceId: "p", model: "m3" },
      }),
    );
    expect(result.warnings).toHaveLength(0);
  });

  test("roles without selections are omitted", () => {
    const result = buildWorkflowModels(
      configWith({ provocator: { instanceId: "p", model: "m" } }),
    );
    expect(result.models.praefectus).toBeUndefined();
    expect(result.models.quaesitor).toBeUndefined();
    expect(result.models.provocator).toEqual({ providerInstanceId: "p", model: "m" });
  });
});

describe("buildDelegateTarget", () => {
  test("returns undefined when the role has no selection", () => {
    expect(buildDelegateTarget(configWith({}), "miles")).toBeUndefined();
  });

  test("builds the delegate_task target shape (options as Record)", () => {
    const target = buildDelegateTarget(
      configWith({
        artifex: {
          instanceId: "prov",
          model: "creative-model",
          options: { effort: "high" },
        },
      }),
      "artifex",
    );
    expect(target).toEqual({
      providerInstanceId: "prov",
      model: "creative-model",
      options: { effort: "high" },
    });
  });

  test("omits empty options", () => {
    const target = buildDelegateTarget(
      configWith({ miles: { instanceId: "p", model: "m" } }),
      "miles",
    );
    expect(target).toEqual({ providerInstanceId: "p", model: "m" });
  });
});

describe("parseSnapshot", () => {
  test("accepts the orchestrator_capabilities providers shape", () => {
    const snapshot = parseSnapshot({
      savedAt: "2026-12-21T12:00:00Z",
      providers: [
        {
          providerInstanceId: "p",
          displayName: "Provider",
          models: [
            {
              id: "m",
              options: [{ id: "effort", values: ["low", "high"], default: "low" }],
            },
          ],
        },
      ],
    });
    expect(snapshot.providers).toHaveLength(1);
    expect(snapshot.providers[0]!.models[0]!.options![0]!.id).toBe("effort");
  });

  test("rejects invalid shapes", () => {
    expect(() => parseSnapshot(null)).toThrow();
    expect(() => parseSnapshot({})).toThrow();
    expect(() => parseSnapshot({ providers: "nope" })).toThrow();
  });
});
