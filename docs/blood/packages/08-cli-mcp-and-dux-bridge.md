# Package 08: Single Binary (`cohors` / `home-tasks` CLI), Stdio MCP & `dux.ts` Bridge

- **Depends on:** Package `07` (`cohors_server` + all `libs/*`)
- **Can run in parallel with:** None (assembles the final binary and updates `dux.ts`)
- **Time limit:** 90 minutes

## Goal

Assemble the single compiled binary `cohors/cmd/cohors/` providing:
1. Full `home-tasks` CLI compatibility (all 32 commands, strict `ALLOWED_FLAGS`, exact stdout/`--json`/exit codes, attach-to-daemon via `ctl.sock` with direct-WAL fallback when daemon is stopped),
2. New `cohors` subcommands (`decision ask|list|show|resolve|wait`, `import-jsonl`, `service status|stop`, `mcp`),
3. Stdio MCP server (`cohors mcp`) built on Blood `0.0.25`'s `pkg/mcp` + `pkg/mcp/stdio`,
4. Thin `cos/workflows/dux.ts` bridge so `dux.ts` creates rex inbox items for `ask("decision")` and `ask("merge")` (bound to `runId` and `report.head`) while remaining 100% compatible with T3 Code's workflow runtime.

## Mandatory Pre-Reading (Read First!)

1. `/home/ofrades/.cache/checkouts-cohors/blood/skills/blood/SKILL.md` and `/home/ofrades/.cache/checkouts-cohors/blood/pkg/mcp/README.md`
2. `docs/blood/findings/04-cohors-current-audit.md` (§2 complete CLI table & strict `ALLOWED_FLAGS`, §6 `dux.ts` callers)
3. `tracker/src/cli.ts` (exact CLI behavior, error messages, exit codes, `open` command)
4. `cos/workflows/dux.ts:55-65,184-205,425-435,855-895,1165-1220`
5. `cohors/libs/server/ipc.blood` and `daemon.blood` (Package 07)

## Safety Rules (Strict)

- Never modify `~/.local/bin/home-tasks` or live systemd units (Package 09 handles install/cutover).
- Never touch live port `4680`, `~/Work/scratch/cohors-public/tracker/data`, or `inbox.env`.
- `cohors mcp` MUST be stdio-only (no network MCP port) and never write non-protocol bytes to stdout.
- Keep `dux.ts` changes strictly additive and non-breaking (best-effort inbox registration so workflow never crashes if daemon is temporarily stopped!).

## Files You May Create / Change

- `cohors/workspace.blood` (add `"cmd/*"` to `members` + any root `grants` needed by `http`/`mcp`)
- `cohors/cmd/cohors/package.blood`
- `cohors/cmd/cohors/main.blood` (entrypoint: `argv[0]` / subcommand dispatch)
- `cohors/cmd/cohors/cli.blood` (all 32 `home-tasks` verbs + strict `ALLOWED_FLAGS` + `decision` + `import-jsonl` + `service` verbs, attach-or-direct transport)
- `cohors/cmd/cohors/mcp_server.blood` (stdio MCP server using `pkg/mcp` + `pkg/mcp/stdio`, attach-or-lend against `ctl.sock`/WAL)
- `cohors/cmd/cohors/cli_tests.blood`
- `cos/workflows/dux.ts` (minimal seam update: support `TRACKER_BIN` / `home-tasks` binary in addition to `bun run cli.ts`, plus best-effort `cohors decision ask` right before `ask("decision")` and `ask("merge")`)

## Exact Interface to Neighbours

### 1. Binary & Symlink Dispatch (`cohors/cmd/cohors/`)
- Single release binary `cohors`. When invoked via symlink named `home-tasks` or directly as `cohors`, all 32 `home-tasks` commands work identically (`list`, `overview`, `show`, `board`, `counts`, `create`, `update`, `comment`, `coordinator status|login|catch-up|catchup|flush|logout`, `inbox status|show|pull|triage|answer`, `attach`, `project|projects list|create|delete`, `label|labels list|create`, `onboarding pending|clear`, `resolve-models`, `group-workflows`, `export`, `serve`, `open`, `init`, `help`).
- Additional `cohors` subcommands:
  - `cohors import-jsonl <FILE> [--verify]` (imports JSONL into SQLite; `--verify` re-exports and asserts 100% row-count & canonical match)
  - `cohors decision ask --kind decision|merge_approval|fyi --title "..." [--task KEY] [--run-id ID] [--ask-name NAME] [--reply-thread THREAD_ID] [--head SHA] [--choices a,b] [--expires-in-hours 48] [--summary "..."] [--json]`
  - `cohors decision list [--state open|all] [--kind ...] [--json]`
  - `cohors decision show <ID> [--json]`
  - `cohors decision resolve <ID> --choice <C> [--note "..."] [--head SHA] [--json]` (refuses agent shells!)
  - `cohors decision wait <ID> [--timeout 3600] [--json]`
  - `cohors service status [--json]` / `cohors service stop`
  - `cohors mcp [--read-only]`
- **Strict flag validation:** Preserves `ALLOWED_FLAGS` per command; unknown flag exits `1` with `error: Unknown flag --<x> for '<cmd>'. Allowed flags: ...`.
- **Attach-or-direct:** Probes `ctl.sock` from `<dataDir>/service.json` first. If daemon is live, sends JSON-line RPC over `ctl.sock`. If daemon is not running, opens SQLite WAL directly (except `decision wait` and `service stop`, which require a live daemon).

### 2. Stdio MCP Server (`cohors mcp`)
Built on `pkg/mcp` + `pkg/mcp/stdio` (`Dep { name: "mcp", source: .Blood }`, `Dep { name: "mcp.stdio", source: .Blood, caps: [.Stdio] }`). Exposes tools:
- Read tools (always enabled): `cohors_list_tasks`, `cohors_show_task`, `cohors_counts`, `cohors_overview`, `cohors_list_decisions`
- Write tools (disabled when `--read-only`): `cohors_create_task`, `cohors_update_task`, `cohors_add_comment`, `cohors_ask_decision`
- Every write tool runs with `caller.is_owner = false` (enforcing agent identity & status guards — MCP agents can never forge owner comments or resolve rex inbox decisions!).

### 3. `cos/workflows/dux.ts` Minimal Bridge
- Support `process.env.TRACKER_BIN` (if set, exec `<TRACKER_BIN> ...` directly instead of `bun run <cliPath> ...`).
- Right before `yield* ask("decision", ...)` and `yield* ask("merge", ...)`, call `cohors decision ask` (best-effort `try/catch`, passing `taskKey`, `runId`, `askName`, `head: report.head`, `choices`, 48h expiry) so the item lands in the rex inbox + triggers an Omarchy notification automatically!

## Tests to Write (`cohors/cmd/cohors/cli_tests.blood`)

- Strict flag validation tests for every command group (ported from `tracker/src/cli-flags.test.ts`).
- End-to-end CLI tests in `TempDir`: `init` -> `project create` -> `create` -> `comment` (`Spec:`) -> `update --status in_progress` -> `list` -> `show` -> `export` -> `import-jsonl --verify`.
- `decision ask` -> `decision list` -> `decision resolve` (owner succeeds; agent shell refused; stale head refused).
- MCP protocol tests driving `mcp.Session` directly with JSON-RPC frames (`initialize` / `2026-07-28` `server/discover`, `tools/list`, `tools/call` for `cohors_list_tasks` and `cohors_add_comment`, verifying `--read-only` hides write tools and agent guard blocks owner forgery).

## Proof Command

```bash
cd cohors && \
  ../scripts/blood.sh check && \
  ../scripts/blood.sh lint && \
  ../scripts/blood.sh test && \
  ../scripts/blood.sh build cohors_cli.main -o build/cohors && \
  ./build/cohors --help
```
Done when check, lint (0 findings), all workspace tests pass, and release binary `cohors/build/cohors` builds cleanly.
