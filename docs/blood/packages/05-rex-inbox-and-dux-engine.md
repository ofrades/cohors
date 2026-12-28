# Package 05: Rex Decision Inbox & Full Blood `dux` Gate Engine (`libs/rex_inbox`, `libs/dux`)

- **Wave:** 2
- **Depends on:** Packages `01` and [01a](01a-replication.md) (`cohors_core`, `cohors_store`, `cohors_replica`)
- **Can run in parallel with:** Packages `02`, `03`, `04` — zero file overlap
- **Time limit:** 105 minutes

## Goal

Build both:
1. `cohors/libs/rex_inbox/`: the explicit rex decision-inbox engine (`decision`, `merge_approval`, `app_message`, `fyi`), atomic single-winner resolution bound to `(item_id, task_id, run_id, generation, expected_head_sha)`, strict refusal of late/duplicate/stale-head answers, and reply delivery to **both** Blood `dux` runs (in-process wake) and chat threads (`t3 thread send` with choice, note, and item id — per commit `5622fa0`!).
2. `cohors/libs/dux/`: the **full Blood replacement for `cos/workflows/dux.ts`**, driving Gates 1–7 (`explorator`, `praefectus`, `quaesitor`, `provocator`, serialized `verify` flock, rex `merge_approval` via `rex_inbox`, fast-forward push of the reviewed object) by invoking `t3 thread start --worktree --branch --output-schema`, `send`, `show`, and `settle`, with crash-resumable state in `bsqlite` (`workflow_runs` & `workflow_steps`)!

## Mandatory Pre-Reading (Read First!)

1. `~/.cache/checkouts-cohors/blood/skills/blood/SKILL.md` and `docs/guide/{language,effects,concurrency,traps}.md`
2. `docs/blood/PLAN.md` (§4.2 "Blood `dux` Engine vs T3 Workflows")
3. `spike/proof5_dux_runner/main.blood` (verified `t3 thread start/send/show/settle` + `kill -9` resume + nested `thread.status` check!)
4. `cos/workflows/dux.ts` (read-only reference for all 7 gates, rigor rules low/medium/high, concurrency limit 4, timeouts 1h/4h/2h/48h, verify flock `/tmp/cohors-verify.lock`, fast-forward push)
5. `cohors/libs/core/types.blood` and `cohors/libs/store/schema.blood` (v2 `inbox_items` & v3 `workflow_runs`/`workflow_steps`)

## Safety Rules (Strict)

- An inbox resolution **never** runs `git merge`/`git push` directly; it resolves the `inbox_items` row atomically, logs a `user` comment on the linked task, and notifies the owning `dux` run (or chat thread via `t3 thread send`).
- All `blood test` runs MUST use stub `T3Client` and `GitRunner` layers — NEVER spawn real LLM threads or touch real git repos during `blood test`!
- Touch **only** `cohors/libs/rex_inbox/` and `cohors/libs/dux/`.

## Files You May Create / Change

- `cohors/libs/rex_inbox/package.blood`
- `cohors/libs/rex_inbox/inbox.blood` (`create_item`, `list_items`, `get_item`, `resolve_item`, `retry_pending_deliveries`)
- `cohors/libs/rex_inbox/reply.blood` (`ReplyDelivery` service: `send_thread(thread_id, body)` via `t3 thread send` + test stub)
- `cohors/libs/rex_inbox/rex_inbox_tests.blood`
- `cohors/libs/dux/package.blood`
- `cohors/libs/dux/t3_cli.blood` (`T3Client` service wrapping `t3 thread start|send|show|settle` with `--worktree`, `--branch`, `--output-schema`, `--provider`, `--model`, `--option`, plus `T3Client.Stub`)
- `cohors/libs/dux/schemas.blood` (JSON Schema strings for `praefectus`, `quaesitor`, `provocator` structured outputs)
- `cohors/libs/dux/verify_git.blood` (`VerifyAndGit` service: serialized `/tmp/cohors-verify.lock` via `std.sys.Fs.lock_path`, `git` fast-forward push of exact reviewed `head_sha`, worktree cleanup, plus test stub)
- `cohors/libs/dux/engine.blood` (durable state machine: `enqueue_run`, `tick_runs` enforcing max-4 active `praefecti` cap, per-step deadlines `1h`/`4h`/`2h`/`48h`, crash resume from `workflow_runs`, `blocked` -> `rex_inbox` `Decision`, `mergeApproval == "ask"` -> `rex_inbox` `MergeApproval` bound to `head_sha`, `cancel_run`)
- `cohors/libs/dux/dux_tests.blood`

## Exact Interface to Neighbours

### 1. `cohors_rex_inbox`

Read [SYNC §2](../SYNC.md). All shared transitions use 01a. An agent may ask only on behalf of its actual thread, and only the run host can create a merge gate. Fix the item owner at creation. Use the thread host for chat, run host for workflows and collector for feedback. Never route by display key.
- `CreateInboxItemInput`: `owner_id`, `generation`, `reply_host`, `kind`, `task_id`, `task_key`, `run_id`, `ask_name`, `reply_thread_id: Option<str>`, `expected_head_sha: Option<str>` (mandatory for `MergeApproval`!), `title`, `summary`, `payload_json`, `choices`, `expires_at`.
- `ResolveInput` includes stable request ID, item ID, generation, task and run IDs, choice, note and full expected SHA for merges. Derive actor from the owner session. Validate the choice and authority. Persist a pending request even when its destination is unavailable. Repeated request IDs with matching payload return the original result. Refuse changed payloads. A new competing request gets its own visible outcome.
- Only the item owner executes `resolve_item`. For merges hold the repository lock, require a current assignment and trusted time, verify open run phase and generation, and compare the requested, stored, reviewed and actual branch object IDs exactly. Check expiry, cancellation, supersession, deletion and unresolved inputs. Missing or uncertain evidence blocks acceptance. A changed head invalidates the item and requires new review. Never rebase under an approval.
- In one immediate transaction conditionally change the matching open row, require one affected row, mark a single answer accepted, append an owner receipt, a user comment and unique delivery intent. Record refusals with reason without a wake. Publish only after commit. A non-owner returns pending until the signed receipt arrives. Only a winning merge choice may release Gate 7.
- Deliver via the owning run or `t3 thread send <thread_id> "[cohors inbox <id>] <choice>: <note>"` on the reply host. Claim durable effects first. Retry definite failures. On ambiguous completion inspect the thread for the item ID, otherwise flag for reconciliation. Never blindly resend.

### 2. `cohors_dux`
- `StartRunInput`: `request_id`, `task_id`, `repo_id`, `host_id`, `epoch`, `workspace_id`, `project_path`, `base_ref`, `rigor`, `merge_approval` (`"auto"|"ask"`), `spec_text`, `models_json`, `verify_cmd`.
- `enqueue_run(mut store, input) -> cohors_core.WorkflowRunRow`
- `tick_runs(mut store, now_iso: str) -> Vec<DuxEvent> needs { T3Client, VerifyAndGit, ReplyDelivery }`
  - Route start/cancel intents to the pinned repository owner. Validate local workspace mapping before use. Only the host with the current assignment advances each active run one non-blocking step (or polls `t3 thread show --json` checking `thread.status != "running"`!).
  - Crash-safe: if daemon is `kill -9`ed between any two transitions, the next `tick_runs` resumes from the persisted `workflow_runs.phase` + `active_thread_id` using durable effects keyed by run, step, generation and action. Reconcile T3 IDs and remote Git refs before retry. Unknown outcomes stop with an alert. No election or automatic failover. A lost host requires credential fencing and new runs.
  - Enforces concurrency limit (`<= 4` runs in `Praefectus` phase simultaneously) and deadlines (`now_iso > deadline_at` -> marks failed/expired and opens `Fyi` inbox alert).
  - Gate 7 consumes the accepted receipt once, under lock. Revalidate assignment, approval tuple, current head, verified base and remote ref. Push the exact approved object ID fast-forward, never a moving branch or force push. If refs diverge stop for review. A receipt can never authorize another head.

## Tests to Write

- `rex_inbox_tests.blood`: `decision`, `merge_approval` (missing/wrong `expected_head_sha` refused `Conflict`), competing & late answers refused `Conflict`, supersede old open `(run_id, ask_name)`, `reply_thread_id` calls `send_thread` once with choice+note+item id, transient failure retried by `retry_pending_deliveries`.
- `dux_tests.blood`: full low/medium/high rigor state machine with stub `T3Client` & `VerifyAndGit`; concurrency cap holds 5th run in `Queued`; simulated crash between `Praefectus` send and `show` resumes cleanly without starting a duplicate thread; `blocked` opens `Decision` item and resumes on rex resolution; `mergeApproval="ask"` opens `MergeApproval` bound to `head_sha`, holds on `"hold"`, fast-forward pushes exact `head_sha` on `"merge"`; deadline expiration cancels stalled step cleanly.

- Two hosts partitioned, same item, distinct answers in both arrival orders. Check pending until owner commit, one receipt winner, one user comment and one effect. Exercise wrong, changed and missing SHA, stale generation, changed base before push, clock rollback, revoked host and restored backup. Inject a crash after claiming delivery and after external success before recording it. No blind retries.

## Proof Command

```bash
cd cohors && ../scripts/blood.sh check && ../scripts/blood.sh lint && ../scripts/blood.sh test libs/rex_inbox libs/dux
```
Done when check, lint (0 findings), and all `rex_inbox` + `dux` tests pass.
