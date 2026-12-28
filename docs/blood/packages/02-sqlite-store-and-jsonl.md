# Package 02: System `libsqlite3` Store & Lossless JSONL Import/Export

- **Depends on:** Package `01` (`cohors_core`, `scripts/blood.sh`)
- **Can run in parallel with:** Package `05` (`libs/notify`)
- **Time limit:** 90 minutes

## Goal

Build `cohors/libs/sqlite/` (a thin, hardened FFI wrapper over system `libsqlite3`, modelled on Crypt's `libs/sqlite`) and `cohors/libs/store/` (Cohors SQLite schema + versioned migrations + lossless `tracker.jsonl` importer and canonical deterministic exporter).

## Mandatory Pre-Reading (Read First!)

1. `/home/ofrades/.cache/checkouts-cohors/blood/skills/blood/SKILL.md`
2. `/home/ofrades/.cache/checkouts-cohors/blood/docs/guide/ffi.md` and `docs/guide/traps.md`
3. `/home/ofrades/.cache/checkouts-cohors/crypt/libs/sqlite/package.blood` and `db.blood` (exact system `libsqlite3` FFI hardening pattern!)
4. `cohors/libs/core/types.blood` and `errors.blood` (from Package 01)
5. `tracker/src/schema.ts` and `tracker/src/data.ts:41-193` (exact 10 tables, sort order `compareRows`, optional-null column stripping on export!)

## Safety Rules (Strict)

- Do **not** use `pkg/bsqlite` — use system `libsqlite3` (`-lsqlite3`), matching Crypt.
- Never write to `~/Work/scratch/cohors-public/tracker/data`. For optional manual parity verification against real data, copy to `/tmp` and delete afterwards; never commit real task text in tests or fixtures.
- Never modify `cohors/libs/core/` or `cohors/libs/notify/`.

## Files You May Create / Change

- `cohors/libs/sqlite/package.blood`
- `cohors/libs/sqlite/c/sqlite_shim.c` (optional small C11 shim if helpful for `SQLITE_TRANSIENT`/step/column helpers)
- `cohors/libs/sqlite/db.blood`
- `cohors/libs/sqlite/sqlite_tests.blood`
- `cohors/libs/store/package.blood`
- `cohors/libs/store/schema.blood`
- `cohors/libs/store/jsonl.blood`
- `cohors/libs/store/store_tests.blood`

## Exact Interface to Neighbours

### 1. `cohors_sqlite` (`cohors/libs/sqlite/`)
Namespace `cohors_sqlite`. Links system `sqlite3` (`ffi: Ffi { linux: Link { libs: ["sqlite3"], ... } }`).
- `pub linear struct Db` (non-discardable; explicit `Db.close(move db)`).
- `pub enum SqlVal { Null, Int(i64), Real(f64), Text(str), Blob(Vec<u8>) }`
- `pub struct Row { pub cols: Vec<SqlVal> }`
- Hardened open options enforced on every writable file DB:
  - `SQLITE_OPEN_FULLMUTEX | SQLITE_OPEN_NOFOLLOW`
  - `PRAGMA trusted_schema = OFF`
  - `PRAGMA busy_timeout = 5000`
  - `PRAGMA foreign_keys = ON` (verified via readback; optional `set_foreign_keys(mut db, bool)` for raw JSONL import)
  - `PRAGMA journal_mode = WAL` (fail closed if readback != `"wal"` on file DB)
  - `PRAGMA synchronous = FULL` (power-loss safe durability)
- Exported operations:
  - `Db.open(path: str) -> Db fails { cohors_core.CohorsError }`
  - `Db.open_memory() -> Db fails { cohors_core.CohorsError }`
  - `Db.close(move db: Db)`
  - `Db.exec(mut db: Db, sql: str) fails { cohors_core.CohorsError }`
  - `Db.query(mut db: Db, sql: str, params: [SqlVal]) -> Vec<Row> fails { cohors_core.CohorsError }`
  - `Db.execute(mut db: Db, sql: str, params: [SqlVal]) -> i64 fails { cohors_core.CohorsError }` (returns rows changed)
  - `Db.begin(mut db: Db)`, `Db.commit(mut db: Db)`, `Db.rollback(mut db: Db)`

### 2. `cohors_store` (`cohors/libs/store/`)
Namespace `cohors_store`. Depends on `cohors_core` and `cohors_sqlite`.
- Schema (`migrate(mut db: cohors_sqlite.Db) -> u64 fails { cohors_core.CohorsError }`):
  - Tracks version in `schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)`.
  - **Migration v1:** All 10 existing tables + indexes from `tracker/src/schema.ts` verbatim (`folders`, `projects`, `tasks`, `labels`, `task_labels`, `comments`, `attachments`, `task_threads`, `handoff_notices`, `presets`).
  - **Migration v2:** `inbox_items` table + indexes for the rex inbox (consumed by Package 04):
    ```sql
    CREATE TABLE IF NOT EXISTS inbox_items (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('decision','merge_approval','app_message','fyi')),
      state TEXT NOT NULL CHECK (state IN ('open','resolved','expired','superseded')),
      task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
      task_key TEXT,
      run_id TEXT,
      ask_name TEXT,
      reply_thread_id TEXT,
      expected_head_sha TEXT,
      title TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      payload_json TEXT NOT NULL DEFAULT '{}',
      choices_json TEXT NOT NULL DEFAULT '[]',
      resolution_choice TEXT,
      resolution_note TEXT,
      resolved_by TEXT,
      resolved_at TEXT,
      signal_delivered_at TEXT,
      signal_error TEXT,
      expires_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_inbox_items_state_created ON inbox_items(state, created_at);
    CREATE INDEX IF NOT EXISTS idx_inbox_items_run_ask ON inbox_items(run_id, ask_name);
    ```
  - **Migration v3:** `kv_meta(key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)` for `coordinator`, `config`, `onboarding_queue`, and `triage_quota` durability.
- Lossless JSONL I/O:
  - `pub struct ImportReport { pub counts: Map<str, u64>, pub total_rows: u64 }`
  - `import_jsonl(mut db: cohors_sqlite.Db, raw: [u8]) -> ImportReport fails { cohors_core.CohorsError }`
    - Parses with `std.json.Cursor` (zero-copy). Inside one transaction with `PRAGMA foreign_keys = OFF`, inserts all 10 table types verbatim, then restores `PRAGMA foreign_keys = ON`.
  - `export_jsonl(mut db: cohors_sqlite.Db) -> str fails { cohors_core.CohorsError }`
    - Exports all 10 tables in exact `TABLES` order (`folder`, `project`, `task`, `label`, `task_label`, `comment`, `attachment`, `preset`, `task_thread`, `handoff_notice`), sorted identically to `tracker/src/data.ts:compareRows`, omitting null optional delivery/`seq` columns on `comments` and `handoff_notices`.
  - `write_jsonl_durable(path: str, content: str) needs { std.sys.Fs } fails { cohors_core.CohorsError }` (uses `std.sys.Fs.write_durable`).

## Tests to Write

- `sqlite_tests.blood`: in-memory & `TempDir` WAL open/verify, parameterized bindings (null/int/real/text/blob/UTF-8), transaction rollback on error, foreign-key enforcement.
- `store_tests.blood`: idempotent `migrate` (v1→v3), synthetic 10-table JSONL import → `export_jsonl` → re-import round-trip produces byte-for-byte identical JSONL and exact per-table row counts; optional-null stripping on `comments` & `handoff_notices`; malformed JSON line fails cleanly without partial commit.

## Proof Command

```bash
cd cohors && ../scripts/blood.sh check && ../scripts/blood.sh lint && ../scripts/blood.sh test libs/sqlite libs/store
```
Done when check, lint (0 findings), and all `sqlite` + `store` tests pass.
