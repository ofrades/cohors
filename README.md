# Cohors — Multi-Agent Coordination for AI Coding

A Roman-hierarchy multi-agent system for coordinating AI coding agents across repositories. Inspired by Antigravity's `/teamwork` Sentinel pattern, built on T3 Code's orchestration primitives.

## The Hierarchy

```
rex 👑 (you, the owner)
  └── dux 🦅 (coordinator — one per campaign)
        ├── praefectus 🛡️ (per-repo orchestrator)
        │     └── miles ⚔️ (worker — does the actual coding)
        ├── quaesitor ⚖️ (independent reviewer)
        ├── provocator 🥊 (adversarial challenger)
        └── explorator 🔭 (read-only scout)
```

| Role | Latin | Responsibility |
|------|-------|---------------|
| **Rex** | King | You. Sets direction, approves merges. |
| **Dux** | Leader | Coordinates across all repos. Writes specs, routes work. |
| **Praefectus** | Prefect | Owns one repo. Refines specs into contracts, does the work. |
| **Miles** | Soldier | Executes specific coding tasks via delegation. |
| **Quaesitor** | Examiner | Independent code review. Different model family. |
| **Provocator** | Challenger | Adversarial testing. Tries to break the implementation. |
| **Explorator** | Scout | Read-only reconnaissance before work begins. |
| **Artifex** | Craftsman | UI/creative work: design, polish, UX copy. |

## How It Works

Every task flows through an artifact chain:

```
Spec (dux writes)
  ├── scope: what to do
  ├── donePredicate: falsifiable true/false condition
  ├── verifyCommand: how to prove it works
  ├── rigor: low | medium | high
  └── constraints: boundaries
        ↓
Contract (praefectus refines)
  └── adds: files, branch, implementation plan
        ↓
Work (praefectus / miles)
        ↓
Review gates (depending on rigor)
  ├── low:    none — direct to merge approval
  ├── medium: quaesitor review
  └── high:   quaesitor + provocator + dux final-verify
        ↓
Rex merge approval 👑
```

### Rigor Levels

| Rigor | Gates | When to use |
|-------|-------|-------------|
| `low` | Rex merge only | Typos, docs, trivial changes |
| `medium` | Quaesitor + rex | Features, refactors, bug fixes |
| `high` | Quaesitor + provocator + final-verify + rex | Auth, payments, infra, data models |

## Components

```
cos/                          Coordination system
├── roles/
│   ├── dux/SKILL.md          Dux role definition
│   └── praefectus/SKILL.md   Praefectus role definition
├── workflows/
│   └── dux.ts                Durable workflow (7 gates, enforced as code)
├── operating-model.md        How the parts fit together
├── routing/policy.md         Model routing guidelines
└── templates/                Repo brief and spec templates

tracker/                      Task tracker (CLI + board UI)
├── src/
│   ├── cli.ts                Task CRUD, comments, status guards
│   ├── config.ts             Runtime config (read/write config.json)
│   ├── data.ts               Storage layer with rigor extraction
│   ├── types.ts              Task, Comment, TaskSummary types
│   ├── guards.ts             Status transition guards
│   ├── board.html            Real-time board UI + settings page
│   ├── serve.ts              HTTP server + API routes
│   └── overview.ts           Campaign overview
└── src/*.test.ts             127 tests
```

## Quick Start

### Set up with your agent

If you already run T3 Code, paste this prompt into an agent session on the target machine:

```text
Set up Cohors (https://github.com/ofrades/cohors) on this machine.

1. Check prerequisites: `bun`, `t3` (with workflows enabled in Labs), `git`/`gh`, and `tailscale` (optional). Check if port 4680 is free (pick another if taken) and inspect any existing `tailscale serve status` routes so you do not overwrite them.
2. Clone the repo (e.g. to `~/Work/cohors` or wherever personal repos live here). Do not copy `tracker/data/`, `.env`, or `tracker/thread-sources.json` from another machine.
3. Run `cd tracker && bun install && bun test` and confirm all tests pass.
4. Create `.env` from `.env.example` (defaults work when `WORKSPACE_ROOT=.`).
5. Create `tracker/thread-sources.json` from `tracker/thread-sources.example.json` using this machine's actual T3 project paths and short uppercase prefixes (list my T3 projects or ask me which repos to include). Keep `tracker/thread-sources.json` untracked.
6. Symlink:
   - `~/.local/bin/home-tasks` -> `<repo>/tracker/bin/home-tasks`
   - `~/.t3/workflows/dux.ts` -> `<repo>/cos/workflows/dux.ts`
7. Query live T3 capabilities (`orchestrator_capabilities`) and save `{"savedAt": "<ISO>", "providers": [...]}` to `tracker/data/capabilities.json` (include only enabled providers where `canRunChildTask` is true, or keep them accurately flagged so disabled providers are not offered).
8. Propose a concrete per-role model routing table for `tracker/data/config.json` based on the enabled providers/models here (see `cos/routing/policy.md`): make sure `quaesitor` and `provocator` do not share `praefectus`'s exact `instanceId` + `model`. Ask before locking it in if multiple good options exist, or leave `routing: {}` for onboarding.
9. Set up a systemd user service (`~/.config/systemd/user/home-tasks.service`) running `<repo>/tracker/bin/home-tasks serve --port 4680` with `~/.local/bin` and Bun's shims on `PATH` so `t3` is found. Enable and start it.
10. If I asked for Tailscale access, run `tailscale serve --bg --set-path / 4680` (check existing `tailscale serve status` first so existing subpaths or other ports stay intact).
11. Check that GET requests to `/`, `/api/board`, `/api/capabilities` and `/api/config` return 200. Verify `home-tasks list`, `t3 workflow list` and a clean `git status`. Report which providers/models are enabled, the repos configured in `thread-sources.json`, and the board URL.
```

### Prerequisites

- [T3 Code](https://github.com/t3dotgg/t3code) with workflows enabled (Labs)
- [Bun](https://bun.sh) runtime
- [Tailscale](https://tailscale.com) (optional — for remote board access via `tailscale serve`)

### Setup

```bash
# Clone the repo
 git clone <your-fork> cohors
 cd cohors

# Install tracker dependencies
 cd tracker && bun install

# Configure paths and per-machine thread sources
 cp .env.example .env
 cp tracker/thread-sources.example.json tracker/thread-sources.json
 # Edit .env and tracker/thread-sources.json with your local paths

# Symlink CLI and workflow
 ln -sfn "$(pwd)/tracker/bin/home-tasks" ~/.local/bin/home-tasks
 ln -sfn "$(pwd)/cos/workflows/dux.ts" ~/.t3/workflows/dux.ts

# Run tests
 cd tracker && bun test
```

### Usage

1. **Create a task** in the tracker:
   ```bash
   bun run tracker/src/cli.ts create --title "Add auth" --project myrepo
   ```

2. **Write a Spec** as the dux (post as a comment):
   ```bash
   bun run tracker/src/cli.ts comment PROJ-1 --body "Spec: scope=..., donePredicate=..., verifyCommand=..., rigor=high" --author "dux 🦅" --kind agent
   ```

3. **Start the workflow**:
   ```bash
   t3 workflow start dux --payload '{"taskKey":"PROJ-1","project":"myrepo","repoPath":"/path/to/repo","baseRef":"main","spec":{...}}'
   ```

4. **Approve the merge** when the rex prompt appears.

## Status Guards

The tracker CLI enforces artifact discipline:

| Transition | Requires |
|------------|----------|
| → `in_progress` | Spec comment on task |
| → `in_review` | Contract comment on task |
| → `done` | Registered dux thread or owner |

Use `--force` to bypass Spec/Contract guards (not the done guard):

```bash
bun run tracker/src/cli.ts update PROJ-1 --status in_review --force
```

## Configuration

Config has two layers:

**Install-time** (`.env`, set once during setup):

| Variable | Default | Description |
|----------|---------|-------------|
| `TRACKER_CLI_PATH` | `./tracker/src/cli.ts` | Path to tracker CLI |
| `WORKSPACE_ROOT` | `.` | Root for relative paths |
| `COS_ROOT` | `./cos` | Path to cos/ directory |

**Runtime** (editable via the board's **Settings** page, stored in `tracker/data/config.json`):

| Setting | Default | Description |
|---------|---------|-------------|
| Dux rotation threshold | `5` | Tasks before dux context rotation is required |
| Praefectus rotation | `1` | Tasks per praefectus thread (1 = fresh per task) |
| Default base ref | `main` | Git ref for worktree creation |
| Board refresh interval | `30s` | Auto-refresh interval for the board UI |
| Model routing | empty | Concrete per-role provider/model/option selections (filled via onboarding or Settings UI) — see `cos/routing/policy.md` |

Environment variables (`DUX_ROTATION_THRESHOLD`, `PRAEFECTUS_ROTATION_THRESHOLD`, `DEFAULT_BASE_REF`) override file config values. The workflow reads `config.json` at startup.

### Board UI

```bash
# Local only
bun run tracker/src/cli.ts serve --port 4680 --open

# Exposed on your tailnet (requires Tailscale; use --set-path / if you already serve other subpaths)
tailscale serve --bg --set-path / 4680
```

The board shows live task status, agent threads, and provides a Settings page for runtime config.

## Design Principles

1. **Safety from gates, not restrictions.** Agents run with `full-access` to avoid approval fatigue. Safety comes from the workflow's sequential gates, not runtime permission prompts.

2. **Artifacts over memory.** Every task is self-contained via tracker comments (Spec → Contract → State of play). Praefectus threads rotate after each task because context lives in artifacts, not conversation history.

3. **Falsifiable done predicates.** A spec is rejected if the done predicate can't be stated as true/false. "Make it better" is rejected; "tests pass" is accepted.

4. **Adversarial review at high rigor.** The provocator's job is to break the implementation, not confirm it works. Different model family from the author.

5. **Human merge approval.** No workflow merges without explicit rex approval, regardless of rigor level.

## License

MIT
