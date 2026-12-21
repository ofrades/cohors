# Workflows

Durable T3 Code workflows that enforce the hierarchy as code, not prose.

## dux.ts

The dux workflow — enforces the full pipeline:

```
Gate 0: Rotation enforcement (after N completed tasks, asks rex)
Gate 1: Spec validation (falsifiable done predicate + verify command)
Gate 2: Praefectus agent (fresh thread per task, worktree isolation)
Gate 3: Quaesitor review (medium+high rigor)
Gate 4: Provocator adversarial pass (high rigor)
Gate 5: Final verification (high rigor — dux runs verify command)
Gate 6: Rex merge approval (ask, 2-day timeout)
```

## Installation

Symlink the workflow into T3 Code's workflows directory:

```bash
ln -sfn $(pwd)/cos/workflows/dux.ts ~/.t3/workflows/dux.ts
```

T3 Code watches `~/.t3/workflows/` and reloads on change.

## Configuration

Set environment variables (see `.env.example`):

| Variable | Default | Description |
|----------|---------|-------------|
| `TRACKER_CLI_PATH` | `./tracker/src/cli.ts` | Path to tracker CLI |
| `COS_ROOT` | `./cos` | Path to cos/ directory |
| `DUX_ROTATION_THRESHOLD` | `5` | Tasks before dux rotation required |
| `PRAEFECTUS_ROTATION_THRESHOLD` | `1` | Tasks per praefectus thread |

## Requirements

- T3 Code with Workflows enabled (Settings → Labs → Workflows)
- Bun runtime
- Node built-ins available in workflow sandbox (`node:child_process`)
