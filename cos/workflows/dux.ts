import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const { workflow, agent, ask, step, within, title, stop, store } = T3;

// ─── Configuration ──────────────────────────────────────────────────────────
// The workflow sandbox runs on the T3 server, whose cwd and env we do not
// control — relative defaults and server env vars are unreliable here.
// Instead the payload carries `workspaceRoot` (the coordination workspace,
// known to the dux session that starts the run). All paths derive from it;
// env vars remain as explicit overrides. `repoPath` stays the TARGET repo
// (agent project, worktree, verify cwd) — in multi-repo campaigns the
// tracker and cos/ live in the workspace, not the target repo.

interface FileConfig {
  duxRotationThreshold?: number;
  praefectusRotationThreshold?: number;
  defaultBaseRef?: string;
}

interface WorkspacePaths {
  cliPath: string;
  cosRoot: string;
  config: FileConfig;
  duxRotationThreshold: number;
  praefectusRotationThreshold: number;
}

function loadFileConfig(workspaceRoot: string): FileConfig {
  const path = join(workspaceRoot, "tracker", "data", "config.json");
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, "utf8")) as FileConfig;
  } catch {
    return {};
  }
}

function resolveNumber(
  envVar: string,
  fileValue: number | undefined,
  fallback: number,
): number {
  const env = process.env[envVar];
  if (env !== undefined) {
    const parsed = Number(env);
    if (!Number.isNaN(parsed) && parsed > 0) return parsed;
  }
  return fileValue ?? fallback;
}

function resolveWorkspace(workspaceRoot: string): WorkspacePaths {
  const config = loadFileConfig(workspaceRoot);
  return {
    cliPath:
      process.env.TRACKER_CLI_PATH ??
      join(workspaceRoot, "tracker", "src", "cli.ts"),
    cosRoot: process.env.COS_ROOT ?? join(workspaceRoot, "cos"),
    config,
    duxRotationThreshold: resolveNumber(
      "DUX_ROTATION_THRESHOLD",
      config.duxRotationThreshold,
      5,
    ),
    praefectusRotationThreshold: resolveNumber(
      "PRAEFECTUS_ROTATION_THRESHOLD",
      config.praefectusRotationThreshold,
      1,
    ),
  };
}

// ─── Rotation enforcement ─────────────────────────────────────────────────
// Thresholds resolve per-run from the workspace config (see resolveWorkspace).
const rotationCounter = store.entry("dux/tasks-since-rotation", Schema.Number);
const rotationRequired = store.entry("dux/rotation-required", Schema.Boolean);

const PraefectusThreadInfo = Schema.Struct({
  threadId: Schema.String,
  tasksOnThread: Schema.Number,
  project: Schema.String,
  createdAt: Schema.String,
});

function praefectusThreadStore(project: string) {
  return store.entry(`praefectus-thread/${project}`, PraefectusThreadInfo);
}

// ─── Schemas ────────────────────────────────────────────────────────────────

const Rigor = Schema.Literals(["low", "medium", "high"]);

// Model selection as accepted by agent(): { instanceId, model, options? }.
// Resolved OUTSIDE the workflow (the sandbox cannot discover models) by
// `home-tasks resolve-models` and supplied via payload. See cos/routing/policy.md.
// Field name verified against the nightly runtime source: WorkflowAgentThreads.start
// reads n.model.instanceId / n.model.model / n.model.options. `providerInstanceId`
// is NOT accepted here — it makes the branded instanceId constructor throw
// "Schema validation failed".
const ModelSelection = Schema.Struct({
  instanceId: Schema.String,
  model: Schema.String,
  options: Schema.optional(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        value: Schema.Union([Schema.String, Schema.Boolean]),
      }),
    ),
  ),
});

const DuxPayload = Schema.Struct({
  taskKey: Schema.String,
  project: Schema.String,
  // Coordination workspace root — tracker CLI, cos/, config.json derive
  // from here. Supplied by the dux session that starts the run.
  workspaceRoot: Schema.String,
  // Target repo for the work: agent project, worktree, verify cwd.
  repoPath: Schema.String,
  baseRef: Schema.String,
  spec: Schema.Struct({
    scope: Schema.String,
    donePredicate: Schema.String,
    verifyCommand: Schema.String,
    rigor: Rigor,
    constraints: Schema.String,
  }),
  // Optional resolved models. When absent, T3 Code picks its default.
  models: Schema.optional(
    Schema.Struct({
      praefectus: Schema.optional(ModelSelection),
      quaesitor: Schema.optional(ModelSelection),
      provocator: Schema.optional(ModelSelection),
    }),
  ),
});

const PraefectusReport = Schema.Struct({
  outcome: Schema.Literals(["done", "blocked", "needs decision"]),
  changed: Schema.String,
  evidence: Schema.String,
  branch: Schema.String,
  contract: Schema.String,
});

const ReviewVerdict = Schema.Struct({
  verdict: Schema.Literals(["pass", "fail"]),
  findings: Schema.String,
  severity: Schema.Literals(["none", "low", "medium", "high"]),
});

const DuxResult = Schema.Struct({
  taskKey: Schema.String,
  outcome: Schema.String,
  rigor: Rigor,
  reviews: Schema.Array(Schema.String),
  approved: Schema.Boolean,
});

// ─── Helpers (plain async functions, wrapped in Effect at call site) ───────

async function postTaskComment(
  cliPath: string,
  taskKey: string,
  body: string,
  author: string,
): Promise<void> {
  await execFileAsync("bun", [
    "run", cliPath, "comment", taskKey,
    "--body", body, "--author", author, "--kind", "agent",
  ]);
}

/** Effect-wrapped comment posting for use inside Effect.gen bodies. */
function commentEffect(cliPath: string, taskKey: string, body: string, author: string) {
  return Effect.tryPromise(() => postTaskComment(cliPath, taskKey, body, author));
}

async function runVerifyCommand(
  repoPath: string,
  command: string,
): Promise<{ passed: boolean; output: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(
      "bash", ["-c", command],
      { cwd: repoPath, timeout: 300_000, maxBuffer: 1024 * 1024 * 10 },
    );
    return { passed: true, output: (stdout + stderr).slice(-2000) };
  } catch (error: unknown) {
    const err = error as { stdout?: string; stderr?: string; message?: string };
    return {
      passed: false,
      output: ((err.stdout ?? "") + (err.stderr ?? "") + (err.message ?? "")).slice(-2000),
    };
  }
}

/** Build a campaign state summary from tracker overview. */
async function buildCampaignState(cliPath: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync("bun", ["run", cliPath, "overview", "--json"]);
    const data = JSON.parse(stdout) as {
      groups?: Record<string, Array<{ task?: { key: string } }>>;
    };
    const groups = data.groups ?? {};
    const keys = (name: string) =>
      (groups[name] ?? []).map((item) => item.task?.key).filter(Boolean) as string[];

    const active = [...keys("running"), ...keys("review")];
    const stalled = keys("stalled");
    const review = keys("review");
    const fmt = (label: string, list: string[]) =>
      `  ${label}: ${list.length} ${list.length === 1 ? "task" : "tasks"}${list.length > 0 ? ` (${list.join(", ")})` : ""}`;

    return [
      "[dux workflow 🦅] Campaign state before rotation:",
      fmt("Active", active),
      fmt("Stalled", stalled),
      fmt("Ready for review", review),
    ].join("\n");
  } catch {
    return "[dux workflow 🦅] Campaign state unavailable (overview failed). Rotation proceeding.";
  }
}

// ─── Briefs ─────────────────────────────────────────────────────────────────

const praefectusBrief = (payload: {
  taskKey: string;
  spec: {
    scope: string;
    donePredicate: string;
    verifyCommand: string;
    rigor: string;
    constraints: string;
  };
}, paths: { cliPath: string; cosRoot: string }) => `You are the praefectus 🛡️ for task ${payload.taskKey}.

Read first:
- ${paths.cosRoot}/roles/praefectus/SKILL.md
- The repo's AGENTS.md

Spec (from the dux 🦅):
  Scope: ${payload.spec.scope}
  Done predicate: ${payload.spec.donePredicate}
  Verify command: ${payload.spec.verifyCommand}
  Rigor: ${payload.spec.rigor}
  Constraints: ${payload.spec.constraints}

Your job:
1. Refine the spec into a full Contract comment on the task:
   Contract: scope, done predicate, rigor, files, verify command, branch.
   Post it via: bun run ${paths.cliPath} comment ${payload.taskKey} --body "..." --author "praefectus 🛡️" --kind agent
2. If the done predicate cannot be stated as true/false, report Outcome: needs decision.
3. Do the work. Shell first. For read-only recon, use git log, git show,
   git diff, grep, head, cat, find. Do not modify files during recon.
4. Run the verify command: ${payload.spec.verifyCommand}
5. Push the branch. Set the task to in_review:
   bun run ${paths.cliPath} update ${payload.taskKey} --status in_review
6. Report back with the PraefectusReport shape.

Do not merge, deploy, or communicate externally. Those are the dux's boundaries.

When finished, call t3_submit_output with JSON matching this shape:
{
  "outcome": "done" | "blocked" | "needs decision",
  "changed": "what changed, with commit/branch",
  "evidence": "commands run and their result lines",
  "branch": "branch name",
  "contract": "the full contract comment text"
}`;

const quaesitorBrief = (payload: {
  taskKey: string;
  branch: string;
  donePredicate: string;
  verifyCommand: string;
}, report: unknown) => `You are the quaesitor ⚖️ reviewing task ${payload.taskKey}.

Branch: ${payload.branch}
Done predicate: ${payload.donePredicate}
Verify command: ${payload.verifyCommand}

Praefectus report:
${JSON.stringify(report)}

Review the diff on branch ${payload.branch}. Check:
- Correctness: does the code do what the done predicate requires?
- Completeness: are all requirements addressed?
- Robustness: are error paths handled?
- Interface conformance: does it match existing patterns?
- Style: does it follow the repo's AGENTS.md?

Run the verify command yourself: ${payload.verifyCommand}
Do not trust the praefectus's claims. Do not modify any files — read-only.

When finished, call t3_submit_output with JSON matching this shape:
{
  "verdict": "pass" | "fail",
  "findings": "concise findings",
  "severity": "none" | "low" | "medium" | "high"
}`;

const provocatorBrief = (payload: {
  taskKey: string;
  branch: string;
  verifyCommand: string;
}, report: unknown) => `You are the provocator 🥊 — your job is to BREAK task ${payload.taskKey}.

Branch: ${payload.branch}
Verify command: ${payload.verifyCommand}

Praefectus report:
${JSON.stringify(report)}

The quaesitor already checked correctness and style. Do NOT repeat that.
Your job is adversarial:
- Edge cases and boundary conditions the author didn't handle
- Failure paths: malformed inputs, services down, missing data
- Race conditions, concurrency issues, resource leaks
- Adversarial inputs: worst-case data, unexpected types, injection vectors

Run the verify command AND write your own adversarial test scripts in /tmp.
Do not modify production files.

When finished, call t3_submit_output with JSON matching this shape:
{
  "verdict": "pass" | "fail",
  "findings": "what you broke and how, or 'none'",
  "severity": "none" | "low" | "medium" | "high"
}`;

// ─── Workflow ───────────────────────────────────────────────────────────────

export default workflow(
  "dux",
  {
    version: 12,
    payload: DuxPayload,
    returns: DuxResult,
    concurrency: 4,
    asks: {
      merge: "Merge approval",
      decision: "Decision needed",
      rotation: "Dux context rotation",
    },
    onEnd: (payload, end) =>
      Effect.gen(function* () {
        const ws = resolveWorkspace(payload.workspaceRoot);
        // Post end-of-run comment. onEnd has store access directly,
        // no step() wrapper needed.
        const comment = [
          `[dux workflow 🦅] Run ${end.id.slice(0, 8)} ended: ${end.outcome}`,
          end.reason ? `Reason: ${end.reason}` : "",
          `Task: ${payload.taskKey} · Rigor: ${payload.spec.rigor}`,
        ].filter(Boolean).join("\n");
        yield* Effect.tryPromise(() =>
          postTaskComment(ws.cliPath, payload.taskKey, comment, "dux workflow 🦅"),
        );

        // Increment rotation counter on successful completion.
        if (end.outcome === "completed") {
          const current = yield* rotationCounter.get;
          const count = Option.getOrElse(current, () => 0) + 1;
          yield* rotationCounter.set(count);
          if (count >= ws.duxRotationThreshold) {
            yield* rotationRequired.set(true);
          }
        }
      }),
  },
  Effect.fn(function* (payload, run) {
    yield* title(`🦅 ${payload.taskKey} · ${payload.spec.rigor}`);
    const ws = resolveWorkspace(payload.workspaceRoot);

    // ─── Gate 0: Rotation enforcement ───────────────────────────────────
    const needsRotation = yield* step(
      "check-rotation",
      { returns: Schema.Boolean },
      Effect.gen(function* () {
        const flag = yield* rotationRequired.get;
        return Option.getOrElse(flag, () => false);
      }),
    );

    if (needsRotation) {
      const count = yield* step(
        "rotation-count",
        { returns: Schema.Number },
        Effect.gen(function* () {
          const current = yield* rotationCounter.get;
          return Option.getOrElse(current, () => 0);
        }),
      );

      // Post campaign state before asking — the rex sees what's active
      // before deciding whether to rotate.
      yield* step(
        "campaign-state",
        { returns: Schema.Void },
        Effect.tryPromise(async () => {
          const state = await buildCampaignState(ws.cliPath);
          await postTaskComment(ws.cliPath, payload.taskKey, state, "dux workflow 🦅");
        }),
      );

      const rotationAnswer = yield* ask("rotation", {
        title: `🦅 Dux rotation required — ${count} tasks since last rotation`,
        choices: ["rotate now", "continue anyway"],
        data: {
          tasksSinceRotation: count,
          threshold: ws.duxRotationThreshold,
          message:
            `The dux thread has processed ${count} tasks. ` +
            "Start a new dux thread, then re-invoke this workflow.",
        },
        timeout: "1 hour",
      });

      if (Option.isNone(rotationAnswer)) {
        return yield* stop("Rotation question timed out. Start a new dux thread and re-invoke.");
      }

      if (rotationAnswer.value.choice === "rotate now") {
        return yield* stop("Rotation required. Start a new dux thread, then re-invoke this workflow.");
      }

      // "continue anyway" — conscious override. Reset the counter.
      yield* step(
        "rotation-override",
        { returns: Schema.Void },
        Effect.gen(function* () {
          yield* rotationCounter.set(0);
          yield* rotationRequired.set(false);
        }),
      );
      yield* commentEffect(
        ws.cliPath,
        payload.taskKey,
        `[dux workflow 🦅] Rotation overridden by rex after ${count} tasks. Counter reset.`,
        "dux workflow 🦅",
      );
    }

    // ─── Gate 1: Validate spec ──────────────────────────────────────────
    const specValid = yield* step(
      "validate-spec",
      { returns: Schema.Boolean },
      Effect.sync(() => {
        const dp = payload.spec.donePredicate.trim();
        const vc = payload.spec.verifyCommand.trim();
        if (dp.length < 10) return false;
        if (vc.length < 3) return false;
        const vague = /\b(better|improve|fix|make|handle|various|etc)\b/i;
        if (vague.test(dp) && !/[`"]|\d|pass|return|error|fail/i.test(dp)) return false;
        return true;
      }),
    );
    if (!specValid) {
      yield* commentEffect(
        ws.cliPath,
        payload.taskKey,
        `[dux 🦅] Spec rejected: done predicate or verify command is not falsifiable.\n` +
          `Done predicate: "${payload.spec.donePredicate}"\n` +
          `Verify command: "${payload.spec.verifyCommand}"`,
        "dux workflow 🦅",
      );
      return yield* stop(`Spec done predicate is not falsifiable: "${payload.spec.donePredicate}"`);
    }

    // ─── Gate 2: Praefectus does the work ───────────────────────────────
    const threadStore = praefectusThreadStore(payload.project);
    const threadInfo = yield* step(
      "praefectus-thread-lookup",
      { returns: Schema.NullOr(PraefectusThreadInfo) },
      Effect.gen(function* () {
        const existing = yield* threadStore.get;
        return Option.getOrNull(existing);
      }),
    );

    const shouldRotate =
      threadInfo !== null &&
      threadInfo.tasksOnThread >= ws.praefectusRotationThreshold;

    const praefectusThreadId =
      threadInfo !== null && !shouldRotate ? threadInfo.threadId : undefined;

    const praefectus = yield* within(
      "praefecti",
      { limit: 4 },
      agent("praefectus", {
        project: payload.repoPath,
        title: `🛡️ ${payload.taskKey} praefectus`,
        brief: praefectusBrief(payload, ws),
        returns: PraefectusReport,
        ...(praefectusThreadId
          ? { thread: praefectusThreadId }
          : {
              workspace: {
                type: "worktree" as const,
                baseRef: payload.baseRef,
                startFromOrigin: true,
              },
            }),
        // Model only applies to fresh threads — a continuing thread keeps
        // how it started (enforced by the runtime).
        ...(!praefectusThreadId && payload.models?.praefectus
          ? { model: payload.models.praefectus }
          : {}),
        runtimeMode: "full-access",
        timeout: "4 hours",
      }),
    );

    // Update thread store (best-effort audit — must not block the pipeline).
    yield* step(
      "praefectus-thread-update",
      { returns: Schema.Void },
      Effect.gen(function* () {
        // praefectus.thread may be a string ID or an object — extract safely.
        const rawThread = (praefectus as { thread?: unknown }).thread;
        const newThreadId =
          typeof rawThread === "string"
            ? rawThread
            : rawThread != null && typeof rawThread === "object" && "id" in rawThread
              ? String((rawThread as { id: unknown }).id)
              : null;

        if (newThreadId === null) return; // Skip audit if thread ID unavailable.

        if (shouldRotate || threadInfo === null) {
          yield* threadStore.set({
            threadId: newThreadId,
            tasksOnThread: 1,
            project: payload.project,
            createdAt: new Date().toISOString(),
          });
          if (shouldRotate && threadInfo !== null) {
            yield* Effect.tryPromise(() =>
              postTaskComment(
                ws.cliPath,
                payload.taskKey,
                `[dux workflow 🦅] Praefectus 🛡️ rotated for ${payload.project}: ` +
                  `old ${threadInfo.threadId.slice(0, 8)} (${threadInfo.tasksOnThread} tasks) ` +
                  `→ new ${newThreadId.slice(0, 8)}.`,
                "dux workflow 🦅",
              ),
            );
          }
        } else {
          yield* threadStore.set({
            ...threadInfo,
            tasksOnThread: threadInfo.tasksOnThread + 1,
          });
        }
      }),
    );

    const report = praefectus.value;
    if (report.outcome === "blocked" || report.outcome === "needs decision") {
      const answer = yield* ask("decision", {
        title: `${payload.taskKey}: ${report.outcome}`,
        choices: ["resume", "cancel"],
        data: { report },
        timeout: "2 days",
      });
      if (Option.isNone(answer) || answer.value.choice === "cancel") {
        return yield* stop(`Praefectus ${report.outcome}; rex cancelled.`);
      }
      return yield* stop(`Praefectus ${report.outcome}; awaiting rex decision.`);
    }

    const reviews: string[] = [];

    // ─── Reviewer independence check ────────────────────────────────────
    // Reviewers must use a different MODEL than the author (same provider
    // is fine). The resolver enforces this; this is a defense-in-depth
    // check on the payload itself.
    const authorModel = payload.models?.praefectus;
    if (authorModel) {
      for (const role of ["quaesitor", "provocator"] as const) {
        const reviewer = payload.models?.[role];
        if (
          reviewer &&
          reviewer.instanceId === authorModel.instanceId &&
          reviewer.model === authorModel.model
        ) {
          yield* commentEffect(
            ws.cliPath,
            payload.taskKey,
            `[dux 🦅] Warning: ${role} model (${reviewer.instanceId}/${reviewer.model}) ` +
              `is identical to the author's — review is not independent.`,
            "dux workflow 🦅",
          );
        }
      }
    }

    // ─── Gate 3: Quaesitor review (medium + high rigor) ─────────────────
    // runtimeMode: "full-access" — read-only intent enforced by brief,
    // not by runtime restrictions. Needs to run verify commands without
    // per-command approval prompts. Safety comes from workflow gates.
    if (payload.spec.rigor === "medium" || payload.spec.rigor === "high") {
      const review = yield* agent("quaesitor", {
        project: payload.repoPath,
        title: `⚖️ ${payload.taskKey} quaesitor`,
        brief: quaesitorBrief(
          {
            taskKey: payload.taskKey,
            branch: report.branch,
            donePredicate: payload.spec.donePredicate,
            verifyCommand: payload.spec.verifyCommand,
          },
          report,
        ),
        returns: ReviewVerdict,
        ...(payload.models?.quaesitor ? { model: payload.models.quaesitor } : {}),
        runtimeMode: "full-access",
        timeout: "2 hours",
      });
      reviews.push(`quaesitor: ${review.value.verdict} (${review.value.severity})`);
      if (review.value.verdict === "fail") {
        yield* commentEffect(
          ws.cliPath,
          payload.taskKey,
          `[dux 🦅] Quaesitor ⚖️ rejected:\n${review.value.findings}`,
          "dux workflow 🦅",
        );
        return yield* stop(`Quaesitor rejected: ${review.value.findings}`);
      }
    }

    // ─── Gate 4: Provocator adversarial pass (high rigor only) ──────────
    // runtimeMode: "full-access" — can write scratch test files and run
    // adversarial commands without approval prompts. Brief constrains to
    // /tmp for scratch files; workflow gates provide the safety.
    if (payload.spec.rigor === "high") {
      const challenge = yield* agent("provocator", {
        project: payload.repoPath,
        title: `🥊 ${payload.taskKey} provocator`,
        brief: provocatorBrief(
          {
            taskKey: payload.taskKey,
            branch: report.branch,
            verifyCommand: payload.spec.verifyCommand,
          },
          report,
        ),
        returns: ReviewVerdict,
        ...(payload.models?.provocator ? { model: payload.models.provocator } : {}),
        runtimeMode: "full-access",
        timeout: "2 hours",
      });
      reviews.push(`provocator: ${challenge.value.verdict} (${challenge.value.severity})`);
      if (challenge.value.verdict === "fail" && challenge.value.severity === "high") {
        yield* commentEffect(
          ws.cliPath,
          payload.taskKey,
          `[dux 🦅] Provocator 🥊 broke it (high severity):\n${challenge.value.findings}`,
          "dux workflow 🦅",
        );
        return yield* stop(`Provocator broke it (high severity): ${challenge.value.findings}`);
      }
    }

    // ─── Gate 5: Final verification (high rigor only) ───────────────────
    if (payload.spec.rigor === "high") {
      const verifyResult = yield* step(
        "final-verify",
        {
          returns: Schema.Struct({
            passed: Schema.Boolean,
            output: Schema.String,
          }),
        },
        Effect.tryPromise(() =>
          runVerifyCommand(payload.repoPath, payload.spec.verifyCommand),
        ),
      );
      if (!verifyResult.passed) {
        yield* commentEffect(
          ws.cliPath,
          payload.taskKey,
          `[dux 🦅] Final verify FAILED.\nCommand: ${payload.spec.verifyCommand}\nOutput:\n${verifyResult.output}`,
          "dux workflow 🦅",
        );
        return yield* stop(`Done predicate failed. Command: ${payload.spec.verifyCommand}`);
      }
      reviews.push(`dux final verify: pass (${payload.spec.verifyCommand})`);
      yield* commentEffect(
        ws.cliPath,
        payload.taskKey,
        `[dux 🦅] Final verify PASSED.\nCommand: ${payload.spec.verifyCommand}\nOutput (tail):\n${verifyResult.output}`,
        "dux workflow 🦅",
      );
    }

    // ─── Gate 6: Rex merge approval ─────────────────────────────────────
    const answer = yield* ask("merge", {
      title: `Merge ${payload.taskKey}? (${payload.spec.rigor} rigor)`,
      choices: ["merge", "hold"],
      data: {
        taskKey: payload.taskKey,
        rigor: payload.spec.rigor,
        branch: report.branch,
        changed: report.changed,
        evidence: report.evidence,
        reviews,
      },
      timeout: "2 days",
    });

    if (Option.isNone(answer) || answer.value.choice !== "merge") {
      return yield* stop("Rex held; no merge performed.");
    }

    yield* commentEffect(
      ws.cliPath,
      payload.taskKey,
      `[dux 🦅] Rex approved merge.\nReviews: ${reviews.join(", ")}\nBranch: ${report.branch}`,
      "dux workflow 🦅",
    );

    return {
      taskKey: payload.taskKey,
      outcome: "approved for merge",
      rigor: payload.spec.rigor,
      reviews,
      approved: true,
    };
  }),
);
