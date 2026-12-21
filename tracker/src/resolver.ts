/**
 * Model resolver — maps routing preferences to concrete model selections.
 *
 * The workflow sandbox cannot discover available models, so resolution
 * happens here (CLI / dux session side) and flows into the workflow via
 * payload. See cos/routing/policy.md for the full flow.
 *
 * Matching: each preference is a case-insensitive substring matched against
 * "{instanceId}/{model}". First preference with an available match wins.
 * Within one preference, the first snapshot entry (in snapshot order) wins.
 */

import type { CohorsConfig } from "./config";

/** One entry in the capabilities snapshot (tracker/data/capabilities.json). */
export interface SnapshotModel {
  instanceId: string;
  model: string;
}

export interface CapabilitiesSnapshot {
  savedAt?: string;
  models: SnapshotModel[];
}

/** Resolved model selection, ready for the workflow payload / agent() call. */
export interface ResolvedModel {
  instanceId: string;
  model: string;
}

export interface ResolvedModels {
  /** Model for the praefectus (the author). */
  praefectus: ResolvedModel | null;
  /** Model for quaesitor — guaranteed different from praefectus when possible. */
  quaesitor: ResolvedModel | null;
  /** Model for provocator — guaranteed different from praefectus when possible. */
  provocator: ResolvedModel | null;
  /** Warnings about resolutions that could not honor preferences. */
  warnings: string[];
}

/** Does this snapshot entry match the preference substring? */
export function matchesPreference(
  entry: SnapshotModel,
  preference: string,
): boolean {
  const haystack = `${entry.instanceId}/${entry.model}`.toLowerCase();
  return haystack.includes(preference.trim().toLowerCase());
}

/**
 * Resolve one preference list against the snapshot.
 * Returns the first available match, or null when the list is empty or
 * nothing matches. When `exclude` is set, entries with that exact
 * instanceId+model are skipped (reviewer independence).
 */
export function resolveOne(
  preferences: string[],
  snapshot: CapabilitiesSnapshot,
  exclude?: ResolvedModel | null,
): ResolvedModel | null {
  for (const preference of preferences) {
    if (!preference.trim()) continue;
    for (const entry of snapshot.models) {
      if (
        exclude &&
        entry.instanceId === exclude.instanceId &&
        entry.model === exclude.model
      ) {
        continue;
      }
      if (matchesPreference(entry, preference)) {
        return { instanceId: entry.instanceId, model: entry.model };
      }
    }
  }
  return null;
}

/**
 * Resolve all workflow roles from config preferences + capabilities snapshot.
 *
 * Independence rule: quaesitor and provocator are resolved against the
 * reviewers list while excluding the praefectus's exact model. Same
 * provider instance is fine — only the model must differ. When the
 * reviewers list matches nothing except the author's model, the reviewer
 * falls back to null (T3 default) and a warning is recorded.
 */
export function resolveModels(
  config: CohorsConfig,
  snapshot: CapabilitiesSnapshot,
): ResolvedModels {
  const warnings: string[] = [];

  const praefectus = resolveOne(config.routing.coordination, snapshot);
  if (config.routing.coordination.length > 0 && !praefectus) {
    warnings.push(
      "coordination: no preference matched any available model — using T3 default",
    );
  }

  const quaesitor = resolveOne(config.routing.reviewers, snapshot, praefectus);

  if (config.routing.reviewers.length > 0 && !quaesitor) {
    warnings.push(
      "reviewers: no preference matched a model different from the author — using T3 default",
    );
  }

  // Provocator should also differ from quaesitor when possible (two
  // independent pairs of eyes). Best-effort: only when a second distinct
  // match exists; otherwise keep the same pick and warn.
  let provocator = resolveOne(config.routing.reviewers, snapshot, praefectus);
  if (
    provocator &&
    quaesitor &&
    provocator.instanceId === quaesitor.instanceId &&
    provocator.model === quaesitor.model
  ) {
    const distinct = findDistinct(
      config.routing.reviewers,
      snapshot,
      [praefectus, quaesitor],
    );
    if (distinct) {
      provocator = distinct;
    } else {
      warnings.push(
        "provocator: same model as quaesitor — no distinct reviewer model available",
      );
    }
  }

  return {
    praefectus,
    quaesitor,
    provocator,
    warnings,
  };
}

/** Find the first match that differs from all excluded models. */
function findDistinct(
  preferences: string[],
  snapshot: CapabilitiesSnapshot,
  exclude: Array<ResolvedModel | null>,
): ResolvedModel | null {
  const excluded = exclude.filter((m): m is ResolvedModel => m !== null);
  for (const preference of preferences) {
    if (!preference.trim()) continue;
    for (const entry of snapshot.models) {
      const isExcluded = excluded.some(
        (m) => m.instanceId === entry.instanceId && m.model === entry.model,
      );
      if (!isExcluded && matchesPreference(entry, preference)) {
        return { instanceId: entry.instanceId, model: entry.model };
      }
    }
  }
  return null;
}
