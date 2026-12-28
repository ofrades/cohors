# Package 04: Domain CRUD, Guards, Overview, Config & Watchdog (`libs/domain`)

- **Wave:** 2
- **Depends on:** Packages `01` and [01a](01a-replication.md) (`cohors_core`, `cohors_store`, `cohors_replica`)
- **Can run in parallel with:** Packages `02`, `03`, `05` — zero file overlap
- **Time limit:** 90 minutes

## Goal

Port all core tracker domain operations, status guards, identity enforcement, attention overview, text formatters, routing/onboarding config, and the `cohors-watch` health monitor into pure Blood under `cohors/libs/domain/`, using only `cohors` naming (zero `home-tasks` references).

## Mandatory Pre-Reading (Read First!)

1. `~/.cache/checkouts-cohors/blood/skills/blood/SKILL.md` and `docs/guide/{language,effects,traps}.md`
2. `cohors/libs/core/` and `cohors/libs/store/` (Package `01`)
3. Read-only behavior references:
   - `tracker/src/{data,format,identity,task-feed,coordinator,overview,config,onboarding,routing,cohors-group}.ts`
   - `tracker/src/cli.ts:46-107` (`checkStatusGuard`)
   - `cos/bin/cohors-watch` (127-line watchdog checks to port into `watchdog.blood`)

## Safety Rules (Strict)

- Use `cohors` naming everywhere (`COHORS_OWNER=1`, `cohors` config/data paths — zero `home-tasks` env vars or strings).
- Never touch live services, port `4680`, or `~/Work/scratch/cohors-public/tracker/data`.
- Use synthetic fixtures only. Touch **only** `cohors/libs/domain/`.

## Files You May Create / Change

- `cohors/libs/domain/package.blood` (`name: "cohors_domain"`, deps: `cohors_core`, `cohors_store`, `cohors_replica`)
- `cohors/libs/domain/identity.blood` (agent shell detection via `AI_AGENT`, `T3CODE_THREAD_ID`, `CLAUDECODE`, `CODEX_THREAD_ID`, `OPENCODE`, `COHORS_OWNER=1`)
- `cohors/libs/domain/guards.blood` (`Spec:`, `Contract:`, non-bypassable `done`-requires-dux, `--force` `[guard bypass]` comment)
- `cohors/libs/domain/tasks.blood` (projects, labels, tasks, comments + origin-qualified `seq` + `#N` citations + `@coordinator` / `@dux` doorbell, attachments, handoffs, rigor parsing, per-comment read receipts)
- `cohors/libs/domain/format.blood` (`format_list`, `format_show`, `format_board`, `format_counts`, `format_projects`, `format_labels`, `format_overview`)
- `cohors/libs/domain/dux_handle.blood` (registered dux thread in `kv_meta`, `t3 thread send` delivery, `catch_up`, `group_workflow_threads`)
- `cohors/libs/domain/overview.blood` (attention groups: `waiting`, `awaiting_dux`, `running`, `up_next`, `backlog`, joined with `t3 thread list --json`)
- `cohors/libs/domain/config.blood` (shared routing in `config_values`, `onboarding` queue, `resolve_models`)
- `cohors/libs/domain/watchdog.blood` (ports `cos/bin/cohors-watch`: checks stale `workflow_runs`, stalled T3 threads, stale `/tmp/cohors-verify.lock`, failed `cohors*` user units, emits alert after 2 consecutive observations)
- `cohors/libs/domain/domain_tests.blood`

## Exact Interface to Neighbours

Namespace `cohors_domain`. Every mutating function takes `mut store: cohors_store.Store` and `caller: CallerContext { is_owner: bool, actor_node: str, host_id: str, thread_id: Option<str> }`:
- `list_projects`, `create_project`, `delete_project`, `list_labels`, `create_label`
- `list_tasks(mut store, filters: cohors_core.ListFilters) -> Vec<cohors_core.TaskSummary>`
- `show_task(mut store, key: str) -> cohors_core.ShowTask`
- `counts(mut store) -> CountsSummary`
- `create_task`, `update_task` (enforces `check_status_guard` unconditionally for BOTH CLI and HTTP!), `add_comment` (enforces agent identity, assigns locally increasing display `seq`, records pending delivery/handoffs), `attach_file`
- `dux_status`, `dux_login`, `dux_logout`, `dux_catch_up`, `group_workflow_threads`
- `build_overview`, `load_config`, `save_config`, `resolve_models`, `onboarding_pending`, `onboarding_clear`, `request_onboarding`
- `run_watchdog_tick(mut store) -> Vec<WatchdogAlert>` (consumable by `cohors.service` every 5 min -> creates `Fyi` items in `rex_inbox` + wakes dux!)
- `mark_task_read(mut store, task_id: str, visible_comment_ids: Vec<str>)` / `unread_counts(mut store) -> Map<str, u64>` (replaces browser `localStorage` for `blood-web`!).

## Replicated operations

Every shared mutation goes through `cohors_replica.record`. Apply [SYNC §1](../SYNC.md) to all views and mutations. Keep local-only dux handles, local paths in execution config and onboarding out of shared settings. Store the logical workspace reference, home machine and host-scoped thread IDs even for tasks without runs. Show remote state from replicated records. Only the assigned host probes T3 or its filesystem, issues handoffs or runs watchdog checks.

Resolve task and comment aliases to permanent IDs before committing. Bind old links and citations to those IDs. Refuse ambiguous bare keys with alternatives even under `--force`. Reject local duplicate names, retain concurrent ones. Support list/resolve conflicts, tombstone recovery and explicit head-set checks. Read receipts cover only comments actually rendered. Stage attachments by digest and validate size before recording metadata. Block workflow transitions on disputed or hidden inputs.

Test two replicas, concurrent renames and number reuse, citations after sync, unresolved conflicts blocking automation, explicit resolution, restore, late comments remaining unread and host-routed handoffs.

## Tests to Write (`domain_tests.blood`)

- Status guards: allow/deny for `in_progress`, `in_review`, `done`; `--force` bypasses `Spec:`/`Contract:` with `[guard bypass]` comment, **never** bypasses `done` for non-dux.
- Identity guard with `std.sys.Env.Test` (`T3CODE_THREAD_ID`, `COHORS_OWNER=1`).
- Concurrent comment `seq` collisions, `#N` citation offsets, `@coordinator` / `@dux` detection, unread count tracking.
- `list_tasks` sort order & exact `format_list`/`format_show`/`format_counts` output.
- `watchdog` two-strike debounce test (1st observation silent, 2nd triggers alert, clear resets).
- `config`, `resolve_models`, and local-only `onboarding` queue round-trip.

## Proof Command

```bash
cd cohors && ../scripts/blood.sh check && ../scripts/blood.sh lint && ../scripts/blood.sh test libs/domain
```
Done when check, lint (0 findings), and all domain tests pass.
