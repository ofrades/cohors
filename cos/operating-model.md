# Operating model

A multi-repo coordination system using a Roman military hierarchy. One **dux** 🦅 coordinates across all repos, with a **praefectus** 🛡️ per repo doing the work.

```
rex 👑 ──► dux 🦅 (one session, the only rex-facing surface)
            ├─ answers in place
            ├─ delegates to praefectus 🛡️ ── repo worktree ── Summary / Decision ─┐
            ├─ delegates to praefectus 🛡️ ── repo worktree ── Summary / Decision ─┤
            └─ verifies evidence, merges, sets done                               │
                                                                                  ▼
          tracker overview: awaiting the dux · waiting on you · review · running · next
```

## Parts

| Part | What it is | Where it lives |
|---|---|---|
| 👑 Rex | The owner. The only human. Sets direction, approves irreversible actions. | — |
| 🦅 Dux | The one conversation the rex talks to. Routes, delegates, verifies, merges, settles. | `roles/dux/SKILL.md` |
| 🛡️ Praefectus | One per repo. Turns a task into a contract, runs shell work, delegates judgment, hands off. | `roles/praefectus/SKILL.md` |
| ⚔️ Miles | A delegated child: one brief, no history, a structured return. Template in dux SKILL.md. | `delegate_task` brief |
| ⚖️ Quaesitor | Independent reviewer. Different model family from the author. | `delegate_task` brief |
| 🥊 Provocator | Adversarial reviewer (high-rigor tasks). Tries to break the code. | `delegate_task` brief |
| 🔭 Explorator | Read-only scout. Surveys codebase, traces call chains, evaluates approaches. | `delegate_task` brief |
| 🎨 Artifex | UI/creative specialist. Interface design, visual polish, UX copy, theming, motion. | `delegate_task` brief |
| Memory | Distilled rex-wide preferences and per-repo invariants. | `preferences.md` |
| Routing | Model routing bands and rotation guidelines. | `routing/policy.md` |
| Tracker | Tasks: backlog, history, the key that links threads, the durable wake. | `tracker/` |

## Flow

1. The rex sends the dux anything. It answers in place, or — for new work — creates a task, writes a **spec** as the first task comment (`Spec: scope, done predicate, rigor, constraints`), and delegates to the praefectus for that repo. Large or ambiguous work is split into smaller keyed tasks first, each with its own spec.
2. The praefectus reads the spec, refines it into the full **contract** as a task comment (scope, done predicate, rigor, files, verify command, branch). For multi-milestone tasks, the contract includes a **plan** (milestone roadmap with per-milestone done predicates). The praefectus does what a shell command can do, delegates judgment work, runs the checks, and posts the report. As milestones complete, it posts **progress** comments (`State of play: done / doing / next / branch / open questions`). It sets `in_review` or reports `Outcome: blocked | needs decision`.
3. From praefectus to dux goes only a **Summary** or a **Decision**. Everything else stops at the praefectus.
4. The dux verifies the evidence, checks the contract's **rigor** level, delegates an independent cross-family review (⚖️ quaesitor) when the change warrants it — plus an adversarial pass (🥊 provocator) for high-rigor tasks. For `high` rigor, the dux runs the **done predicate itself** against the real artifact before merging. Then merges, sets `done`.

**Structured artifacts** (all live as task comments, durable outside any thread):
- **Spec** (request artifact) — written by the dux: scope, done predicate, rigor, constraints
- **Contract + Plan** (plan artifact) — written by the praefectus: full contract, milestone roadmap
- **State of play** (progress artifact) — written by the praefectus at milestone boundaries: done / doing / next / branch / open questions

Agent status changes happen only at boundaries: `in_progress` when work starts, `in_review` at hand-off, `done` at merge.

## Concurrency

- At most four praefecti running globally; read-only design, audit and review may run alongside.
- At most one e2e or deploy praefectus per repo at a time.
- Per praefectus: at most four builders and two quaesitores at a time.
- At most eight live ⚔️ milites globally.
- **File ownership:** each ⚔️ miles has exclusive write access to its assigned files. No two milites edit the same file simultaneously. The praefectus sequences units that need the same file.

## Context and rotation

The invariant: nothing durable lives only in a thread. A fresh session resumes from the tracker.

**Praefectus rotation (workflow-managed):** each task gets a fresh praefectus thread — no context carryover between tasks. The workflow stores the latest thread ID per project for audit. The rotation threshold is configurable (`PRAEFECTUS_ROTATION_THRESHOLD`, default 1 = fresh thread per task).

**Dux rotation (enforced by workflow):** the dux thread also accumulates context. The workflow tracks completed tasks in a durable counter. After N completions (configurable, default 5), the next run asks the rex to rotate before proceeding — hard enforcement, not a suggestion. The rex can override but it's a conscious choice.

**Self-succession (milestone boundaries):** within a multi-milestone task, the praefectus hands off to a fresh successor at each milestone boundary via `State of play` comments. The successor resumes from the task comments, not from conversation history.

## Workflow enforcement

The durable workflow (`cos/workflows/dux.ts`) enforces the pipeline as code with 7 gates:

1. **Rotation check** — enforce dux context rotation after N tasks
2. **Spec validation** — reject non-falsifiable done predicates
3. **Praefectus** — spawn worker with spec, collect report
4. **Quaesitor** — independent review (medium + high rigor)
5. **Provocator** — adversarial pass (high rigor only)
6. **Final verify** — dux runs done predicate (high rigor only)
7. **Rex merge approval** — human gate before merge

All agents run with `full-access` runtime mode. Safety comes from the sequential workflow gates, not from runtime permission restrictions.
