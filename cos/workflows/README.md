# Workflows

Durable T3 Code workflows that enforce the hierarchy as code, not prose.

## dux.ts

The dux workflow — enforces the full pipeline:

```
Gate 0: Rotation enforcement (after N completed tasks, asks rex)
Gate 1: Spec validation (falsifiable predicate; verify scripts must exist),
        Spec comment posted on the task, merge target resolved
Gate 2: Praefectus agent (fresh worktree from the LOCAL baseRef). Work only:
        no reviews, no status changes, foreground only; reports head + worktree.
        Blocked/needs decision → rex ask; "resume" sends the same thread back.
Gate 3: Workflow verify in the praefectus worktree at the reported head
        (one fix round on the same thread, then stop)
Gate 4: Quaesitor review (medium+high) — own worktree at the head; a rejection
        gets one fix round, verify and a second review
Gate 5: Provocator adversarial pass (high) — own worktree at the head; a medium fail gets one fix round + verify
Gate 6: in_review wakes the dux only for a merge ask (mergeApproval = "ask")
Gate 7: Merge — fast-forward push of the verified head; if the target moved,
        rebase, re-run verify, then push (conflict or failed verify stops)
After:  cleanup, then in_review wakes the dux once; a stopped or failed run wakes it through @coordinator
```

The dux relays the merge ask to the rex in chat and answers it with
`t3 workflow signal`. The run never deploys and never marks the task done.

## Installation

Symlink the workflow into T3 Code's workflows directory:

```bash
ln -sfn $(pwd)/cos/workflows/dux.ts ~/.t3/workflows/dux.ts
```

**Important: T3 Code caches workflow definitions at server startup. After
editing a workflow file, fully quit and reopen T3 Code (the desktop app
hosts the server) — the file watcher does not reliably reload on a
long-running server. Verify the loaded version with
`t3 workflow show <runId> --json` → `run.version`.**

## Payload

```json
{
  "taskKey": "HOM-10",
  "project": "cohors",
  "workspaceRoot": "/abs/path/to/workspace",
  "repoPath": "/abs/path/to/target-repo",
  "baseRef": "main",
  "spec": {
    "scope": "...",
    "donePredicate": "...",
    "verifyCommand": "...",
    "rigor": "medium",
    "constraints": "..."
  },
  "models": {
    "praefectus": { "instanceId": "antigravity", "model": "gemini-helium", "options": [{ "id": "thought_level", "value": "high" }] }
  }
}
```

- `workspaceRoot` — coordination workspace; tracker CLI, `cos/`, and
  `config.json` derive from it (the sandbox runs on the server and cannot
  resolve relative paths).
- `repoPath` — target repo for the agent project, worktree, and verify cwd.
  The target repo must be registered as a T3 project (`t3 project add <path>`).
- `models` — optional; built by `home-tasks resolve-models`. The payload
  field is `instanceId` (verified against the nightly runtime source:
  WorkflowAgentThreads.start reads `n.model.instanceId`).

## Configuration

**Install-time paths** (`.env`, set once):

| Variable | Default | Description |
|----------|---------|-------------|
| `TRACKER_CLI_PATH` | `./tracker/src/cli.ts` | Path to tracker CLI |
| `COS_ROOT` | `./cos` | Path to cos/ directory |
| `WORKSPACE_ROOT` | `.` | Root for resolving config.json |

**Runtime thresholds** — read from `tracker/data/config.json` (editable via
the board's Settings page), with env vars as override:

| Setting | Env var override | Default | Description |
|---------|-----------------|---------|-------------|
| Dux rotation threshold | `DUX_ROTATION_THRESHOLD` | `5` | Tasks before dux rotation required |
| Praefectus rotation | `PRAEFECTUS_ROTATION_THRESHOLD` | `1` | Tasks per praefectus thread |
| Default base ref | `DEFAULT_BASE_REF` | `main` | Git ref for worktrees |

## Requirements

- T3 Code with Workflows enabled (Settings → Labs → Workflows)
- Bun runtime
- Node built-ins available in workflow sandbox (`node:child_process`, `node:fs`)
