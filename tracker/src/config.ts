/**
 * Runtime configuration for Cohors.
 *
 * Config lives in `tracker/data/config.json` (gitignored). The board UI
 * edits it via `GET/PUT /api/config`. The dux workflow reads it at startup,
 * with environment variables taking precedence over file values.
 *
 * Install-time paths (TRACKER_CLI_PATH, COS_ROOT, WORKSPACE_ROOT) stay in
 * `.env` — they are machine-specific constants set once during setup.
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * A concrete model selection for one role. Filled by onboarding (the dux
 * interview) or the Settings dropdowns — never hand-matched. `options` are
 * provider option selections as `{id: value}` (e.g. reasoning effort); the
 * valid ids and values come from the capabilities snapshot.
 */
export interface RoleModelSelection {
  instanceId: string;
  model: string;
  options?: Record<string, string | boolean>;
}

/** Roles that can carry a model selection. */
export const MODEL_ROLES = [
  "dux",
  "praefectus",
  "praefectusFallback",
  "miles",
  "explorator",
  "quaesitor",
  "provocator",
  "artifex",
] as const;
export type ModelRole = (typeof MODEL_ROLES)[number];

export interface CohorsConfig {
  /** Tasks before dux context rotation is required. */
  duxRotationThreshold: number;
  /** Tasks per praefectus thread before rotation (1 = fresh per task). */
  praefectusRotationThreshold: number;
  /** Default git ref for worktree creation. */
  defaultBaseRef: string;
  /** Board auto-refresh interval in seconds. */
  boardRefreshSeconds: number;
  /**
   * Model routing: concrete per-role selections. Starts empty — the first
   * dux onboarding interview fills it (see cos/routing/policy.md). A role
   * without a selection uses the T3 Code default model.
   *
   * Reviewer independence: quaesitor/provocator should not share the
   * author's exact instanceId+model. Enforced as a warning at payload
   * build time and in the Settings UI.
   */
  routing: Partial<Record<ModelRole, RoleModelSelection>>;
}

export const DEFAULT_CONFIG: CohorsConfig = {
  duxRotationThreshold: 5,
  praefectusRotationThreshold: 1,
  defaultBaseRef: "main",
  boardRefreshSeconds: 30,
  routing: {},
};

const CONFIG_FILENAME = "config.json";

function configPath(dataDir: string): string {
  return join(dataDir, CONFIG_FILENAME);
}

/** Read config from disk, merging with defaults for any missing keys. */
export function loadConfig(dataDir: string): CohorsConfig {
  const path = configPath(dataDir);
  if (!existsSync(path)) return { ...DEFAULT_CONFIG };
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<CohorsConfig>;
    return {
      ...DEFAULT_CONFIG,
      ...raw,
      routing: { ...DEFAULT_CONFIG.routing, ...(raw.routing ?? {}) },
    };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

/** Write config to disk. Returns the saved config. */
export function saveConfig(dataDir: string, config: Partial<CohorsConfig>): CohorsConfig {
  const current = loadConfig(dataDir);
  const merged: CohorsConfig = {
    ...current,
    ...config,
    routing: { ...current.routing, ...(config.routing ?? {}) },
  };
  writeFileSync(configPath(dataDir), JSON.stringify(merged, null, 2) + "\n", "utf8");
  return merged;
}

/**
 * Resolve a numeric config value with env var override.
 * Env vars take precedence: DUX_ROTATION_THRESHOLD, PRAEFECTUS_ROTATION_THRESHOLD.
 */
export function resolveThreshold(
  config: CohorsConfig,
  key: "duxRotationThreshold" | "praefectusRotationThreshold",
  envVar: string,
): number {
  const env = process.env[envVar];
  if (env !== undefined) {
    const parsed = Number(env);
    if (!Number.isNaN(parsed) && parsed > 0) return parsed;
  }
  return config[key];
}

/** Resolve the default base ref with env var override. */
export function resolveBaseRef(config: CohorsConfig): string {
  return process.env.DEFAULT_BASE_REF ?? config.defaultBaseRef;
}
