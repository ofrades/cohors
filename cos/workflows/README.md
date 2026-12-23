# Workflows

Durable T3 Code workflows that enforce the hierarchy as code, not prose.

## dux.ts

The dux workflow — enforces the full pipeline:

```
Gate 1: Spec validation (falsifiable predicate; verify scripts must exist),
        Spec comment posted on the task, merge target resolved
Gate 1b: Research (only with `research` in the payload) — an explorator answers one question with sources; never blocks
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
        rebase, re-run verify, then push (a conflict in generated files alone is rebuilt; any other conflict or a failed verify stops)
After:  cleanup, then in_review wakes the dux once; a stopped or failed run wakes it through @coordinator
Outside: cohors-watch wakes the dux when T3 Code or the kernel killed the part that would have reported
```

The dux relays the merge ask to the rex in chat and answers it with
`t3 workflow signal`. The run never deploys and never marks the task done.

## Installation

Symlink the workflow into T3 Code's workflows directory:

```bash
ln -sfn $(pwd)/cos/workflows/dux.ts ~/.t3/workflows/dux.ts
```

After an edit, run `touch -h ~/.t3/workflows/dux.ts`. T3 Code keeps the old
version while any of its runs is unfinished, then loads the new one. No restart.
Check with `t3 workflow show <runId> --json` → `run.version`.
If it still refuses because an old run "has not ended", put the old file beside the
new one (`git show <commit>:cos/workflows/dux.ts > ~/.t3/workflows/dux-v25.ts`):
both versions load and new runs take the newest.

Install the watcher and the daily cleaning of `/tmp` (held in memory, so old
build output there gets agents killed):

```bash
mkdir -p ~/.config/user-tmpfiles.d
ln -sf $(pwd)/cos/systemd/cohors-tmp.conf ~/.config/user-tmpfiles.d/
systemctl --user link $(pwd)/cos/systemd/cohors-watch.service
systemctl --user enable --now $(pwd)/cos/systemd/cohors-watch.timer systemd-tmpfiles-clean.timer
```

`cos/bin/cohors-watch --dry-run` shows what it sees. The service file names the
checkout path: change it if yours differs.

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
| Praefectus rotation | `PRAEFECTUS_ROTATION_THRESHOLD` | `1` | Tasks per praefectus thread |
| Default base ref | `DEFAULT_BASE_REF` | `main` | Git ref for worktrees |

## Requirements

- T3 Code with Workflows enabled (Settings → Labs → Workflows)
- Bun runtime
- Node built-ins available in workflow sandbox (`node:child_process`, `node:fs`)
