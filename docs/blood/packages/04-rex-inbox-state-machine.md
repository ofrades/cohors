# Package 04: Rex Inbox State Machine & Agent Signal Callback

- **Depends on:** Package `02` (`cohors_core`, `cohors_sqlite`, `cohors_store`)
- **Can run in parallel with:** Package `03` (`libs/domain`) and Package `05` (`libs/notify`)
- **Time limit:** 75 minutes

## Goal

Implement the explicit rex decision-inbox engine in `cohors/libs/rex_inbox/`: durable `inbox_items` lifecycle (`decision`, `merge_approval`, `app_message`, `fyi`), atomic single-winner resolution bound to `(task_key, run_id, expected_head_sha)`, strict refusal of late/duplicate/stale-head answers, and the T3 workflow signal delivery adapter (`t3 workflow signal`).

## Mandatory Pre-Reading (Read First!)

1. `/home/ofrades/.cache/checkouts-cohors/blood/skills/blood/SKILL.md` and `docs/guide/{language,effects,testing}.md`
2. `docs/blood/PLAN.md` (§5 "The Rex's Inbox")
3. `cohors/libs/core/types.blood` (`InboxItemRow`, `InboxItemKind`, `InboxItemState`)
4. `cohors/libs/store/schema.blood` (`inbox_items` Migration v2 DDL)
5. `cos/workflows/dux.ts:858-892,1165-1216` (exact `ask("decision")` and `ask("merge")` payloads & choices)

## Safety Rules (Strict)

- An inbox resolution **NEVER** executes `git merge` or `git push`. It records the rex's decision in SQLite, writes a `user` comment on the linked task, and signals the waiting workflow/agent.
- Never touch live services, port 4680, or `~/Work/scratch/cohors-public/tracker/data`.
- Touch **only** `cohors/libs/rex_inbox/`.

## Files You May Create / Change

- `cohors/libs/rex_inbox/package.blood`
- `cohors/libs/rex_inbox/inbox.blood` (create, list, get, resolve, expire, supersede, retry signal)
- `cohors/libs/rex_inbox/signal.blood` (`WorkflowSignaler` service + live `t3 workflow signal` layer + test stub layer)
- `cohors/libs/rex_inbox/rex_inbox_tests.blood`

## Exact Interface to Neighbours

Namespace `cohors_rex_inbox`. Depends on `cohors_core`, `cohors_sqlite`, `cohors_store`.

### 1. Signaler Service (Dependency-Injected for Testing)
```blood
pub service WorkflowSignaler {
    fn signal_ask(item_id: str, run_id: str, ask_name: str, choice: str, note: Option<str>) fails { cohors_core.CohorsError }
    fn send_thread(item_id: str, thread_id: str, choice: str, note: Option<str>) fails { cohors_core.CohorsError }
}
pub layer WorkflowSignaler.Live: WorkflowSignaler needs { std.sys.Process }
// Live invokes: `t3 workflow signal --run <run_id> --wait <ask_name> --id <inbox_item_id> '{"choice":"<c>"}'` (bounded timeout 15s, no shell)
```

### 2. Operations
- `pub struct CreateInboxItemInput`:
  - `kind: cohors_core.InboxItemKind`
  - `task_id: Option<str>`, `task_key: Option<str>`
  - `run_id: Option<str>`, `ask_name: Option<str>`
  - `reply_thread_id: Option<str>` (a chat thread to wake with the answer; `inbox_items` has the same column. Live delivery: `t3 thread send`; check `t3 thread send --help` for its arguments. Never set together with `run_id`)
  - `expected_head_sha: Option<str>` (required for `MergeApproval`!)
  - `title: str`, `summary: str`, `payload_json: str`, `choices: Vec<str>`, `expires_at: Option<str>`
- `pub struct ResolveInput`:
  - `choice: str` (must be in item's `choices` for `Decision`/`MergeApproval`; `"ack"`/`"dismiss"`/`"reply"` for `Fyi`/`AppMessage`)
  - `note: Option<str>`
  - `expected_head_sha: Option<str>` (if item has `expected_head_sha`, caller MUST supply matching SHA or fail `Conflict`!)
  - `resolved_by: str` (must be owner, never agent)
- `pub struct ResolveResult`:
  - `item: cohors_core.InboxItemRow`
  - `signal_delivered: bool`
  - `signal_error: Option<str>`
- Exported functions:
  - `create_item(mut db: cohors_sqlite.Db, id: str, now_iso: str, input: CreateInboxItemInput) -> cohors_core.InboxItemRow fails { cohors_core.CohorsError }`
    - Validates `MergeApproval` carries non-empty `task_key`, `run_id`, `ask_name`, and `expected_head_sha` (`InvalidInput` otherwise).
    - If an earlier `open` item exists for the same `(run_id, ask_name)`, marks it `superseded` inside the same transaction.
  - `list_items(mut db: cohors_sqlite.Db, state: Option<cohors_core.InboxItemState>, kind: Option<cohors_core.InboxItemKind>, now_iso: str) -> Vec<cohors_core.InboxItemRow>` (auto-marks overdue `open` items `expired` when `expires_at <= now_iso`).
  - `get_item(mut db: cohors_sqlite.Db, id: str) -> cohors_core.InboxItemRow fails { cohors_core.CohorsError }`
  - `resolve_item(mut db: cohors_sqlite.Db, id: str, now_iso: str, input: ResolveInput) -> ResolveResult needs { WorkflowSignaler } fails { cohors_core.CohorsError }`
    - Single atomic SQLite transaction:
      1. Rejects non-open (`resolved`/`expired`/`superseded`) with `CohorsError.Conflict`.
      2. Rejects expired (`expires_at <= now_iso`), updating state to `expired` and failing `Conflict`.
      3. Rejects unknown `choice` (`InvalidInput`) or mismatched `expected_head_sha` (`Conflict`).
      4. Updates `inbox_items` with `WHERE id = ? AND state = 'open'` (`changes == 1`, else `Conflict`).
      5. If `task_id` is present, inserts a canonical `user` comment recording `[rex inbox] <kind> resolved: <choice>` + head SHA + note (with monotonic `seq`) so `tracker` remains the single record!
    - After commit, if `run_id` and `ask_name` are present, calls `WorkflowSignaler.signal_ask(...)` (or, if `reply_thread_id` is present, `send_thread(...)`) and records `signal_delivered_at` or `signal_error` on the row (never rolling back the durable decision on transient T3 failure, so `retry_pending_signals` can deliver it).
  - `retry_pending_signals(mut db: cohors_sqlite.Db, now_iso: str) -> u64 needs { WorkflowSignaler }`

## Tests to Write (`cohors/libs/rex_inbox/rex_inbox_tests.blood`)

- Create & resolve `decision` item: records `user` comment on linked task + calls stub `WorkflowSignaler` once.
- Create `merge_approval` without `expected_head_sha` -> rejected (`InvalidInput`).
- Resolve `merge_approval` with wrong `expected_head_sha` -> refused (`Conflict`), item stays `open`, signal NOT called.
- Duplicate resolve (second answer after first succeeds) -> refused (`Conflict`), signal NOT called twice.
- Late resolve (`now_iso >= expires_at`) -> marks `expired` and refuses (`Conflict`).
- Superseding an open `(run_id, ask_name)` item -> old item becomes `superseded`, resolving old item fails `Conflict`.
- Item with `reply_thread_id` -> `send_thread` called once with choice, note and item id; a failed send is retried like a signal.
- Transient signaler failure -> decision stays durably resolved, `signal_error` set, `retry_pending_signals` delivers cleanly on next run.

## Proof Command

```bash
cd cohors && ../scripts/blood.sh check && ../scripts/blood.sh lint && ../scripts/blood.sh test libs/rex_inbox
```
Done when check, lint (0 findings), and all rex_inbox tests pass.
