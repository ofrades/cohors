/**
 * Onboarding request queue — durable, tracker-side.
 *
 * The board server is not a provider thread run, so it cannot reliably
 * send T3 thread messages (parent_not_active). Instead the retrigger
 * button writes a durable request here; the dux picks requests up at
 * session start / catch-up via `home-tasks onboarding pending`, runs the
 * interview, then clears the queue. Notification to the coordinator
 * thread is best-effort only.
 *
 * Storage: tracker/data/onboarding-queue.json (gitignored with the rest
 * of tracker/data/). Writes take the tracker write lock.
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { withWriteLock } from "./data";

export interface OnboardingRequest {
  /** "global" or a role name (dux, praefectus, miles, ...). */
  scope: string;
  requestedAt: string;
  source: string;
}

const QUEUE_FILE = "onboarding-queue.json";

function queuePath(dir: string): string {
  return join(dir, QUEUE_FILE);
}

export function pendingOnboarding(dir: string): OnboardingRequest[] {
  const path = queuePath(dir);
  if (!existsSync(path)) return [];
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (!Array.isArray(raw)) return [];
    return raw as OnboardingRequest[];
  } catch {
    return [];
  }
}

/** Append a request to the durable queue. Returns the updated queue. */
export function requestOnboarding(
  dir: string,
  request: Omit<OnboardingRequest, "requestedAt">,
): OnboardingRequest[] {
  return withWriteLock(dir, () => {
    const queue = pendingOnboarding(dir);
    // Debounce: an identical pending scope is not duplicated.
    if (!queue.some((r) => r.scope === request.scope)) {
      queue.push({ ...request, requestedAt: new Date().toISOString() });
    }
    writeFileSync(queuePath(dir), JSON.stringify(queue, null, 2) + "\n", "utf8");
    return queue;
  });
}

/** Clear the queue (after the interview completes) or one scope. */
export function clearOnboarding(dir: string, scope?: string): OnboardingRequest[] {
  return withWriteLock(dir, () => {
    const queue = pendingOnboarding(dir);
    const remaining = scope
      ? queue.filter((r) => r.scope !== scope)
      : [];
    writeFileSync(queuePath(dir), JSON.stringify(remaining, null, 2) + "\n", "utf8");
    return remaining;
  });
}
