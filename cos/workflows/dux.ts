import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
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
  praefectusRotationThreshold?: number;
  defaultBaseRef?: string;
}

interface WorkspacePaths {
  cliPath: string;
  cosRoot: string;
  config: FileConfig;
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
    praefectusRotationThreshold: resolveNumber(
      "PRAEFECTUS_ROTATION_THRESHOLD",
      config.praefectusRotationThreshold,
      1,
    ),
  };
}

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
  // Branch the approved work lands on. Default: origin's HEAD branch.
  mergeTarget: Schema.optional(Schema.String),
  // "auto" (default): gates passed = merge, no question (merge is part of
  // done). "ask": the dux flags a real rex decision — UI change awaiting
  // screenshot approval, scope/product doubt.
  mergeApproval: Schema.optional(Schema.Literals(["auto", "ask"])),
  spec: Schema.Struct({
    scope: Schema.String,
    donePredicate: Schema.String,
    verifyCommand: Schema.String,
    rigor: Rigor,
    constraints: Schema.String,
  }),
  // A question to settle from sources before the work starts (HOM-29).
  research: Schema.optional(Schema.String),
  // Optional resolved models. When absent, T3 Code picks its default.
  models: Schema.optional(
    Schema.Struct({
      explorator: Schema.optional(ModelSelection),
      praefectus: Schema.optional(ModelSelection),
      // Used once when the praefectus provider hits a quota or rate limit.
      praefectusFallback: Schema.optional(ModelSelection),
      quaesitor: Schema.optional(ModelSelection),
      // Used when the quaesitor's provider hits a limit (HOM-35).
      quaesitorFallback: Schema.optional(ModelSelection),
      provocator: Schema.optional(ModelSelection),
    }),
  ),
});

const PraefectusReport = Schema.Struct({
  outcome: Schema.Literals(["done", "blocked", "needs decision"]),
  changed: Schema.String,
  evidence: Schema.String,
  branch: Schema.String,
  // Commit the work ends at and the worktree it lives in. The workflow
  // verifies and reviews exactly this commit, not the main checkout.
  head: Schema.String,
  worktree: Schema.String,
  contract: Schema.String,
});

const ResearchReport = Schema.Struct({
  answer: Schema.String,
  // Every claim the work will rest on, with where it can be checked.
  claims: Schema.Array(Schema.Struct({ claim: Schema.String, source: Schema.String })),
  open: Schema.Array(Schema.String),
  worktree: Schema.String,
});

/** A provider that has run out, as opposed to work that failed. */
const PROVIDER_LIMIT = /quota|rate.?limit|usage limit|usage is used up/i;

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
  // The workflow body replays after every wait, so a comment outside a step
  // would be posted again each time. Every body names its commit or finding,
  // so an identical one is a replay.
  const { stdout } = await execFileAsync("bun", ["run", cliPath, "show", taskKey, "--json"], {
    maxBuffer: 1024 * 1024 * 20,
  });
  const task = JSON.parse(stdout) as { comments: { body: string }[] };
  if (task.comments.some((comment) => comment.body.trim() === body.trim())) return;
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
      // One full check at a time on this machine: side by side they time out
      // each other's tests. -o keeps the lock from leaking into daemons.
      "flock", ["-o", join(tmpdir(), "cohors-verify.lock"), "bash", "-c", command],
      { cwd: repoPath, timeout: 3 * 60 * 60_000, maxBuffer: 1024 * 1024 * 20 },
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

/**
 * Check every `bun run <x>` / `mise run <x>` in the verify command names a
 * script that exists in the target repo. Returns the missing ones.
 */
async function missingVerifyScripts(repoPath: string, command: string): Promise<string[]> {
  const missing: string[] = [];
  let scripts: Record<string, unknown> = {};
  const pkg = join(repoPath, "package.json");
  if (existsSync(pkg)) {
    try {
      scripts = (JSON.parse(readFileSync(pkg, "utf8")) as { scripts?: Record<string, unknown> }).scripts ?? {};
    } catch {
      /* unreadable package.json: every bun script counts as missing */
    }
  }
  for (const match of command.matchAll(/\bbun run (?:-\S+ )*([\w:.][\w:.-]*)/g)) {
    const name = match[1]!;
    if (!name.includes("/") && !name.endsWith(".ts") && !(name in scripts)) missing.push(`bun run ${name}`);
  }
  for (const match of command.matchAll(/\bmise run (?:-\S+(?: \d+)? )*([\w:.][\w:.-]*)/g)) {
    const name = match[1]!;
    try {
      await execFileAsync("mise", ["tasks", "info", name], { cwd: repoPath, timeout: 30_000 });
    } catch {
      missing.push(`mise run ${name}`);
    }
  }
  return missing;
}

// Pushes run the target repo's pre-push hooks (Mohshoo's gate takes minutes),
// so the default is generous; the run's own agent timeouts bound it anyway.
async function git(cwd: string, args: string[], timeoutMs = 45 * 60_000): Promise<string> {
  const { stdout } = await execFileAsync("git", args, {
    cwd,
    timeout: timeoutMs,
    maxBuffer: 1024 * 1024 * 20,
  });
  return stdout.trim();
}

/** The branch approved work lands on: explicit, else origin's HEAD branch. */
async function resolveMergeTarget(repoPath: string, explicit: string | undefined): Promise<string> {
  if (explicit) return explicit.replace(/^origin\//, "");
  const ref = await git(repoPath, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  return ref.replace(/^origin\//, "");
}

/** Files a repo builds from its sources, and the command that builds them (HOM-27). */
const GENERATED: Record<string, { files: RegExp; build: string }> = {
  tesourofieis: {
    files: /^(assets\/[\w-]+\.searchdata|public\/navigation\.json|public\/sitemap\.xml)$/,
    build: "bun run prebuild",
  },
};

/**
 * Rebase onto the target. A clash in generated files alone takes the target's
 * copy and rebuilds them at the end; a clash in any other file aborts.
 */
async function rebaseOnTarget(worktree: string, target: string): Promise<boolean> {
  const common = await git(worktree, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const generated = GENERATED[basename(dirname(common))];
  // `git rebase --continue` must not open an editor.
  const rebase = (args: string[]) => git(worktree, ["-c", "core.editor=true", "rebase", ...args]);
  let clashed = false;
  let step = [`origin/${target}`];
  for (;;) {
    try {
      await rebase(step);
      break;
    } catch {
      const files = (await git(worktree, ["diff", "--name-only", "--diff-filter=U"])).split("\n").filter(Boolean);
      if (!generated || files.length === 0 || !files.every((file) => generated.files.test(file))) {
        await rebase(["--abort"]).catch(() => "");
        return false;
      }
      clashed = true;
      try {
        // During a rebase "ours" is the target's side.
        await git(worktree, ["checkout", "--ours", "--", ...files]);
        await git(worktree, ["add", "--", ...files]);
      } catch {
        await rebase(["--abort"]).catch(() => "");
        return false;
      }
      step = ["--continue"];
    }
  }
  if (clashed && generated) {
    await execFileAsync("bash", ["-c", generated.build], {
      cwd: worktree,
      timeout: 10 * 60_000,
      maxBuffer: 1024 * 1024 * 20,
    });
    if (await git(worktree, ["status", "--porcelain"])) {
      await git(worktree, ["add", "-u"]);
      await git(worktree, ["commit", "--no-verify", "-m", "Rebuild the generated files after the rebase"]);
    }
  }
  return true;
}

/**
 * Land the verified head on the target. If the target moved (parallel runs),
 * rebase, re-run the full verify on the new head, and only then push. Pushes
 * skip hooks: the pushed commit is exactly one that passed verify. A conflict
 * or a failed verify stops for the dux; nothing is ever force-pushed.
 */
async function landOnTarget(
  worktree: string,
  target: string,
  head: string,
  verifyCommand: string,
): Promise<{ ok: boolean; detail: string; head: string }> {
  let current = head;
  let rebased = false;
  let lastError = "";
  // Re-check after a slow verify: the target can move again meanwhile.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await git(worktree, ["fetch", "origin", target]);
      const behind = await git(worktree, ["rev-list", "--count", `${current}..origin/${target}`]);
      if (behind !== "0") {
        if ((await git(worktree, ["rev-parse", "HEAD"])) !== current) {
          return { ok: false, detail: `worktree ${worktree} is no longer at ${current}`, head: current };
        }
        if (!(await rebaseOnTarget(worktree, target))) {
          return { ok: false, detail: `rebase onto origin/${target} conflicts`, head: current };
        }
        current = await git(worktree, ["rev-parse", "HEAD"]);
        rebased = true;
        const verify = await runVerifyCommand(worktree, verifyCommand);
        if (!verify.passed) {
          return {
            ok: false,
            detail: `verify failed after rebase onto origin/${target} (${current}):\n${verify.output.slice(-800)}`,
            head: current,
          };
        }
      }
      await git(worktree, ["push", "--no-verify", "origin", `${current}:refs/heads/${target}`]);
      return {
        ok: true,
        detail:
          `${target} fast-forwarded to ${current}` +
          (rebased ? ` (rebased from ${head.slice(0, 10)} and re-verified)` : ""),
        head: current,
      };
    } catch (error) {
      lastError = String((error as Error).message ?? error).slice(0, 500);
    }
  }
  return { ok: false, detail: lastError || `origin/${target} kept moving`, head: current };
}

/**
 * After a merge: remove every clean worktree of this repo sitting at the merged
 * head (praefectus and reviewers), delete their local branches, and delete the
 * feature branch on origin. Dirty or diverged worktrees are kept and reported.
 */
async function cleanupAfterMerge(
  repoPath: string,
  heads: string[],
  branch: string,
): Promise<string[]> {
  const notes: string[] = [];
  const listing = await git(repoPath, ["worktree", "list", "--porcelain"], 60_000);
  const entries = listing.split("\n\n").map((block) => {
    const path = /^worktree (.+)$/m.exec(block)?.[1];
    const at = /^HEAD (\w+)$/m.exec(block)?.[1];
    const ref = /^branch refs\/heads\/(.+)$/m.exec(block)?.[1];
    return { path, at, ref };
  });
  for (const entry of entries) {
    if (!entry.path || !heads.includes(entry.at ?? "") || entry.path === repoPath) continue;
    const dirty = await git(entry.path, ["status", "--porcelain"], 60_000).catch(() => "?");
    if (dirty) {
      notes.push(`kept ${entry.path} (uncommitted changes)`);
      continue;
    }
    await git(repoPath, ["worktree", "remove", entry.path], 120_000);
    notes.push(`removed worktree ${entry.path}`);
    if (entry.ref) {
      await git(repoPath, ["branch", "-D", entry.ref], 60_000).catch(() => "");
      notes.push(`deleted local branch ${entry.ref}`);
    }
  }
  try {
    await git(repoPath, ["push", "--no-verify", "origin", "--delete", branch], 120_000);
    notes.push(`deleted origin/${branch}`);
  } catch {
    notes.push(`origin/${branch} not deleted (absent or protected)`);
  }
  await git(repoPath, ["worktree", "prune"], 60_000).catch(() => "");
  return notes;
}

async function setStatus(cliPath: string, taskKey: string, status: string): Promise<void> {
  await execFileAsync("bun", ["run", cliPath, "update", taskKey, "--status", status]);
}

// ─── Briefs ─────────────────────────────────────────────────────────────────

const JOIN_COHORS = `First (non-blocking — skip quietly if unavailable or it fails): call t3_thread_group with { action: "group", group: { id: "c0e7a1d5-5c1e-4a3b-9b0e-2f6d7c8a9b10", name: "Cohors", icon: { kind: "lucide", name: "shield", color: "amber" } } } (omit threadId).`;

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

${JOIN_COHORS}

Read first:
- ${paths.cosRoot}/roles/praefectus/SKILL.md
- The repo's AGENTS.md

Spec (from the dux 🦅):
  Scope: ${payload.spec.scope}
  Done predicate: ${payload.spec.donePredicate}
  Verify command: ${payload.spec.verifyCommand}
  Rigor: ${payload.spec.rigor}
  Constraints: ${payload.spec.constraints}

Your job is the work only. The workflow owns verification, review, task
status and merge — do not do them yourself.
1. Refine the spec into a full Contract comment on the task:
   Contract: scope, done predicate, rigor, files, verify command, branch.
   Post it via: bun run ${paths.cliPath} comment ${payload.taskKey} --body "..." --author "praefectus 🛡️" --kind agent
2. If the done predicate cannot be stated as true/false, submit outcome "needs decision".
3. Do the work in this worktree. Shell first. You may delegate implementation
   to miles/artifex/explorator, but WAIT for each delegate in the foreground.
4. Check focused, not full. Run typecheck and only the tests, generators and
   checks for the files you changed. Do NOT run the full verify command
   (${payload.spec.verifyCommand}): the workflow runs it once, on your pushed
   head. Running it yourself only repeats a multi-minute check.
5. Commit, and push the branch with \`git push --no-verify\` (the workflow's
   verify gate is the full check; repo hooks would run it again). For UI changes, attach before/after
   screenshots to the task (light and dark).

Do NOT:
- start quaesitor/provocator or any other review — the workflow runs them independently;
- change the task status (no update --status) — the workflow sets in_review after the gates;
- merge, deploy, or communicate externally;
- leave anything running in the background. Never end your turn "waiting for"
  something: wait for it, then continue. Ending your turn without submitting fails the run.

Your LAST action is t3_submit_output, with JSON matching this shape:
{
  "outcome": "done" | "blocked" | "needs decision",
  "changed": "what changed, with commits",
  "evidence": "commands run and their result lines",
  "branch": "branch name",
  "head": "full commit sha of the pushed head (git rev-parse HEAD)",
  "worktree": "absolute path of this worktree (pwd)",
  "contract": "the full contract comment text"
}}`;

const exploratorBrief = (payload: { taskKey: string }, question: string) =>
  `You are the explorator 🔭 for task ${payload.taskKey}. Read only: change, commit and push nothing.

${JOIN_COHORS}

Question:
${question}

Answer from sources you opened, not from memory. For each claim give the source: a URL,
or a file path with the line. Check what kind of source it is (edition, date, language
variant, who published it) and say what makes it unfit, if anything does. Put in "open"
whatever you could not settle; do not guess.

Do not start other agents or background jobs. Your LAST action is t3_submit_output with:
{
  "answer": "the answer, at most 400 words",
  "claims": [{ "claim": "…", "source": "URL or path:line" }],
  "open": ["what stays unsettled"],
  "worktree": "absolute path of your worktree (git rev-parse --show-toplevel)"
}`;

const quaesitorBrief = (payload: {
  taskKey: string;
  branch: string;
  mergeTarget: string;
  donePredicate: string;
  verifyCommand: string;
}, report: unknown) => `You are the quaesitor ⚖️ reviewing task ${payload.taskKey}.

${JOIN_COHORS}

Branch: ${payload.branch}
Done predicate: ${payload.donePredicate}
Verify command: ${payload.verifyCommand}

Praefectus report:
${JSON.stringify(report)}

Your worktree is checked out at the praefectus's head commit. Review the
diff against the merge base with ${payload.mergeTarget} (git diff origin/${payload.mergeTarget}...HEAD). Check:
- Correctness: does the code do what the done predicate requires?
- Completeness: are all requirements addressed?
- Robustness: are error paths handled?
- Interface conformance: does it match existing patterns?
- Style: does it follow the repo's AGENTS.md?
- Portuguese content: an exact quotation of a source is no pass. Compare every unknown word with the words the app already uses, look for Brazilian spelling and scanning errors, and read a sample of sentences alone, without the original.

The workflow already ran the full check on this exact commit:
${payload.verifyCommand} — passed. Do NOT re-run it. Read the diff; run only
targeted checks (a single test file, a generator, a script) for what you
question. Do not trust the praefectus's claims. Do not modify, commit or push anything.
Do not start other agents or background jobs. Your LAST action is t3_submit_output.

When finished, call t3_submit_output with JSON matching this shape:
{
  "verdict": "pass" | "fail",
  "findings": "concise findings",
  "severity": "none" | "low" | "medium" | "high"
}
Severity is that of the worst finding. "low" means small only: spelling, names,
wording, comments. Wrong meaning, broken behaviour or missing scope is never low.`;

const provocatorBrief = (payload: {
  taskKey: string;
  branch: string;
  verifyCommand: string;
}, report: unknown) => `You are the provocator 🥊 — your job is to BREAK task ${payload.taskKey}.

${JOIN_COHORS}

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

Your worktree is checked out at the praefectus's head commit.
The workflow already ran the full check (${payload.verifyCommand}) on this
exact commit — do NOT re-run it. Write your own adversarial scripts in /tmp
and run only those plus targeted existing tests.
Do not modify, commit or push repo files. Do not start other agents or
background jobs. Your LAST action is t3_submit_output.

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
    version: 26,
    payload: DuxPayload,
    returns: DuxResult,
    concurrency: 4,
    asks: {
      merge: "Merge approval",
      decision: "Decision needed",
    },
    onEnd: (payload, end) =>
      Effect.gen(function* () {
        const ws = resolveWorkspace(payload.workspaceRoot);
        // Post end-of-run comment. onEnd has store access directly,
        // no step() wrapper needed. A run that did not finish wakes the dux
        // here; a finished one already woke it through `in_review`.
        const wake =
          (end.outcome === "stopped" || end.outcome === "failed") &&
          !end.reason?.startsWith("Rex held");
        const comment = [
          `[dux workflow 🦅] Run ${end.id.slice(0, 8)} ended: ${end.outcome}`,
          end.reason ? `Reason: ${end.reason}` : "",
          `Task: ${payload.taskKey} · Rigor: ${payload.spec.rigor}`,
          wake ? "@coordinator this run needs the dux." : "",
        ].filter(Boolean).join("\n");
        yield* Effect.tryPromise(() =>
          postTaskComment(ws.cliPath, payload.taskKey, comment, "dux workflow 🦅"),
        );

      }),
  },
  Effect.fn(function* (payload, run) {
    yield* title(`🦅 ${payload.taskKey} · ${payload.spec.rigor}`);
    const ws = resolveWorkspace(payload.workspaceRoot);

    // ─── Gate 1: Validate spec, record it on the task ───────────────────
    const specProblems = yield* step(
      "validate-spec",
      { returns: Schema.Array(Schema.String) },
      Effect.tryPromise(async () => {
        const problems: string[] = [];
        const dp = payload.spec.donePredicate.trim();
        const vc = payload.spec.verifyCommand.trim();
        if (dp.length < 10) problems.push("done predicate is too short to be falsifiable");
        if (vc.length < 3) problems.push("verify command is empty");
        const vague = /\b(better|improve|fix|make|handle|various|etc)\b/i;
        if (vague.test(dp) && !/[`"]|\d|pass|return|error|fail/i.test(dp)) {
          problems.push("done predicate is vague");
        }
        for (const missing of await missingVerifyScripts(payload.repoPath, vc)) {
          problems.push(`verify command names a script that does not exist: ${missing}`);
        }
        return problems;
      }),
    );
    if (specProblems.length > 0) {
      yield* commentEffect(
        ws.cliPath,
        payload.taskKey,
        `[dux 🦅] Spec rejected:\n- ${specProblems.join("\n- ")}\n` +
          `Done predicate: "${payload.spec.donePredicate}"\nVerify command: "${payload.spec.verifyCommand}"`,
        "dux workflow 🦅",
      );
      return yield* stop(`Spec rejected: ${specProblems.join("; ")}`);
    }

    const mergeTarget = yield* step(
      "merge-target",
      { returns: Schema.String },
      Effect.tryPromise(() => resolveMergeTarget(payload.repoPath, payload.mergeTarget)),
    );

    // The Spec comment is what the tracker's status guards look for.
    yield* step(
      "post-spec",
      { returns: Schema.Void },
      commentEffect(
        ws.cliPath,
        payload.taskKey,
        [
          "Spec:",
          `- Scope: ${payload.spec.scope}`,
          `- Done predicate: ${payload.spec.donePredicate}`,
          `- Rigor: ${payload.spec.rigor}`,
          `- Verify command: ${payload.spec.verifyCommand}`,
          `- Constraints: ${payload.spec.constraints}`,
          `- Base: ${payload.baseRef} · merge target: ${mergeTarget}`,
        ].join("\n"),
        "dux 🦅",
      ),
    );

    // ─── Gate 1b: Research, only when the dux asks a question ───────────
    let workBrief = praefectusBrief(payload, ws);
    if (payload.research) {
      // `.try`: research helps the work but never blocks it.
      const research = yield* agent.try("explorator", {
        project: payload.repoPath,
        title: `🔭 ${payload.taskKey} explorator`,
        brief: exploratorBrief(payload, payload.research),
        returns: ResearchReport,
        workspace: { type: "worktree" as const, baseRef: payload.baseRef, startFromOrigin: false },
        ...(payload.models?.explorator ? { model: payload.models.explorator } : {}),
        runtimeMode: "full-access",
        timeout: "1 hour",
      });
      if (research.outcome === "done") {
        // Without --force git refuses a changed worktree and the main checkout.
        const path = research.value.worktree;
        yield* step(
          "explorator-cleanup",
          { returns: Schema.Void },
          Effect.promise(() =>
            git(payload.repoPath, ["worktree", "remove", path], 120_000).then(
              () => undefined,
              () => undefined,
            ),
          ),
        );
      }
      const found =
        research.outcome === "done"
          ? [
              research.value.answer,
              "Claims:",
              ...research.value.claims.map((c) => `- ${c.claim} (${c.source})`),
              "Open:",
              ...(research.value.open.length > 0
                ? research.value.open.map((o) => `- ${o}`)
                : ["- none"]),
            ].join("\n")
          : `No research report: ${research.reason}`;
      yield* commentEffect(
        ws.cliPath,
        payload.taskKey,
        `[dux workflow 🦅] Research 🔭: ${payload.research}\n${found}`,
        "dux workflow 🦅",
      );
      workBrief += `\n\n## Research done for you\nCheck the source of any claim your work rests on.\n${found}`;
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

    const praefectusOptions = {
      project: payload.repoPath,
      title: `🛡️ ${payload.taskKey} praefectus`,
      brief: workBrief,
      returns: PraefectusReport,
      ...(praefectusThreadId
        ? { thread: praefectusThreadId }
        : {
            // Local ref: the dux fetches before starting, and work-in-progress
            // branches (rescued or unpushed) exist only locally.
            workspace: {
              type: "worktree" as const,
              baseRef: payload.baseRef,
              startFromOrigin: false,
            },
          }),
      // Model only applies to fresh threads — a continuing thread keeps
      // how it started (enforced by the runtime).
      ...(!praefectusThreadId && payload.models?.praefectus
        ? { model: payload.models.praefectus }
        : {}),
      runtimeMode: "full-access",
      timeout: "4 hours",
    };
    // `.try` returns a failure instead of pausing, so a quota error can move
    // to another provider.
    const first = yield* within(
      "praefecti",
      { limit: 4 },
      agent.try("praefectus", praefectusOptions),
    );

    let authorModel = payload.models?.praefectus;
    const fallbackModel = payload.models?.praefectusFallback;
    let praefectus;
    if (first.outcome === "done") {
      praefectus = first;
    } else if (fallbackModel && PROVIDER_LIMIT.test(first.reason)) {
      yield* commentEffect(
        ws.cliPath,
        payload.taskKey,
        `[dux workflow 🦅] Praefectus provider limit: ${first.reason}\n` +
          `Retrying on fallback ${fallbackModel.instanceId}/${fallbackModel.model}.`,
        "dux workflow 🦅",
      );
      authorModel = fallbackModel;
      // Fresh thread and worktree: a thread cannot change provider.
      praefectus = yield* within(
        "praefecti",
        { limit: 4 },
        agent("praefectus-fallback", {
          project: payload.repoPath,
          title: `🛡️ ${payload.taskKey} praefectus (fallback)`,
          brief:
            workBrief +
            "\n\nAn earlier attempt stopped on a provider limit. Check origin for a branch it pushed before starting over.",
          returns: PraefectusReport,
          workspace: { type: "worktree" as const, baseRef: payload.baseRef, startFromOrigin: false },
          model: fallbackModel,
          runtimeMode: "full-access",
          timeout: "4 hours",
        }),
      );
    } else {
      // Any other failure: ask once more; a second failure pauses the run.
      praefectus = yield* agent("praefectus-retry", {
        ...(first.thread ? { thread: first.thread } : praefectusOptions),
        brief: first.thread
          ? "Finish the task and call t3_submit_output with the result. Do not redo finished work."
          : praefectusOptions.brief,
        returns: PraefectusReport,
        timeout: "4 hours",
      });
    }

    // Update thread store (best-effort audit — must not block the pipeline).
    yield* step(
      "praefectus-thread-update",
      { returns: Schema.Void },
      Effect.gen(function* () {
        const rawThread = (praefectus as { thread?: unknown }).thread;
        const newThreadId =
          typeof rawThread === "string"
            ? rawThread
            : rawThread != null && typeof rawThread === "object" && "id" in rawThread
              ? String((rawThread as { id: unknown }).id)
              : null;
        if (newThreadId === null) return;
        if (shouldRotate || threadInfo === null) {
          yield* threadStore.set({
            threadId: newThreadId,
            tasksOnThread: 1,
            project: payload.project,
            createdAt: new Date().toISOString(),
          });
        } else {
          yield* threadStore.set({ ...threadInfo, tasksOnThread: threadInfo.tasksOnThread + 1 });
        }
      }),
    );

    let report = praefectus.value;

    // Blocked / needs decision: ask the rex. "resume" sends the same
    // praefectus thread back to work with the decision (recorded on the task).
    if (report.outcome === "blocked" || report.outcome === "needs decision") {
      yield* step(
        "decision-notice",
        { returns: Schema.Void },
        commentEffect(
          ws.cliPath,
          payload.taskKey,
          `[dux workflow 🦅] @coordinator Praefectus reports ${report.outcome}. Rex decision needed.\n` +
            `Outcome: ${report.outcome}\n${report.changed}\n${report.evidence}`,
          "dux workflow 🦅",
        ),
      );
      const answer = yield* ask("decision", {
        title: `${payload.taskKey}: ${report.outcome}`,
        choices: ["resume", "cancel"],
        data: { report },
        timeout: "2 days",
      });
      if (Option.isNone(answer) || answer.value.choice === "cancel") {
        return yield* stop(`Praefectus ${report.outcome}; rex cancelled.`);
      }
      const resumed = yield* agent("praefectus-resume", {
        thread: praefectus.thread,
        brief:
          `The rex chose to resume. Read the latest dux/rex comments on ${payload.taskKey} ` +
          `for the decision (bun run ${ws.cliPath} show ${payload.taskKey}), then finish the work ` +
          `under the same rules. Your LAST action is t3_submit_output with the same shape.`,
        returns: PraefectusReport,
        timeout: "4 hours",
      });
      report = resumed.value;
      if (report.outcome !== "done") {
        return yield* stop(`Praefectus still ${report.outcome} after resume.`);
      }
    }

    // ─── Gate 3: Workflow verifies the praefectus's worktree ────────────
    // Runs in the worktree the praefectus reported, at the reported head —
    // never the main checkout. One fix round on failure, then stop.
    const verifyIn = (name: string, worktree: string, head: string) =>
      step(
        name,
        { returns: Schema.Struct({ passed: Schema.Boolean, output: Schema.String }) },
        Effect.tryPromise(async () => {
          const actual = await git(worktree, ["rev-parse", "HEAD"]).catch(() => "");
          if (actual !== head) {
            return {
              passed: false,
              output: `worktree ${worktree} is at ${actual || "(unreadable)"}, report says ${head}`,
            };
          }
          return runVerifyCommand(worktree, payload.spec.verifyCommand);
        }),
      );

    let verify = yield* verifyIn("verify", report.worktree, report.head);
    if (!verify.passed) {
      const fix = yield* agent("praefectus-fix", {
        thread: praefectus.thread,
        brief:
          `The workflow's own verify failed in ${report.worktree} at ${report.head}.\n` +
          `Command: ${payload.spec.verifyCommand}\nOutput (tail):\n${verify.output}\n\n` +
          `Fix it, commit, push, and call t3_submit_output again with the same shape ` +
          `(new head). Same rules: foreground only, no reviews, no status changes.`,
        returns: PraefectusReport,
        timeout: "2 hours",
      });
      report = fix.value;
      verify = yield* verifyIn("verify-after-fix", report.worktree, report.head);
    }
    if (!verify.passed) {
      yield* commentEffect(
        ws.cliPath,
        payload.taskKey,
        `[dux 🦅] Verify FAILED in the praefectus worktree.\nCommand: ${payload.spec.verifyCommand}\nOutput:\n${verify.output}`,
        "dux workflow 🦅",
      );
      return yield* stop(`Verify failed: ${payload.spec.verifyCommand}`);
    }
    const reviews: string[] = [`workflow verify: pass at ${report.head.slice(0, 10)}`];
    yield* commentEffect(
      ws.cliPath,
      payload.taskKey,
      `[dux workflow 🦅] Verified ${report.head} — ${payload.spec.verifyCommand} passed. ` +
        `This is the one full check for this commit.\nOutput (tail):\n${verify.output.slice(-600)}`,
      "dux workflow 🦅",
    );

    // ─── Reviewer independence check ────────────────────────────────────
    // A reviewer that matches the author (possible after a fallback) is
    // swapped for the quaesitor's model.
    const provocatorModel =
      payload.models?.provocator &&
      authorModel &&
      payload.models.provocator.instanceId === authorModel.instanceId &&
      payload.models.provocator.model === authorModel.model
        ? payload.models.quaesitor
        : payload.models?.provocator;
    if (authorModel) {
      for (const role of ["quaesitor", "provocator"] as const) {
        const reviewer = role === "provocator" ? provocatorModel : payload.models?.[role];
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

    // Reviewers get their own worktree at the exact head under review. A fix
    // round moves the head, so every reviewed head is kept for cleanup.
    const reviewedHeads: string[] = [];
    const reviewWorkspace = () => {
      reviewedHeads.push(report.head);
      return { type: "worktree" as const, baseRef: report.head, startFromOrigin: false };
    };

    // ─── Gate 4: Quaesitor review (medium + high rigor) ─────────────────
    if (payload.spec.rigor === "medium" || payload.spec.rigor === "high") {
      // A rejection gets one fix round, the verify command and a second
      // review. A second rejection stops the run.
      const reviewOnce = (name: string, earlier: string) => {
        const options = {
          project: payload.repoPath,
          title: `⚖️ ${payload.taskKey} quaesitor`,
          brief:
            quaesitorBrief(
              {
                taskKey: payload.taskKey,
                branch: report.branch,
                mergeTarget,
                donePredicate: payload.spec.donePredicate,
                verifyCommand: payload.spec.verifyCommand,
              },
              report,
            ) + earlier,
          returns: ReviewVerdict,
          workspace: reviewWorkspace(),
          ...(payload.models?.quaesitor ? { model: payload.models.quaesitor } : {}),
          runtimeMode: "full-access" as const,
          timeout: "2 hours" as const,
        };
        const fallback = payload.models?.quaesitorFallback;
        if (!fallback) return agent(name, options);
        return Effect.gen(function* () {
          const first = yield* agent.try(name, options);
          if (first.outcome === "done") return first;
          const limited = PROVIDER_LIMIT.test(first.reason);
          yield* commentEffect(
            ws.cliPath,
            payload.taskKey,
            `[dux workflow 🦅] ${name} did not finish: ${first.reason}\n` +
              (limited ? `Retrying on ${fallback.instanceId}/${fallback.model}.` : "Asking once more."),
            "dux workflow 🦅",
          );
          // Any other failure is asked once more; a second one pauses the run.
          return yield* agent(`${name}-retry`, limited ? { ...options, model: fallback } : options);
        });
      };
      let review = yield* reviewOnce("quaesitor", "");
      // One fix round: the author answers the findings, then the full check.
      // Returns why the run must stop, or null.
      const fixRound = (suffix: string, findings: string, note: string) =>
        Effect.gen(function* () {
        yield* commentEffect(
          ws.cliPath,
          payload.taskKey,
          `[dux 🦅] Quaesitor ⚖️ rejected, ${note}:\n${findings}`,
          "dux workflow 🦅",
        );
        const fix = yield* agent(`praefectus-${suffix}`, {
          thread: praefectus.thread,
          brief:
            `The quaesitor rejected ${payload.taskKey} at ${report.head}.\n` +
            `Findings:\n${findings}\n\n` +
            `Fix what is real within the contract's scope, commit, push, and call t3_submit_output ` +
            `again with the same shape (new head). If a finding is wrong, say why in your evidence. ` +
            `Same rules: foreground only, no reviews, no status changes.`,
          returns: PraefectusReport,
          timeout: "2 hours",
        });
        if (fix.value.outcome !== "done") {
          return `Praefectus ${fix.value.outcome} on the review fix.`;
        }
        report = fix.value;
        const rechecked = yield* verifyIn(`verify-after-${suffix}`, report.worktree, report.head);
        if (!rechecked.passed) {
          yield* commentEffect(
            ws.cliPath,
            payload.taskKey,
            `[dux 🦅] Verify FAILED after the review fix.\nOutput:\n${rechecked.output}`,
            "dux workflow 🦅",
          );
          return `Verify failed after the review fix: ${payload.spec.verifyCommand}`;
        }
        reviews.push(`fix after quaesitor: verify pass at ${report.head.slice(0, 10)}`);
        return null;
        });
      if (review.value.verdict === "fail") {
        const findings = review.value.findings;
        const failed = yield* fixRound("review-fix", findings, "one fix round");
        if (failed) return yield* stop(failed);
        review = yield* reviewOnce(
          "quaesitor-recheck",
          `\n\nA first review rejected an earlier head with these findings; check each:\n${findings}\n` +
            `The author's answer: ${report.evidence}`,
        );
      }
      // Only small things left after the second review: fix them and go on (HOM-34).
      if (reviews.some((r) => r.startsWith("fix after quaesitor")) && review.value.verdict === "fail" && review.value.severity === "low") {
        const failed = yield* fixRound("small-fix", review.value.findings, "small findings only, last fix without another review");
        if (failed) return yield* stop(failed);
        review = { ...review, value: { ...review.value, verdict: "pass" as const } };
      }
      reviews.push(`quaesitor: ${review.value.verdict} (${review.value.severity})`);
      if (review.value.verdict === "fail") {
        yield* commentEffect(
          ws.cliPath,
          payload.taskKey,
          `[dux 🦅] Quaesitor ⚖️ rejected again:\n${review.value.findings}`,
          "dux workflow 🦅",
        );
        return yield* stop(`Quaesitor rejected twice: ${review.value.findings}`);
      }
      yield* commentEffect(
        ws.cliPath,
        payload.taskKey,
        `[dux 🦅] Quaesitor ⚖️ ${review.value.verdict} (${review.value.severity}):\n${review.value.findings}`,
        "dux workflow 🦅",
      );
    }

    // ─── Gate 5: Provocator adversarial pass (high rigor only) ──────────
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
        workspace: reviewWorkspace(),
        ...(provocatorModel ? { model: provocatorModel } : {}),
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
      yield* commentEffect(
        ws.cliPath,
        payload.taskKey,
        `[dux 🦅] Provocator 🥊 ${challenge.value.verdict} (${challenge.value.severity}):\n${challenge.value.findings}`,
        "dux workflow 🦅",
      );

      // A medium fail gets one fix round, checked by the verify command only.
      // High stopped above; low stays a note.
      if (challenge.value.verdict === "fail" && challenge.value.severity === "medium") {
        const fix = yield* agent("praefectus-challenge-fix", {
          thread: praefectus.thread,
          brief:
            `The provocator failed ${payload.taskKey} at ${report.head} (medium severity).\n` +
            `Findings:\n${challenge.value.findings}\n\n` +
            `Fix what is real within the contract's scope, commit, push, and call t3_submit_output ` +
            `again with the same shape (new head). If a finding is wrong, say why in your evidence. ` +
            `Same rules: foreground only, no reviews, no status changes.`,
          returns: PraefectusReport,
          timeout: "2 hours",
        });
        if (fix.value.outcome !== "done") {
          return yield* stop(`Praefectus ${fix.value.outcome} on the provocator fix.`);
        }
        report = fix.value;
        const rechecked = yield* verifyIn("verify-after-challenge", report.worktree, report.head);
        if (!rechecked.passed) {
          yield* commentEffect(
            ws.cliPath,
            payload.taskKey,
            `[dux 🦅] Verify FAILED after the provocator fix.\nOutput:\n${rechecked.output}`,
            "dux workflow 🦅",
          );
          return yield* stop(`Verify failed after the provocator fix: ${payload.spec.verifyCommand}`);
        }
        reviews.push(`fix after provocator: verify pass at ${report.head.slice(0, 10)}, not re-reviewed`);
      }
    }

    // ─── Gate 6: Hand to the dux, then rex merge approval ───────────────
    // Setting in_review wakes the dux thread. Only a run that needs the rex's
    // approval does that here; an automatic merge wakes the dux once, after it
    // has landed.
    yield* step(
      "in-review",
      { returns: Schema.Void },
      Effect.tryPromise(async () => {
        await postTaskComment(
          ws.cliPath,
          payload.taskKey,
          [
            payload.mergeApproval === "ask"
              ? `[dux workflow 🦅] Gates passed — awaiting rex merge approval.`
              : `[dux workflow 🦅] Gates passed — merging (merge is part of done).`,
            `Branch: ${report.branch} @ ${report.head}`,
            `Merge target: ${mergeTarget}`,
            `Gates: ${reviews.join(", ")}`,
            `Changed: ${report.changed}`,
            `Evidence: ${report.evidence}`,
          ].join("\n"),
          "dux workflow 🦅",
        );
        if (payload.mergeApproval === "ask") {
          await setStatus(ws.cliPath, payload.taskKey, "in_review");
        }
      }),
    );

    const askRex = payload.mergeApproval === "ask";
    const answer = !askRex
      ? Option.some({ choice: "merge" })
      : yield* ask("merge", {
      title: `Merge ${payload.taskKey} into ${mergeTarget}? (${payload.spec.rigor} rigor)`,
      choices: ["merge", "hold"],
      data: {
        taskKey: payload.taskKey,
        rigor: payload.spec.rigor,
        branch: report.branch,
        head: report.head,
        mergeTarget,
        changed: report.changed,
        evidence: report.evidence,
        reviews,
      },
      timeout: "2 days",
    });

    if (Option.isNone(answer) || (answer.value as { choice: string }).choice !== "merge") {
      return yield* stop("Rex held; no merge performed.");
    }

    // ─── Gate 7: Merge — fast-forward only, exactly the reviewed head ───
    // Pushes the reviewed commit to the target on origin. The remote refuses
    // a non-fast-forward, so nothing unreviewed lands and nothing is rewritten.
    const merged = yield* step(
      "land",
      { returns: Schema.Struct({ ok: Schema.Boolean, detail: Schema.String, head: Schema.String }) },
      Effect.tryPromise(() =>
        landOnTarget(report.worktree, mergeTarget, report.head, payload.spec.verifyCommand),
      ),
    );

    if (!merged.ok) {
      yield* commentEffect(
        ws.cliPath,
        payload.taskKey,
        `[dux 🦅] Rex approved merge, but it did not land: ${merged.detail}`,
        "dux workflow 🦅",
      );
      return yield* stop(`Merge failed: ${merged.detail}`);
    }

    // ─── Cleanup: worktrees and branches of the merged work ─────────────
    // Best effort: a failed cleanup is reported, never fails a landed merge.
    const cleanup = yield* step(
      "cleanup",
      { returns: Schema.Array(Schema.String) },
      Effect.tryPromise(() =>
        cleanupAfterMerge(payload.repoPath, [...reviewedHeads, report.head, merged.head], report.branch).catch((error: unknown) => [
          `cleanup failed: ${String((error as Error)?.message ?? error)}`,
        ]),
      ),
    );

    yield* commentEffect(
      ws.cliPath,
      payload.taskKey,
      `Cleanup:\n- ${cleanup.join("\n- ")}\n` +
      `[dux 🦅] ${askRex ? "Rex approved; merged" : "Merged (gates passed)"}. ${merged.detail}.\nGates: ${reviews.join(", ")}\n` +
        `No deploy. The dux decides whether the task is done or continues.`,
      "dux workflow 🦅",
    );

    if (!askRex) {
      yield* step(
        "hand-off",
        { returns: Schema.Void },
        Effect.tryPromise(() => setStatus(ws.cliPath, payload.taskKey, "in_review")),
      );
    }

    return {
      taskKey: payload.taskKey,
      outcome: "merged",
      rigor: payload.spec.rigor,
      reviews,
      approved: true,
    };
  }),
);
