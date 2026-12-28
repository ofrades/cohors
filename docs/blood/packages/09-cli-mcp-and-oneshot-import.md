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
- `cohors/cmd/cohors/main.blood` (clean CLI router with strict per-command `ALLOWED_FLAGS`: `peer`, `conflict`, `task`, `overview`, `board`, `counts`, `project`, `label`, `dux`, `run`, `inbox`, `feedback`, `config`, `serve`, `open`, `init`, `backup`, `mcp`, `help`)
- `cohors/cmd/cohors/mcp_server.blood` (`cohors mcp [--read-only]` on `pkg/mcp` + `pkg/mcp/stdio`, attach to `ctl.sock` only, including read-only requests)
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
- `cohors serve [--port 4680] [--peer-port 4682] [--open] [--local-only] [--data-dir DIR] [--assets-dir DIR]` · `cohors open [KEY]` · `cohors init` · `cohors backup <PATH>` · `cohors mcp [--read-only]`
- `cohors peer add NODE [--web]`, `cohors peer remove NODE` and `cohors peer status` per [08a](08a-tailnet-peers.md). Owner-only mutations on the desktop, no agent or MCP administration. Resolve NODE to a verified stable node ID. Show unconfirmed counts, stalled origins, missing content, revocations and retention warnings.
- `cohors conflict list` and `cohors conflict resolve ID --heads SET --choice VALUE` expose the same choices as the web UI. Include permanent IDs, qualified keys, home and workspace in JSON. Reject ambiguous lookups. Report pending, accepted and refused distinctly. Reuse stable submission IDs across retries.
- **Service only:** every client command goes through `$XDG_RUNTIME_DIR/cohors/ctl.sock`. Only the service opens `cohors.db`. Simultaneous opens can fail immediately with `Error.Busy` before the busy timeout applies. If the socket does not answer, start the configured service with `systemctl --user start`, wait up to 5 s, retry once, then exit 1 with one clear line. Never fall back to file access or activate the live unit from an isolated profile. Test: 50 commands started at the same time all succeed, also when the service was stopped before.

### 2. Stdio MCP (`cohors mcp`)
Built on `pkg/mcp` + `pkg/mcp/stdio` (supporting `2025-06-18`, `2025-11-25`, `2026-07-28`):
- Read tools: `cohors_task_list`, `cohors_task_show`, `cohors_counts`, `cohors_overview`, `cohors_inbox_list`, `cohors_run_list`
- Write tools (hidden with `--read-only`; always run with `is_owner = false`): `cohors_task_new`, `cohors_task_move`, `cohors_task_comment`, `cohors_inbox_ask`

### 3. Throwaway One-Time Importer (`tools/import_legacy/`)
- `cohors-import-legacy --from <legacy_data_dir> --to <new_cohors_data_dir>`:
  1. Launch the same service binary in private bootstrap mode via `cohors serve --bootstrap --data-dir DIR` with a fresh runtime directory. The service alone creates and opens the destination, failing closed if any DB exists. No live unit, network, sync, notifications or effects during import. The throwaway importer is an IPC client.
  2. Parse all ten record types, retain original IDs and field values, send typed records in dependency order with foreign keys on. Stage unresolved references and fail visibly on orphans. Bind legacy threads, tasks and workspaces to the initial desktop. Preserve legacy blob paths as metadata for verification, store actual bytes by digest. Send original files only to the local private store. Separate local handles and onboarding from shared routing config.
  3. Through the private socket re-read all rows and blob digests. Compare per-table counts and canonical SHA-256 across every legacy column and all blob bytes. Only after matching, finalize signed baseline history, seal the bootstrap endpoint and print `IMPORT_VERIFIED`. Discard failed staging directories. Never import independently on another replica. Test that an empty peer reconstructs the same public projections with no historical effects or secrets.
  4. Normal IPC, backup, MCP and verification use the installed service only. `cohors open` redeems a local browser ticket. Production enrollment uses the configured authority. Do not merge unrelated initialized clusters automatically.

## Fields that are not carried over

The new tables hold nothing of the old bb system: `linked_bb_project_id` and the `presets` table are gone (model choices live in `config_values`), and `preset_name` becomes `role_name`. Thread ids are stored exactly as T3 Code gives them; never check their prefix. The importer writes every dropped value to a report file beside the first backup, so nothing disappears unseen.

## Tests to Write

- `cli_tests.blood`: strict flag rejection for every command group; end-to-end `init -> project new -> task new -> task comment Spec: -> task move in_progress -> task list -> backup`; `inbox ask -> resolve` (agent shell refused, stale head refused); `mcp.Session` JSON-RPC tests (`initialize`, `2026-07-28` `server/discover`, `tools/list`, `tools/call`, `--read-only` check).
- `import_tests.blood`: synthetic 10-table legacy dir + `blobs/` + `config.json` -> `cohors-import-legacy` -> asserts `IMPORT_VERIFIED`, exact counts, exact blob bytes, and fails closed if target DB already exists or a row is corrupted.

- Cover peer add/remove, denied MCP administration, qualified duplicate keys, stale resolution and a pending answer through receipt. Verify no DB open from any client process and no live service activation during tests.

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
