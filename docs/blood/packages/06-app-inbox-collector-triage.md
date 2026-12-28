# Package 06: App Inbox Collector (`curl`) & No-Tools Triage

- **Depends on:** Package `03` (`cohors_domain`) and Package `04` (`cohors_rex_inbox`)
- **Can run in parallel with:** None (waits on 03 & 04; precedes 07)
- **Time limit:** 75 minutes

## Goal

Port `tracker/src/inbox.ts` and `tracker/src/triage.ts` into `cohors/libs/app_inbox/`: pull-only Cloudflare Worker collector (using system `curl` via `std.sys.Process` to stay completely off Blood's unaudited `pkg/tls`!), atomic `0600` local original storage & expiry purge, task deduplication by `Inbox-ID:`, strict no-tools `claude`/`pi` triage subprocess with NDJSON `tools: []` verification, daily quota cap, and automatic creation of `app_message` items in `cohors_rex_inbox`.

## Mandatory Pre-Reading (Read First!)

1. `/home/ofrades/.cache/checkouts-cohors/blood/skills/blood/SKILL.md` and `docs/guide/{language,effects,traps}.md`
2. `tracker/src/inbox.ts`, `tracker/src/triage.ts`, `tracker/src/inbox.test.ts`, `tracker/src/triage.test.ts` (read-only)
3. `cohors/libs/domain/tasks.blood` (Package 03) and `cohors/libs/rex_inbox/inbox.blood` (Package 04)
4. `docs/blood/PLAN.md` (§4 "How App Messages Arrive")

## Safety Rules (Strict)

- **Do NOT use Blood `pkg/tls` or `pkg/http` client for outbound HTTPS to the Worker.** Blood's TLS is unaudited pre-alpha (`01-blood:§3.1`). Invoke system `curl` (`--silent --show-error --fail-with-body --max-time 20 --proto =https,http`, passing auth header via stdin `-K -` so the bearer token never appears in `/proc/<pid>/cmdline`!).
- Never read or print `~/.config/home-tasks/inbox.env` or hit the live Worker in tests.
- Never commit real app messages or real task text.
- Touch **only** `cohors/libs/app_inbox/`.

## Files You May Create / Change

- `cohors/libs/app_inbox/package.blood`
- `cohors/libs/app_inbox/worker_client.blood` (`WorkerClient` service + `WorkerClient.Curl` live layer + stub test layer)
- `cohors/libs/app_inbox/triage.blood` (sanitization, PII rejection, nonce-delimited prompt, strict 5-key JSON parser, no-tools `claude`/`pi` runner + NDJSON isolation verifier)
- `cohors/libs/app_inbox/collector.blood` (`pull_inbox`, `triage_inbox_task`, `answer_inbox_task`, `read_inbox_original`, `inbox_status`, expiry purge, quota)
- `cohors/libs/app_inbox/app_inbox_tests.blood`

## Exact Interface to Neighbours

Namespace `cohors_app_inbox`. Depends on `cohors_core`, `cohors_sqlite`, `cohors_store`, `cohors_domain`, `cohors_rex_inbox`.

### 1. Injectable Services
```blood
pub service WorkerClient {
    fn fetch_new(limit: u64) -> Vec<WorkerMessage> fails { cohors_core.CohorsError }
    fn ack(msg_id: str, task_key: Option<str>) fails { cohors_core.CohorsError }
    fn answer(msg_id: str, text: str) fails { cohors_core.CohorsError }
}

pub service TriageRunner {
    fn run_no_tools(prompt: str, cfg: TriageConfig) -> str fails { cohors_core.CohorsError }
}
```
- `WorkerClient.Curl`: validates `INBOX_URL` (HTTPS, or `http://127.0.0.1` / `http://localhost` only) and `INBOX_COLLECTOR_TOKEN` (>= 32 chars). Passes `Authorization: Bearer ...` via `curl -K -` stdin, never CLI args.
- `TriageRunner.Live`: supports `INBOX_TRIAGE_ADAPTER` (`claude` default | `pi` | `none`), `INBOX_TRIAGE_MODEL` (default `claude-haiku-5-5`), 45s timeout, empty temp cwd, minimal env. For `claude`, asserts NDJSON `system/init` has `tools: []` and `mcp_servers: []`, zero tool-use events, zero spawned subagents (`tracker/src/triage.ts:305-397`).

### 2. Collector Operations
- `pull_inbox(mut db, data_dir: str, run_triage: bool, now_iso: str) -> PullInboxResult needs { WorkerClient, TriageRunner, std.sys.Fs, std.sys.Env, std.sys.Clock, std.sys.Random }`
  - Purges expired local originals (`expires_at <= now_iso`) and `.tmp` files > 1h old.
  - Strict 3-phase ordering per message:
    1. Write full original atomically with mode `0600` inside `0700` `<dataDir>/inbox/<id>.json`.
    2. Dedup against existing `label="inbox"` tasks (`Inbox-ID:` header). If new, create `backlog`/`none` task with metadata-only description (query/fragment stripped from `page`, `Reply-Email: yes|no`), and create an `AppMessage` item in `cohors_rex_inbox`.
    3. Ack message on Worker (`WorkerClient.ack(id, .Some(task_key))`).
  - If `run_triage`, runs quota-capped triage (`min(maxPerPull, maxPerDay - count)`), updates task title/labels/comment, updates the `AppMessage` rex inbox item summary, and emits one batch coordinator handoff notice if `created.len() > 0`.
- `triage_inbox_task(mut db, data_dir: str, task_key: str, now_iso: str) -> TriageOutcome`
- `answer_inbox_task(mut db, data_dir: str, task_key: str, body: str, now_iso: str) -> AnswerResult` (calls `WorkerClient.answer`, records sent answer in `0600` local original, resolves matching `AppMessage` rex inbox item if open)
- `read_inbox_original(mut db, data_dir: str, task_key: str) -> InboxShowResult`
- `inbox_status(mut db) -> InboxStatus`

## Tests to Write (`cohors/libs/app_inbox/app_inbox_tests.blood`)

- 3-phase ordering & idempotent dedup: pulling same `msg_id` twice creates only 1 task and 1 `AppMessage` rex inbox item.
- `0600` local original write + expiry purge removes expired originals while keeping unexpired ones.
- `triage`: strict 5-key JSON parser rejects markdown fences, extra keys, control/bidi chars, emails, phone numbers; drops unknown `possible_duplicate_key`; NDJSON verifier aborts if `tools` is non-empty or any `tool_use` block appears.
- Daily quota enforcement caps triage runs across multiple pulls on the same UTC day.
- `answer_inbox_task` calls `WorkerClient.answer`, updates local original, and resolves the open `AppMessage` rex inbox item.
- `WorkerClient.Curl` URL validation refuses cleartext non-loopback `http://example.com` and short tokens (< 32 chars).

## Proof Command

```bash
cd cohors && ../scripts/blood.sh check && ../scripts/blood.sh lint && ../scripts/blood.sh test libs/app_inbox
```
Done when check, lint (0 findings), and all app_inbox tests pass.
