# Package 09: Single `cohors` Binary, Stdio `pkg/mcp` & Throwaway Legacy Importer

- **Wave:** 4
- **Depends on:** Package `08` (`cohors_server` + all `libs/*`)
- **Can run in parallel with:** None
- **Time limit:** 90 minutes

## Goal

Assemble:
1. The single release binary `cohors/cmd/cohors/` implementing the clean new `cohors` CLI (`PLAN.md` §2 — zero `home-tasks` alias/symlink/flags!), attach-to-daemon via `ctl.sock` only (the CLI never opens the database), AND built-in stdio MCP server (`cohors mcp` via Blood `0.0.25`'s `pkg/mcp` + `pkg/mcp/stdio`).
2. A **separate throwaway tool** `cohors/tools/import_legacy/` (never linked into `cmd/cohors`, deleted after the rex accepts the switch!) that performs a one-time lossless migration from `tracker.jsonl` + `blobs/` + `config.json` + `coordinator.json` + `inbox/*.json` into `cohors.db` with exact per-table counts and field-by-field SHA-256 content verification!

## Mandatory Pre-Reading (Read First!)

1. `~/.cache/checkouts-cohors/blood/skills/blood/SKILL.md` and `~/.cache/checkouts-cohors/blood/pkg/mcp/README.md`
2. `docs/blood/PLAN.md` (§2 Clean `cohors` Command Set, §5 One-Time Import)
3. `cohors/libs/server/ipc.blood` and `daemon.blood` (Package `08`)
4. `tracker/src/data.ts:41-193` (read-only reference for legacy JSONL field names — used ONLY by `tools/import_legacy/`)

## Safety Rules (Strict)

- **Zero `home-tasks` names, aliases, symlinks, or `HOME_TASKS_*` env vars anywhere in `cmd/cohors/`.**
- **Keep `tools/import_legacy/` strictly separate from `cmd/cohors/`** — `cohors` itself has NO JSONL code and NO `export`/`import-jsonl` command!
- `cohors mcp` MUST be stdio-only (no network MCP port) and never print non-protocol text to stdout.
- Never touch live `~/Work/scratch/cohors-public/tracker/data` or `~/.local/bin/`.

## Files You May Create / Change

- `cohors/workspace.blood` (add `"cmd/*"`, `"tools/*"` to `members` + root `grants` for `http`/`mcp`)
- `cohors/cmd/cohors/package.blood` (`name: "cohors"`, `entry: "cohors.main"`, deps: `cohors_*` + `mcp` + `mcp.stdio`)
- `cohors/cmd/cohors/main.blood` (clean CLI router with strict per-command `ALLOWED_FLAGS`: `task`, `overview`, `board`, `counts`, `project`, `label`, `dux`, `run`, `inbox`, `feedback`, `config`, `serve`, `open`, `init`, `backup`, `mcp`, `help`)
- `cohors/cmd/cohors/mcp_server.blood` (`cohors mcp [--read-only]` on `pkg/mcp` + `pkg/mcp/stdio`, attach-to-`ctl.sock` or short-lived WAL read)
- `cohors/cmd/cohors/cli_tests.blood`
- `cohors/tools/import_legacy/package.blood`, `main.blood`, `import_tests.blood` (standalone throwaway importer binary `cohors-import-legacy`, deleted post-switch!)

## Exact Interface to Neighbours

### 1. Clean `cohors` CLI (`cmd/cohors/`)
Matches `PLAN.md` §2 table 1:1 with strict unknown-flag refusal (exit `1` + allowed flags hint):
- `cohors task list|show|new|edit|move|comment|attach`
- `cohors overview|board|counts`
- `cohors project list|new|rm` · `cohors label list|new`
- `cohors dux status|login|catch-up|logout|group`
- `cohors run start|list|show|cancel` (Blood `dux` gate runs!)
- `cohors inbox ask|list|show|resolve|wait` (Rex decision inbox; `resolve` refuses agent shells!)
- `cohors feedback status|show|pull|triage|reply`
- `cohors config onboarding pending|clear` · `cohors config models`
- `cohors serve [--port 4680] [--open] [--tailscale]` · `cohors open [KEY]` · `cohors init` · `cohors backup <PATH>` · `cohors mcp [--read-only]`
- **Service only:** every command goes through `$XDG_RUNTIME_DIR/cohors/ctl.sock`. Only the service opens `cohors.db`. Two processes opening it at the same moment fail with `Error.Busy` at once: `set_busy_timeout` does not cover the open itself (dux check, 28 Dec: about half of 16 tries had at least one refused; no data was harmed). If the socket does not answer, start `cohors.service` with `systemctl --user start`, wait up to 5 s, retry once, then exit 1 with one clear line. Test: 50 commands started at the same time all succeed, also when the service was stopped before.

### 2. Stdio MCP (`cohors mcp`)
Built on `pkg/mcp` + `pkg/mcp/stdio` (supporting `2025-06-18`, `2025-11-25`, `2026-07-28`):
- Read tools: `cohors_task_list`, `cohors_task_show`, `cohors_counts`, `cohors_overview`, `cohors_inbox_list`, `cohors_run_list`
- Write tools (hidden with `--read-only`; always run with `is_owner = false`): `cohors_task_new`, `cohors_task_move`, `cohors_task_comment`, `cohors_inbox_ask`

### 3. Throwaway One-Time Importer (`tools/import_legacy/`)
- `cohors-import-legacy --from <legacy_data_dir> --to <new_cohors_data_dir>`:
  1. Fails closed if `<new_cohors_data_dir>/cohors.db` already exists.
  2. Imports all 10 tables from `<legacy_data_dir>/tracker.jsonl` (`PRAGMA foreign_keys = OFF` during raw load, then restores `ON`), migrates `coordinator.json`, `config.json`, `onboarding-queue.json` into `kv_meta`, copies `blobs/` and `0600` `inbox/*.json` originals into `feedback/`.
  3. **Content verification pass:** re-reads every imported row from `cohors.db`, computes per-table counts + canonical SHA-256 content digest across every column of all 10 tables, compares against the source `tracker.jsonl` digest, and exits `0` printing `IMPORT_VERIFIED` ONLY on 100% exact match!

## Tests to Write

- `cli_tests.blood`: strict flag rejection for every command group; end-to-end `init -> project new -> task new -> task comment Spec: -> task move in_progress -> task list -> backup`; `inbox ask -> resolve` (agent shell refused, stale head refused); `mcp.Session` JSON-RPC tests (`initialize`, `2026-07-28` `server/discover`, `tools/list`, `tools/call`, `--read-only` check).
- `import_tests.blood`: synthetic 10-table legacy dir + `blobs/` + `config.json` -> `cohors-import-legacy` -> asserts `IMPORT_VERIFIED`, exact counts, exact blob bytes, and fails closed if target DB already exists or a row is corrupted.

## Proof Command

```bash
cd cohors && \
  ../scripts/blood.sh check && \
  ../scripts/blood.sh lint && \
  ../scripts/blood.sh test && \
  ../scripts/blood.sh build cohors.main -o build/cohors && \
  ../scripts/blood.sh build import_legacy.main -o build/cohors-import-legacy && \
  ./build/cohors --help
```
Done when check, lint (0 findings), all workspace tests pass, and both release binaries build cleanly (linking zero C libraries beyond `libc`/`libm`).
