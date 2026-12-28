# Package 06: Pull-Only Feedback Collector & No-Tools Triage (`libs/feedback`)

- **Wave:** 2
- **Depends on:** Packages `04` (`cohors_domain`) and `05` (`cohors_rex_inbox`)
- **Can run in parallel with:** Package `07` (`libs/board_web`) — zero file overlap
- **Time limit:** 75 minutes

## Goal

Port `tracker/src/inbox.ts` and `tracker/src/triage.ts` into pure Blood under `cohors/libs/feedback/`: pull-only Cloudflare Worker collector (`cohors feedback pull|triage|reply|show|status`), atomic `0600` local original storage & expiry purge, task deduplication by `Inbox-ID:`, strict no-tools `claude`/`pi` triage with NDJSON `tools: []` proof, daily quota cap in `bsqlite`, and automatic `AppMessage` item creation in `cohors_rex_inbox`.

## Mandatory Pre-Reading (Read First!)

1. `~/.cache/checkouts-cohors/blood/skills/blood/SKILL.md` and `docs/guide/{language,effects,traps}.md`
2. `docs/blood/PLAN.md` (§6 TLS Security Argument — Rex Decision R1!)
3. Read-only references: `tracker/src/inbox.ts`, `tracker/src/triage.ts`, `tracker/src/inbox.test.ts`, `tracker/src/triage.test.ts`
4. `cohors/libs/domain/tasks.blood` (Package `04`) and `cohors/libs/rex_inbox/inbox.blood` (Package `05`)

## Safety Rules (Strict)

- **TLS exception (Decision R1):** Default `WorkerClient.Curl` invokes system `curl` (`--silent --show-error --fail-with-body --max-time 20 --proto =https --tlsv1.2`, passing `Authorization: Bearer ...` via stdin `-K -` so the token never appears in `/proc/<pid>/cmdline`). Keep `WorkerClient` as a clean Blood `service` so swapping to Blood `pkg/tls/openssl` later is a 1-layer change if rex approves!
- Config env file is `~/.config/cohors/inbox.env` (never `~/.config/home-tasks/`). Never read or print real secrets or hit the live Worker in tests.
- Touch **only** `cohors/libs/feedback/`.

## Files You May Create / Change

- `cohors/libs/feedback/package.blood` (`name: "cohors_feedback"`, deps: `cohors_core`, `cohors_store`, `cohors_domain`, `cohors_rex_inbox`)
- `cohors/libs/feedback/worker_client.blood` (`WorkerClient` service + `WorkerClient.Curl` live layer + stub test layer)
- `cohors/libs/feedback/triage.blood` (sanitization, PII rejection, nonce-delimited prompt, strict 5-key JSON parser, no-tools `claude`/`pi` runner + NDJSON `tools: []` verifier)
- `cohors/libs/feedback/collector.blood` (`pull_feedback`, `triage_task`, `reply_task`, `read_original`, `feedback_status`, expiry purge, daily quota in `bsqlite` `kv_meta`)
- `cohors/libs/feedback/feedback_tests.blood`

## Exact Interface to Neighbours

Namespace `cohors_feedback`:
- `WorkerClient` service: `fetch_new(limit: u64) -> Vec<WorkerMessage>`, `ack(msg_id: str, task_key: Option<str>)`, `answer(msg_id: str, text: str)` (validates `COHORS_FEEDBACK_URL` / `INBOX_URL` is HTTPS or loopback HTTP, token >= 32 chars).
- `TriageRunner` service: `run_no_tools(prompt: str, cfg: TriageConfig) -> str` (verifies `system/init` `tools: []` & `mcp_servers: []`, zero tool-use blocks, zero subagents).
- `pull_feedback(mut store, data_dir: str, run_triage: bool, now_iso: str) -> PullResult`:
  1. Purges expired `<data_dir>/feedback/<id>.json` (`expires_at <= now_iso`) and stale `.tmp` files > 1h.
  2. Writes full original atomically `0600` in `0700` `<data_dir>/feedback/<id>.json`.
  3. Dedup by `Inbox-ID:` against `label="feedback"` / `label="inbox"` tasks; creates `backlog`/`none` task with metadata-only description + creates `AppMessage` row in `cohors_rex_inbox`.
  4. Calls `WorkerClient.ack(id, .Some(task_key))`.
  5. Quota-capped triage (`min(maxPerPull, maxPerDay - count)`), updates task title/labels/comment and `AppMessage` summary, emits one batch dux handoff notice.
- `triage_task`, `reply_task` (calls `WorkerClient.answer`, records answer in `0600` local original, resolves open `AppMessage` in `cohors_rex_inbox`), `read_original`, `feedback_status`.

## Tests to Write (`feedback_tests.blood`)

- 3-phase ordering & idempotent dedup (same `msg_id` pulled twice creates 1 task + 1 `AppMessage`).
- `0600` original file persistence + expiry purge.
- Strict 5-key triage parser rejects markdown fences, extra keys, control/bidi chars, emails, phones; NDJSON verifier aborts if `tools` is non-empty or any `tool_use` event appears.
- Daily quota cap in `bsqlite` `kv_meta`.
- `reply_task` sends answer and resolves matching `AppMessage` rex inbox item.
- `WorkerClient.Curl` refuses non-loopback `http://` and short tokens (< 32 chars).

## Proof Command

```bash
cd cohors && ../scripts/blood.sh check && ../scripts/blood.sh lint && ../scripts/blood.sh test libs/feedback
```
Done when check, lint (0 findings), and all feedback tests pass.
