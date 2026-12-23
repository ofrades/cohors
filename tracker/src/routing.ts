/**
 * Routing — turns concrete per-role model selections (config.json) into
 * the shapes consumers need:
 *
 * - `buildWorkflowModels` → the dux workflow payload's `models` field
 *   (options as an array of {id, value}, per the workflow runtime API).
 * - `buildDelegateTarget` → a delegate_task `target` for praefectus-side
 *   roles (miles, explorator, artifex), where options are a Record.
 *
 * Both shapes verified against the T3 Code nightly runtime and the
 * delegate_task connector schema. Reviewer independence (quaesitor /
 * provocator must not share the author's exact instanceId+model) is
 * enforced as a warning — same provider is fine, the model must differ.
 */

import type { CohorsConfig, ModelRole, RoleModelSelection } from "./config";

/** Capabilities snapshot — saved as-is from orchestrator_capabilities. */
export interface SnapshotModelOption {
  id: string;
  values: Array<string | boolean>;
  default?: string | boolean | null;
}

export interface SnapshotModel {
  id: string;
  label?: string | null;
  favorite?: true | null;
  options?: SnapshotModelOption[] | null;
}

export interface SnapshotProvider {
  providerInstanceId: string;
  displayName?: string | null;
  driverKind?: string;
  canRunChildTask?: boolean;
  models: SnapshotModel[];
}

export interface CapabilitiesSnapshot {
  savedAt?: string;
  providers: SnapshotProvider[];
}

/** Workflow payload model shape: options as an array of {id, value}. */
export interface WorkflowModel {
  instanceId: string;
  model: string;
  options?: Array<{ id: string; value: string | boolean }>;
}

export interface WorkflowModelsResult {
  models: {
    explorator?: WorkflowModel;
    praefectus?: WorkflowModel;
    praefectusFallback?: WorkflowModel;
    quaesitor?: WorkflowModel;
    provocator?: WorkflowModel;
  };
  warnings: string[];
}

function toWorkflowModel(selection: RoleModelSelection): WorkflowModel {
  const options = selection.options
    ? Object.entries(selection.options).map(([id, value]) => ({ id, value }))
    : undefined;
  return {
    // Verified against the nightly runtime source (WorkflowAgentThreads.start
    // reads n.model.instanceId): the payload field is `instanceId`.
    instanceId: selection.instanceId,
    model: selection.model,
    ...(options && options.length > 0 ? { options } : {}),
  };
}

/** Same model on the same provider instance? */
export function sameModel(
  a: RoleModelSelection | undefined,
  b: RoleModelSelection | undefined,
): boolean {
  return (
    a !== undefined &&
    b !== undefined &&
    a.instanceId === b.instanceId &&
    a.model === b.model
  );
}

/**
 * Build the dux workflow payload's `models` field from config.
 * Roles without a selection are omitted (T3 Code default applies).
 * Warns when a reviewer shares the author's exact model.
 */
export function buildWorkflowModels(config: CohorsConfig): WorkflowModelsResult {
  const warnings: string[] = [];
  const models: WorkflowModelsResult["models"] = {};

  const explorator = config.routing.explorator;
  if (explorator) models.explorator = toWorkflowModel(explorator);
  const author = config.routing.praefectus;
  if (author) models.praefectus = toWorkflowModel(author);
  const fallback = config.routing.praefectusFallback;
  if (fallback) models.praefectusFallback = toWorkflowModel(fallback);

  for (const role of ["quaesitor", "provocator"] as const) {
    const selection = config.routing[role];
    if (!selection) continue;
    if (sameModel(selection, author)) {
      warnings.push(
        `${role}: model ${selection.instanceId}/${selection.model} is identical ` +
          `to the author's — review is not independent`,
      );
    }
    models[role] = toWorkflowModel(selection);
  }

  return { models, warnings };
}

/**
 * Build a delegate_task `target` for a praefectus-side role
 * (miles, explorator, artifex). Options stay a Record here — that is the
 * delegate_task shape, unlike the workflow payload's array.
 * Returns undefined when the role has no selection (inherit default).
 */
export function buildDelegateTarget(
  config: CohorsConfig,
  role: ModelRole,
):
  | {
      providerInstanceId: string;
      model: string;
      options?: Record<string, string | boolean>;
    }
  | undefined {
  const selection = config.routing[role];
  if (!selection) return undefined;
  return {
    providerInstanceId: selection.instanceId,
    model: selection.model,
    ...(selection.options && Object.keys(selection.options).length > 0
      ? { options: selection.options }
      : {}),
  };
}

/** Read and validate a capabilities snapshot from disk. */
export function parseSnapshot(raw: unknown): CapabilitiesSnapshot {
  if (
    typeof raw !== "object" ||
    raw === null ||
    !Array.isArray((raw as CapabilitiesSnapshot).providers)
  ) {
    throw new Error('Invalid capabilities snapshot: "providers" must be an array.');
  }
  return raw as CapabilitiesSnapshot;
}
