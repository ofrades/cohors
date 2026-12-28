# Package 01: Pinned Blood 0.0.25 Toolchain, Core Types & Pure-Blood `pkg/bsqlite` Store

- **Wave:** 1 (Riskiest foundation — runs first)
- **Depends on:** None
- **Can run in parallel with:** Package `02` (`worker/`) — zero file overlap
- **Time limit:** 90 minutes

## Goal

Pin Blood `0.0.25` locally (`.toolchain/blood-0.0.25/`, SHA-256 verified, never touching `~/.blood/bin`), create `cohors/workspace.blood`, define shared domain types in `cohors/libs/core/`, and build the pure-Blood SQLite 3 storage engine in `cohors/libs/store/` on Blood's own `pkg/bsqlite` (zero C, zero `libsqlite3`), with hardened WAL settings, migrations v1–v4 (including `inbox_items` and `workflow_runs`), and native SQLite snapshot backup.

## Mandatory Pre-Reading (Read First!)

1. `~/.cache/checkouts-cohors/blood/skills/blood/SKILL.md`
2. `~/.cache/checkouts-cohors/blood/docs/guide/{language,packages,effects,traps}.md`
3. `~/.cache/checkouts-cohors/blood/pkg/bsqlite/README.md` (mandatory: `open_rw_with_key`, `set_clock_wall_ns`, 262,144-frame WAL limit, `synchronous=FULL`)
4. `docs/blood/PLAN.md` and `spike/proof2_bsqlite/main.blood` (verified Blood `0.0.25` `bsqlite` idioms)
5. `tracker/src/types.ts` and `tracker/src/schema.ts` (read-only schema reference)

## Safety Rules (Strict)

- Zero C code, zero `libsqlite3`, zero `home-tasks` names.
- Never modify `~/.blood/bin`, live port `4680`, `~/Work/scratch/cohors-public/tracker/data`, or `~/.config/home-tasks`.
- Never commit real task text or binary artifacts.

## Files You May Create / Change

- `scripts/install-toolchain.sh`
- `scripts/blood.sh`
- `cohors/workspace.blood`
- `cohors/libs/core/package.blood`, `types.blood`, `errors.blood`, `text.blood`, `core_tests.blood`
- `cohors/libs/store/package.blood`, `store.blood`, `schema.blood`, `backup.blood`, `store_tests.blood`

Do **not** create files in `worker/` or `cohors/libs/{notify,domain,rex_inbox,dux,feedback,board_web,server}` or `cohors/cmd/`.

## Exact Interface to Neighbours

### 1. Toolchain (`scripts/`)
- `scripts/install-toolchain.sh`: SHA-256-verifies & unpacks Blood `0.0.25` (`linux-x86_64` `0c5e90877eda2a174500dbe02f37b35b0c5e771a7e60919b3eb42cb517fd7e84`, `linux-arm64` `68a0dd09f4386ee8a39c4120857e015fc94afa1830ca98341bb7a0fb294b2249`) into `.toolchain/blood-0.0.25/`.
- `scripts/blood.sh`: runs `"$ROOT/.toolchain/blood-0.0.25/blood" "$@"` with `BLOOD_TOOLCHAIN=local`.

### 2. Workspace (`cohors/workspace.blood`)
```blood
Workspace {
    toolchain: "0.0.25"
    members: ["libs/*"]
}
```

### 3. `cohors_core` (`cohors/libs/core/`, `caps: []`)
Namespace `cohors_core`. Pure library (`caps: []`):
- `@derive(Copy, Eq, Show)` enums with `parse`/`as_str`: `TaskStatus`, `TaskPriority`, `CommentKind`, `Rigor`, `InboxItemKind` (`Decision|MergeApproval|AppMessage|Fyi`), `InboxItemState` (`Open|Resolved|Expired|Superseded`), `RunPhase` (`Queued|Explorator|Praefectus|Review|Challenge|Verify|AwaitDecision|AwaitMerge|Merging|Done|Failed|Canceled`).
- `@derive(std.Json, Eq, Show)` DTOs: `FolderRow`, `ProjectRow`, `TaskRow`, `LabelRow`, `TaskLabelRow`, `CommentRow`, `CommentCitation`, `TaskComment`, `AttachmentRow`, `TaskThreadRow`, `HandoffNoticeRow`, `TaskSummary`, `ShowTask`, `ListFilters`, `InboxItemRow`, `WorkflowRunRow`, `WorkflowStepRow`.
- `@derive(Eq, Show) pub enum CohorsError { NotFound { entity: str, key: str }, InvalidInput { message: str }, GuardDenied { reason: str }, Conflict { message: str }, Storage { message: str }, External { message: str } }`.
- Helpers: `parse_task_key`, `utf16_len`, `truncate_title`, `ascii_eq_ignore_case`, `cmp_ascii_nocase`, `status_rank`.

### 4. `cohors_store` (`cohors/libs/store/`, depends on `cohors_core` + `bsqlite` `.Blood`)
Namespace `cohors_store`. Wraps `bsqlite.Database` (linear):
- `Store.open(path: str) -> Store needs { std.sys.Fs, std.sys.Clock, std.sys.Random } fails { cohors_core.CohorsError }`:
  - Generates random `std.crypto.SipKey` via `std.sys.Random` and opens with `bsqlite.Database.open_rw_with_key(path, key)` (HashDoS-safe!).
  - Sets `db.set_busy_timeout(std.time.millis(5000i64))`, `db.set_clock_wall_ns(std.sys.Clock.wall().ns)`, `PRAGMA journal_mode = WAL`, `PRAGMA synchronous = FULL`, `PRAGMA foreign_keys = ON`.
  - Runs idempotent migrations (`schema_migrations`):
    - **v1:** All 10 Cohors tracker tables & indexes (`folders`, `projects`, `tasks`, `labels`, `task_labels`, `comments`, `attachments`, `task_threads`, `handoff_notices`, `presets`).
    - **v2:** `inbox_items` table (`id`, `kind`, `state`, `task_id`, `task_key`, `run_id`, `ask_name`, `reply_thread_id`, `expected_head_sha`, `title`, `summary`, `payload_json`, `choices_json`, `resolution_choice`, `resolution_note`, `resolved_by`, `resolved_at`, `signal_delivered_at`, `signal_error`, `expires_at`, `created_at`).
    - **v3:** `workflow_runs` & `workflow_steps` tables (for Package `05` Blood `dux` engine: `run_id`, `task_id`, `task_key`, `project_path`, `base_ref`, `branch`, `head_sha`, `phase`, `active_thread_id`, `deadline_at`, `payload_json`, `result_json`, `error`, `created_at`, `updated_at`).
    - **v4:** `kv_meta(key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)` (stores `dux` handle, `config`, `onboarding_queue`, `triage_quota`, and per-task unread comment `seq`).
- `Store.sync_clock(mut s: Store) needs { std.sys.Clock }` (must be called before any SQL date write).
- `Store.checkpoint(mut s: Store) fails { cohors_core.CohorsError }` (`PRAGMA wal_checkpoint(TRUNCATE)` — keeps WAL tiny and far below the 262,144-frame cap).
- `Store.backup_to(mut s: Store, dest_path: str) needs { std.sys.Fs } fails { cohors_core.CohorsError }` (checkpoints WAL, copies main DB atomically with mode `0600`, reopens destination read-only and verifies `PRAGMA integrity_check = ok`).
- `Store.query`, `Store.exec`, `Store.exec_params`, `Store.transaction_immediate`, `Store.close(move s)`.

## Found in review: opening is not covered by the busy timeout

Only the service opens `cohors.db`. Two processes opening it at the same moment fail with `Error.Busy` at once: `set_busy_timeout` does not cover the open itself (dux check, 28 Dec: about half of 16 tries had at least one refused; no data was harmed). `Store.open` retries `Busy` with a short random wait for up to 5 s. Tests: 16 pairs of processes opening the same database at once, all succeed; `kill -9` of two writers at 6 different moments with no acknowledged write lost, on a real disk (not `/tmp`, which is memory on this machine).

## Tests to Write

- `core_tests.blood`: enum round-trips, `parse_task_key`, `utf16_len`/`truncate_title` (accents, emoji, whitespace), JSON encode/decode.
- `store_tests.blood`: `Store.open` in `TempDir`, idempotent v1–v4 migrations, `PRAGMA journal_mode == "wal"`, `PRAGMA integrity_check == "ok"`, random SipKey usage, `checkpoint`, `backup_to` producing a verified copy, and transaction rollback on error.

## Proof Command

```bash
bash scripts/install-toolchain.sh && \
  (cd cohors && ../scripts/blood.sh check && ../scripts/blood.sh lint && ../scripts/blood.sh test)
```
Done when exit code is `0` with 0 lint findings and all tests passing.
