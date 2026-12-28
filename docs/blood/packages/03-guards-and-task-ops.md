# Package 03: Domain CRUD, Status Guards, Coordinator & Overview

- **Depends on:** Package `02` (`cohors_core`, `cohors_sqlite`, `cohors_store`)
- **Can run in parallel with:** Package `04` (`libs/rex_inbox`) and Package `05` (`libs/notify`)
- **Time limit:** 90 minutes

## Goal

Port the core tracker domain logic from `tracker/src/{data,format,identity,task-feed,coordinator,overview,config,onboarding,routing,cohors-group}.ts` into `cohors/libs/domain/` with 100% behavioral parity on guards, IDs, `seq` projection, list/show/board/counts/overview formatting, and coordinator delivery.

## Mandatory Pre-Reading (Read First!)

1. `/home/ofrades/.cache/checkouts-cohors/blood/skills/blood/SKILL.md` and `docs/guide/{language,effects,traps}.md`
2. `cohors/libs/core/types.blood`, `cohors/libs/store/schema.blood`
3. Reference TypeScript implementations (read-only):
   - `tracker/src/data.ts` (CRUD, ULIDs, `listTasks`, `showTask`, `counts`, `attach`, `addComment` seq backfill)
   - `tracker/src/cli.ts:46-107` (`checkStatusGuard`)
   - `tracker/src/identity.ts`, `tracker/src/task-feed.ts`, `tracker/src/format.ts`
   - `tracker/src/coordinator.ts`, `tracker/src/overview.ts`, `tracker/src/config.ts`, `tracker/src/onboarding.ts`, `tracker/src/routing.ts`, `tracker/src/cohors-group.ts`
   - Their corresponding `tracker/src/*.test.ts` files (exact edge cases to preserve!)

## Safety Rules (Strict)

- Never touch live services, port 4680, `~/Work/scratch/cohors-public/tracker/data`, or `~/.config/home-tasks`.
- Never commit real task data. Use synthetic fixtures in all tests.
- Touch **only** `cohors/libs/domain/`.

## Files You May Create / Change

- `cohors/libs/domain/package.blood`
- `cohors/libs/domain/ulid.blood` (Crockford Base32 ULID via `std.sys.Clock` + `std.sys.Random`)
- `cohors/libs/domain/identity.blood` (agent-shell env detection, `HOME_TASKS_OWNER=1`)
- `cohors/libs/domain/guards.blood` (`Spec:`, `Contract:`, non-bypassable `done`-requires-dux, `--force` bypass comment)
- `cohors/libs/domain/tasks.blood` (projects, labels, tasks, comments + `seq` + `#N` citations + `@coordinator`, attachments, handoffs, rigor regex)
- `cohors/libs/domain/format.blood` (`format_list`, `format_show`, `format_board`, `format_counts`, `format_projects`, `format_labels`, `format_overview`)
- `cohors/libs/domain/coordinator.blood` (`coordinator.json` / kv_meta handle, `acp-mcp-call` / `t3` sender via `std.sys.Process`, `post_comment`, `notify_handoff`, `catch_up`)
- `cohors/libs/domain/overview.blood` (attention grouping + `t3 thread list --json` integration + `group_workflow_threads`)
- `cohors/libs/domain/config.blood` (`config.json`, `onboarding-queue.json`, `resolve_models`)
- `cohors/libs/domain/domain_tests.blood`

## Exact Interface to Neighbours

Namespace `cohors_domain`. Depends on `cohors_core`, `cohors_sqlite`, `cohors_store` (plus `regex` if helpful for `Spec:`/`Contract:`/`rigor` patterns, or deterministic hand-written parsers — zero `unsafe`, zero `.Net`).

Key exported functions (all take `mut db: cohors_sqlite.Db`, return typed values, fail `cohors_core.CohorsError`):
- Projects & labels:
  - `list_projects(mut db)`, `create_project(mut db, name, prefix, color)`, `delete_project(mut db, prefix)`
  - `list_labels(mut db, project: Option<str>)`, `create_label(mut db, project, name, color)`
- Tasks:
  - `list_tasks(mut db, filters: cohors_core.ListFilters) -> Vec<cohors_core.TaskSummary>`
  - `show_task(mut db, key: str) -> cohors_core.ShowTask`
  - `counts(mut db) -> CountsSummary`
  - `create_task(mut db, input: CreateTaskInput) -> cohors_core.ShowTask`
  - `update_task(mut db, key: str, input: UpdateTaskInput, caller: CallerContext, force: bool) -> UpdateResult`
    - **Must enforce `check_status_guard` for BOTH CLI and HTTP callers** (fixing the current `serve.ts` guard bypass!).
    - `in_progress` requires `Spec:` comment; `in_review` requires `Contract:` comment (`--force` bypasses these two and appends a `[guard bypass]` system comment).
    - `done` is **never** bypassable with `--force`; requires `caller.is_owner` OR `caller.thread_id == registered_dux_thread_id`.
  - `add_comment(mut db, key: str, input: CommentInput, caller: CallerContext) -> CommentResult`
    - Enforces `identity`: agent shells default to `Agent` and refuse `User`.
    - Backfills missing `seq` inside transaction, assigns monotonic `seq`, detects `@coordinator`, creates pending handoff/delivery state.
  - `attach_file(mut db, data_dir: str, key: str, src_path: str) -> cohors_core.AttachmentRow`
- Coordinator, Overview, Config & Formatting:
  - `coordinator_status(mut db, data_dir: str, live_check: bool)`, `coordinator_login(...)`, `coordinator_logout(...)`, `coordinator_catch_up(...)`
  - `build_overview(mut db, threads: ThreadSourceResult, project: Option<str>) -> Overview`
  - `load_config(data_dir: str)`, `save_config(data_dir: str, patch)`, `resolve_models(data_dir: str)`, `onboarding_pending(data_dir: str)`, `onboarding_clear(data_dir: str, scope: Option<str>)`, `request_onboarding(data_dir: str, scope: str, source: str)`
  - All 7 text formatters in `format.blood`, matching `tracker/src/format.ts` byte-for-byte (verified with `utf16_len`).

## Tests to Write (`cohors/libs/domain/domain_tests.blood`)

Port test coverage from `tracker/src/{guards,data,identity,task-feed,overview,config,onboarding,routing,coordinator}.test.ts`:
- All 3 status guards (allow, deny, `--force` on `in_progress`/`in_review` logs `[guard bypass]`, `--force` refused on `done` for non-dux).
- Agent shell identity detection (`T3CODE_THREAD_ID`, `CLAUDECODE`, `HOME_TASKS_OWNER=1`) via `std.sys.Env.Test`.
- Comment `seq` backfill & monotonic increment, `#N` citation parsing, `@coordinator` regex.
- `list_tasks` sorting + filtering + exact `format_list` / `format_show` / `format_counts` output.
- `build_overview` grouping (closed tasks excluded from attention, `needs-rex`, `awaits-release`, pending owner comments/handoffs).
- `resolve_models` and `onboarding` debounce queue using `TempDir`.

## Proof Command

```bash
cd cohors && ../scripts/blood.sh check && ../scripts/blood.sh lint && ../scripts/blood.sh test libs/domain
```
Done when check, lint (0 findings), and all domain tests pass.
