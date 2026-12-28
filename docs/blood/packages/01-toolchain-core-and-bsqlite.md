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
5. [Sync rules](../SYNC.md), [exact DDL](01-schema.sql), [proof 6](../../../spike/proof6_sync/README.md). Legacy types and schema describe import columns only.

## Safety Rules (Strict)

- Zero C code, zero `libsqlite3`, zero `home-tasks` names.
- Never modify `~/.blood/bin`, live port `4680`, `~/Work/scratch/cohors-public/tracker/data`, or `~/.config/home-tasks`.
- Never commit real task text or binary artifacts.

## Files You May Create / Change

- `scripts/install-toolchain.sh`
- `scripts/blood.sh`
- `cohors/workspace.blood`
- `cohors/libs/core/package.blood`, `types.blood`, `errors.blood`, `text.blood`, `core_tests.blood`
- `cohors/libs/store/package.blood`, `store.blood`, `schema.blood`, `backup.blood`, `fixture.blood` (stand-in service for the process tests, never installed), `store_tests.blood`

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
- `@derive(std.Json, Eq, Show)` DTOs: `FolderRow`, `ProjectRow`, `TaskRow`, `LabelRow`, `TaskLabelRow`, `CommentRow`, `CommentCitation`, `TaskComment`, `AttachmentRow`, `TaskThreadRow`, `HandoffNoticeRow`, `TaskSummary`, `ShowTask`, `ListFilters`, `InboxItemRow`, `WorkflowRunRow`, `WorkflowStepRow`, `WorkspaceRow`, `Member`, `Change`, `Frontier`, `FieldHead`, `AnswerRequest`, `Receipt`, `Effect`. Mirror the DDL. Keep node ID (Tailscale), user ID, installation ID (origin), entity ID and display keys distinct. Use signed 64-bit positive counters with checked increments. Parse qualified keys and citations too.
- `@derive(Eq, Show) pub enum CohorsError { NotFound { entity: str, key: str }, InvalidInput { message: str }, GuardDenied { reason: str }, Conflict { message: str }, Storage { message: str }, External { message: str } }`.
- Helpers: `parse_task_key`, `utf16_len`, `truncate_title`, `ascii_eq_ignore_case`, `cmp_ascii_nocase`, `status_rank`.

### 4. `cohors_store` (`cohors/libs/store/`, depends on `cohors_core` + `bsqlite` `.Blood`)
Namespace `cohors_store`. Wraps `bsqlite.Database` (linear):
- `Store.open(path: str) -> Store needs { std.sys.Fs, std.sys.Clock, std.sys.Random } fails { cohors_core.CohorsError }`:
  - Generates random `std.crypto.SipKey` via `std.sys.Random` and opens with `bsqlite.Database.open_rw_with_key(path, key)` (HashDoS-safe!).
  - Sets `db.set_busy_timeout(std.time.millis(5000i64))`, `db.set_clock_wall_ns(std.sys.Clock.wall().ns)`, `PRAGMA journal_mode = WAL`, `PRAGMA synchronous = FULL`, `PRAGMA foreign_keys = ON`.
  - Embed the four sections of [01-schema.sql](01-schema.sql) verbatim in `schema.blood`. Apply each missing version and insert its `schema_migrations` marker in one immediate transaction. Reject newer schemas. No separate pre-sync schema.
- `Store.sync_clock(mut s: Store) needs { std.sys.Clock }` (must be called before any SQL date write).
- `Store.checkpoint(mut s: Store) fails { cohors_core.CohorsError }` (`PRAGMA wal_checkpoint(TRUNCATE)` — keeps WAL tiny and far below the 262,144-frame cap).
- `Store.backup_to(mut s: Store, dest_path: str) needs { std.sys.Fs } fails { cohors_core.CohorsError }` (checkpoints WAL, copies main DB atomically with mode `0600`, reopens destination read-only and verifies `PRAGMA integrity_check = ok`).
- `Store.query`, `Store.exec`, `Store.exec_params`, `Store.transaction_immediate`, `Store.close(move s)`.

## Storage invariants

| Version | Contract for implementers |
|---|---|
| v1 | Keep every legacy ID. New entities use the create operation ID, with a deterministic child suffix for multiple creates in one change. Prefix, name, number and comment seq indexes allow concurrent duplicates. Compute next number from the maximum ever observed and any imported high-water mark. No cascading deletes. Keep a workspace row even for an unbound task (host present, path absent). Resolve paths only on that host. |
| v2 | `answers` records every attempt including refusals. Only the owner writes terminal receipts. Validate the entire immutable tuple in 05 before a conditional open-to-resolved update. The partial unique index independently limits accepted answers per item. |
| v3 | Scope assignments by repository or collector. Match host and epoch at dispatch. Run/step data and host-scoped thread IDs replicate. `requests` tracks routed owner commands. Only sanitized feedback IDs, expiry and links replicate. |
| v4 | The immutable log is authoritative. A change contains a schema version, membership revision, origin, seq, causal vector, depth, kind, entity ID, exact payload bytes and signature. `field_heads` holds all concurrent versions including lifecycle values. Rebuild projections from the log with effects disabled. Signed membership history is separate so admission can precede data exchange. |
| Local only | `frontier` is the contiguous applied vector, including the next local allocation base. `peer_progress` is informational. `held_changes` stores gaps, blocked parents and quarantined bytes. `blobs` tracks verified local availability. `effects` is the durable owner outbox. `kv_meta` keeps installation identity, local dux handle, onboarding, quota, clock health and import state. Shared config goes in `config_values`. Read state is the union of `read_comments`. Signing keys, secrets and originals stay outside the log and DB. |

Expose transaction-scoped log insert, field-head replacement, cursor advance, unique outbox insert and bounded range queries for 01a (not built yet: these helpers are written with 01a, by the same worker). A remote batch must never advance a cursor past an uncommitted projection. After an uncertain commit reopen under the service lock and check operation IDs before retry. Checkpoint by WAL size as well as time, with headroom below the frame limit.

## One opener per database

Only the service opens `cohors.db`. Concurrent opens can return `Error.Busy` immediately because `set_busy_timeout` starts after open. In review about half of 16 trials had at least one refusal with no corruption. `Store.open` retries `Busy` with a short random wait for up to 5 s. Take a per-data-directory service lock before opening. CLI, MCP, importer and peers use service APIs, including for reads and backup. Exercise 16 simultaneous service-start pairs with exactly one opener per directory. Kill the service at six points on disk and verify acknowledged writes survive. Never restore an old allocation counter into a live identity.

## Tests to Write

- `core_tests.blood`: enum round-trips, `parse_task_key`, `utf16_len`/`truncate_title` (accents, emoji, whitespace), JSON encode/decode.
- `store_tests.blood`: `Store.open` in `TempDir`, idempotent v1–v4 migrations, `PRAGMA journal_mode == "wal"`, `PRAGMA integrity_check == "ok"`, random SipKey usage, `checkpoint`, `backup_to` producing a verified copy, and transaction rollback on error.

- Extend [the proof 6 schema test](../../../spike/proof6_sync/schema_tests.blood). Run the DDL twice against pinned bsqlite with foreign keys on. Insert colliding project keys, task numbers, comment sequences and label names, then two attempted winners for one item. Both copies of each entity survive, exactly one winner is possible. Test a missing parent staged outside projections, transactional rollback including cursor and effects, and local-only exclusions from export.

## Proof Command

```bash
bash scripts/install-toolchain.sh && \
  (cd cohors && ../scripts/blood.sh check && ../scripts/blood.sh lint && ../scripts/blood.sh test)
```
Done when exit code is `0` with 0 lint findings and all tests passing.
