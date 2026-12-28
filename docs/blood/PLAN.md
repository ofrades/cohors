# HOM-39. Full Blood, full Cohors

Phase 1 design and local proofs are complete. Phase 2 builds the product. No live cutover has occurred.

> **Evidence:** [01 Blood](findings/01-blood-lang-and-packages.md) · [02 Hex & Omarchy](findings/02-hex-linux-and-omarchy.md) · [03 Crypt & blood-watch](findings/03-crypt-and-blood-watch.md) · [04 Cohors Audit](findings/04-cohors-current-audit.md) · [Seven spikes](../../spike/README.md) · [Sync design](SYNC.md) · [Initial schema](packages/01-schema.sql)

## Recommendation

Install one pinned Blood 0.0.25 binary and one user service per computer. Each service alone opens its local `pkg/bsqlite` WAL database. Each computer has a complete writable board and inbox. They exchange durable changes directly over Tailscale. The rex uses blood-web from either computer or the enrolled phone. The interface is a web page.

The repository host runs Blood dux and local T3 threads. The desktop handles membership and collection. The item owner accepts answers and sends D-Bus notifications. Blood TLS for the Worker is settled, with the risks and mitigations in §6. The public Worker uses Blood compiled to WASM with only the required JavaScript bridge to Cloudflare and D1. Retire TypeScript, Python, Bun and legacy units after acceptance.

## Decisions for the rex

| Decision | Recommendation |
|---|---|
| R2. Authorize the Phase 2 build | Proceed in §7 order subject to §8. |
| R4. Accept the rollback boundary | Soak for 24 hours first. Require a verified final snapshot of every replica and preserve the old installation until sign-off. The legacy board cannot read new writes. Decide whether to require a reverse migration before switching. |

---

## 1. Components and proof boundaries

| Subsystem | Old Implementation | New Full-Blood Implementation | Proof Status (`spike/`) |
|---|---|---|---|
| **Core CLI + Daemon + Watchdog** | Bun TS `tracker/` + Python `cohors-watch` (3 systemd units) | Single Blood `0.0.25` binary `cohors` + single `cohors.service` (`pkg/http` + `std.sys.Unix` `ctl.sock` + periodic ticks) | **Proved** (`spike/`, `920 KiB`, `8.8 MiB` RSS) |
| **Storage** | Full-snapshot `tracker.jsonl` loaded into in-memory `bun:sqlite` | Pure-Blood **`pkg/bsqlite` WAL** (`open_rw_with_key`, `synchronous=FULL`, clock sync, periodic checkpoint; zero `libsqlite3`) | **Proved** (`proof2_bsqlite`: 7,508 real lines in `87 ms`, 2 writers + `kill -9`, `integrity_check=ok`, `0` lost) |
| **Sync** | Machine-local state | Signed per-origin operations, owner-only effects, direct peer exchange and Tailscale LocalAPI admission | [Proof 6](../../spike/proof6_sync/README.md) demonstrated convergence, crash recovery and one approval winner on loopback, plus self WhoIs. Remote admission and automatic catch-up remain gates. |
| **Omarchy Notifications** | None | **Pure-Blood D-Bus** over `$DBUS_SESSION_BUS_ADDRESS` (`std.sys.Unix`, SASL `EXTERNAL`, `Notify`/`ActionInvoked`/`NotificationClosed`; zero C, zero `libsystemd`) | **Proved** (`proof1_dbus`: `406 KiB`, links `libc` only, live Quickshell `id=8` + `ActionInvoked` round-trip) |
| **Board & Rex Inbox UI** | 1,498-line hand-written `board.html` (30s poll) | **`blood-web` (`LiveSession` + `View<Msg>`)** served by `pkg/http` `BoundServer` + `SseHub.Memory` (`event: bw-op` live patches, light/dark via `prefers-color-scheme` + `data-bw-theme`; plain function only — visual design deferred) | **Proved** (`proof3_board_web`: `1.2 MiB`, `3` live `BWOP` SSE frames, light/dark, clean `SIGTERM`) |
| **Public App Inbox Worker** | TS Cloudflare Worker + D1 (`inbox/`) | **Blood `caps: []` → zero-import `wasm32-unknown-unknown`** (`197 KiB`) + ~65-line Cloudflare JS ESM D1 loader (`worker-entry.mjs`; zero TS/Bun/app logic). Preserve the exact Tesouro/Mohshoo contract | Public route subset and previous collector only (`proof4_worker`: real local `workerd`/Miniflare + D1, `/v1/health`, `/v1/messages`, rate-limit `429`, CT SHA-256 auth, `/ack`) |
| **`dux` Gate Workflow** | TS `cos/workflows/dux.ts` inside T3 workflow sandbox | **Blood `libs/dux` engine inside `cohors.service`** driving `t3 thread start/send/show/settle` + durable `bsqlite` state + owner-bound web inbox approvals | **Proved** (`proof5_dux_runner`: `520 KiB`, start + send + `kill -9` + resume + read + settle on `gemini-helium`) |
| **Agent MCP** | None | Built-in **`cohors mcp`** (stdio only, Blood `pkg/mcp` + `pkg/mcp/stdio`) attaching to `ctl.sock` | Verified in `01-blood` / `03-crypt` |

### 1.1. Availability and authority

A central database would make independent laptop use impossible. Follow [SYNC](SYNC.md) and [01a](packages/01a-replication.md). Each commit appends a signed operation and updates local views atomically. Peers exchange missing ranges every two seconds and on reconnect. Keep concurrent values, qualify colliding keys, retain deletes and show pending or disputed work. Order by causality, never a wall clock. Blob downloads resume separately.

Only the assigned owner can commit a terminal decision. During a partition a laptop can submit a desktop merge answer, which remains pending until the desktop checks the exact reviewed commit and accepts it. Never take over on timeout. A workflow on a local repository, a local question and ordinary edits can proceed while the other computer is away. An off-host effect waits. External calls with unknown outcomes require reconciliation.

## 2. Clean `cohors` Command Set & Old → New Table

No `home-tasks` binary, symlink, unit, `~/.config/home-tasks`, or `HOME_TASKS_*` env var remains. Local config and separate 0600 keys live under `~/.config/cohors/`, data to `~/.local/share/cohors/` (`cohors.db`, `blobs/`, `feedback/`), runtime socket to `$XDG_RUNTIME_DIR/cohors/ctl.sock`, env overrides to `COHORS_DATA`, `COHORS_CONFIG`, `COHORS_OWNER=1`.

| Old (`home-tasks` / `cohors-watch`) | New (`cohors`) | Notes |
|---|---|---|
| `home-tasks list [--project --status --priority --label --search --limit --json]` | `cohors task list [--project --status --priority --label --search --limit --json]` | Default still shows open or all via `--all`; strict flags kept |
| `home-tasks show <KEY> [--json]` | `cohors task show <KEY> [--json]` | Includes comments (`#seq`), subtasks, attachments, active workflow/inbox |
| `home-tasks create --project P --title T ...` | `cohors task new --project P --title T ...` | Assign a local number and permanent ID. Qualify collisions. |
| `home-tasks update <KEY> [--status --priority ... --force]` | `cohors task edit <KEY> ...` / `cohors task move <KEY> <STATUS> [--force]` | Enforces `Spec:`, `Contract:`, non-bypassable `done`-requires-dux on BOTH CLI & HTTP |
| `home-tasks comment <KEY> --body ...` | `cohors task comment <KEY> --body ...` | Same agent-shell identity guard & `@coordinator` handoff |
| `home-tasks attach <KEY> --file PATH` | `cohors task attach <KEY> --file PATH` | Stores verified content at `blobs/<sha256>` |
| `home-tasks overview` / `board` / `counts` | `cohors overview` / `cohors board` / `cohors counts` | Top-level read views |
| `home-tasks project[s] list\|create\|delete` | `cohors project list\|new\|rm` | Same prefix rules |
| `home-tasks label[s] list\|create` | `cohors label list\|new` | Reject local duplicates and surface concurrent ones |
| `home-tasks coordinator status\|login\|catch-up\|logout` | `cohors dux status\|login\|catch-up\|logout` | Plus `cohors run start\|list\|show\|cancel` for Blood-driven gate runs! |
| *(new)* | `cohors peer add NODE [--web]` / `cohors peer remove NODE` / `cohors peer status` | Owner administration on desktop. Status shows membership, lag, gaps and unsynced work. |
| *(new)* | `cohors conflict list` / `cohors conflict resolve ID --heads SET --choice VALUE` | Compare versions, restore or confirm deletion explicitly. |
| *(new)* | `cohors inbox ask\|list\|show\|resolve\|wait` | Rex decision inbox (`decision`, `merge_approval`, `app_message`, `fyi`) |
| `home-tasks inbox status\|show\|pull\|triage\|answer` | `cohors feedback status\|show\|pull\|triage\|reply` | Clean split: `inbox` = rex decisions; `feedback` = external app messages |
| `home-tasks onboarding pending\|clear` / `resolve-models` / `group-workflows` | `cohors config onboarding pending\|clear` / `cohors config models` / `cohors dux group` | Consolidated under `config` & `dux` |
| `home-tasks serve` / `open` / `init` / `export` | `cohors serve` / `cohors open [KEY]` / `cohors init` / `cohors backup <PATH>` / `cohors mcp` | Service-owned verified snapshot and blob manifest |

---

## 3. Complete Machine Caller Inventory (Read-Only — Update Together at Switchover)

Every file/unit/link on this machine referencing `home-tasks`, `HOME_TASKS*`, or `cohors-watch` (must be updated in the same switchover):

| Category | Exact Paths Found | Action at Switchover |
|---|---|---|
| **Global docs & workspace** | `~/Work/AGENTS.md` (4 refs), `~/Work/docs/tracker.md` (58 refs), `~/Work/cos/preferences.md` | Rewrite commands/paths to `cohors` |
| **Project agent docs** | `~/Work/ofrades/mohshoo/{AGENTS.md,CLAUDE.md}`, `~/Work/ofrades/tesourofieis/{AGENTS.md,CLAUDE.md}`, `~/Work/ofrades/bursa/AGENTS.md`, `~/Work/ofrades/codof/AGENTS.md` | Update CLI instructions to `cohors` |
| **Repo docs & roles** | `README.md`, `cos/roles/dux/SKILL.md`, `cos/roles/praefectus/SKILL.md`, `cos/routing/policy.md`, `cos/workflows/README.md` | Rewrite for `cohors` CLI & Blood `dux` engine; delete `cos/workflows/dux.ts` & `cos/bin/cohors-watch` |
| **T3 workflows dir** | `~/.t3/workflows/dux.ts` (symlink), `~/.t3/workflows/dux-v25.ts`, `~/.t3/workflows/repo-task.ts` | Remove old TS workflow files/symlink once Blood `dux` takes over |
| **Systemd user units** | `~/.config/systemd/user/{home-tasks.service,home-tasks-inbox.service,home-tasks-inbox.timer,cohors-watch.service,cohors-watch.timer}` | Disable & remove all 5; enable single `cohors.service` |
| **Binaries & config** | `~/.local/bin/home-tasks` (symlink), `~/.config/home-tasks/{inbox.env,inbox-wrangler.toml,.wrangler/}` | Remove symlink; move non-secret settings to `~/.config/cohors/inbox.env` and provision fresh 0600 collector keys on desktop only |
| **Agent memory files** | `~/.claude/projects/-home-ofrades-Work/memory/dont-steer-owner-run-threads.md` | Update `home-tasks` references to `cohors` |
| **Stale scratch clones** | `~/Work/scratch/{m282-tree,moh279-snapshot,moh303-master,moh304-t2-head}/{AGENTS,CLAUDE}.md` | Ignore (old snapshots; delete when cleaning scratch) |

---

## 4. `blood-web` Gaps, Blood `dux` vs T3 Workflows & Upstream Notes

### 4.1 What `blood-web` Cannot Do (and How Cohors Handles It)
Proof 3 proved `web.LiveSession` + `http.SseHub.Memory` works cleanly in light & dark mode, and exposed 6 concrete gaps:
1. **No per-tab session ID or CSRF token in `connectLive`:** `blood-dom.js` POSTs `{slot, kind, value}` to one URL. *Way through:* mint an unguessable per-connection `sid` in the SSR page (`connectLive('/events?sid=…','/event?sid=…')`), keep a bounded `SecureMap<str, LiveSession>` (max 32 tabs, idle-evicted), bind it to the admitted principal, require exact Host and Origin plus CSRF checks on all mutations and redact session URLs from logs.
2. **No `EventSource` command in WASM islands:** Solved by using server-owned `LiveSession` (`connectLive`), which requires zero client WASM.
3. **No HTML5 drag-and-drop (`dragstart`/`drop`):** Use click/select status controls (works cleanly with keyboard and mobile too).
4. **No binary file upload event:** Attachments use a standard `<form method="post" enctype="multipart/form-data" action="/api/task/{key}/attach">` (zero custom JS).
5. **No `localStorage` API beyond `bw-theme`:** Replicate read receipts for the comment IDs actually displayed.
6. **No dev server/HMR & upstream pre-alpha warning:** Pin `blood-web` to exact commit `0cad9e775519704e4b986a0b8c9a15ffa6078bd4`.
- *Upstream report candidate (do not file ourselves):* adding `sid`/CSRF header support to `connectLive` in `blood-web/js/blood-dom.js` and adding a generic `SQL`/`HOST_CALL` action to `blood-web/js/blood-worker.js`.

### 4.2 Blood `dux` Engine vs T3 Workflows (`cos/workflows/dux.ts`)
Proof 5 demonstrated local thread control and restart from a saved phase. `t3 environment link/list/unlink` manages linked environments. Environment-aware T3 tools can start and read remote threads, but the inspected CLI has no environment selector on `t3 thread start/show/send/settle`. Use the CLI at the recorded host. Keep T3 links optional for remote thread access. Cohors owns data replication, decisions and routing regardless of link availability.

| T3 Workflow Primitive | Still Native in `t3 thread` CLI? | How Blood `cohors` Replaces It |
|---|---|---|
| **Git worktrees** | **Yes** (`t3 thread start --worktree <ref> --branch <name>`) | Zero loss — invoke `t3 thread start --worktree` directly |
| **Structured results (`t3_submit_output`)** | **Yes** (`t3 thread start/send --output-schema <file> --json`) | Zero loss — write gate JSON schemas to temp/data dir and pass `--output-schema` |
| **Model & reasoning options** | **Yes** (`--provider`, `--model`, `--option id=val`) | Zero loss — read from `bsqlite` `config` routing |
| **Step replay & crash recovery** | Lost (was Effect journal) | Persist runs, steps and effect claims on the assigned host. Reconcile uncertain calls before retry. |
| **Time limits (`4h`/`2h`/`48h`)** | Lost (was `agent(..., timeout)`) | Replaced by `deadline_at` columns checked on daemon `TimerHeap` tick -> marks step timed out & alerts rex/dux |
| **Concurrency cap (`within("praefecti", 4)`)** | Lost | Replaced by `bsqlite` active-run counter + FIFO queue per host inside its service |
| **Human gates** | Previously `t3 workflow signal` | Only the item owner accepts a request once and records a durable receipt. Wake the local run or deliver choice, note and item ID to the pinned thread. |

---

## 5. Data: One-Time Import, Native Backups & Honest Rollback

- **Live source of truth today:** `~/Work/scratch/cohors-public/tracker/data/tracker.jsonl` (`7,508` lines as of 28 Dec; **never** `~/Work/tracker/data/tracker.jsonl`, which is stale from 21 Dec).
- Import once on the desktop, into an empty isolated service through a private socket. The throwaway importer reads legacy files and sends typed records. Only the service opens the DB. Verify all ten legacy tables by counts and canonical SHA-256 per field, check blob bytes and preserve IDs. Emit signed baseline operations without side effects. Keep private feedback and local settings out of replication. Enroll other devices from this history. Never independently import or clone a live database.
- Each service checkpoints WAL, takes a consistent 0600 snapshot and verifies integrity. Keep 14 daily copies with matching blob manifests and verified content. Restore offline in recovery mode under a new identity, reconcile retained history and fence old executors before enabling new work. Never replay approvals from a backup.
- To roll back, freeze writes and effects on every installation. Save all replicas including unsynced changes. Stop their units, then restore the previous service, CLI and compatible private collector together. The old JSONL lacks all post-cutover changes. Keep snapshots for reconciliation and never silently discard pending decisions or edits. Leave the legacy folder untouched until acceptance.

---

## 6. Private collector protocol

The rex accepted the risk of Blood 0.0.25's unaudited TLS and crypto. The desktop uses `http.tls.Live` for the one Worker origin. Keep the existing Tesouro and Mohshoo URL, device authentication, health, CORS, payloads, limits, statuses, headers and retention unchanged. Only the private `/v1/collector/*` protocol changes. Proof 4 tested the previous authentication scheme. Packages 02 and 06 must pass new cross-implementation fixtures before release.

| Boundary | Required behavior |
|---|---|
| Transport | Fixed HTTPS origin and allowlisted paths, system roots, SNI and hostname verification, TLS 1.3, no redirects, no insecure fallback, no caching, bounded responses and 20 s deadline. Fail closed on certificate or clock errors. |
| Key | Provision independent 32-byte random request and response keys out of band as Worker secrets and desktop-only files (0600). Rotate via key ID with a short overlap. Retire the old token and reject bearer credentials. No key in a request, URL, log, process argument, child environment, replicated state or backup. |
| Request | HMAC-SHA-256 over length-prefixed UTF-8 fields (four-byte big-endian byte lengths), in order `cohors-req-v1`, key ID, exact HTTPS origin, uppercase method, path with exact query, decimal Unix seconds, fresh 128-bit random nonce in lowercase hex, stable operation ID, lowercase SHA-256 hex of exact body bytes (empty for GET). Use single headers `X-Cohors-Key`, `X-Cohors-Time`, `X-Cohors-Nonce`, `X-Cohors-Operation` and `X-Cohors-MAC` (lowercase hex tag). Reject duplicate or ambiguous encodings. Validate path, size, ±60 s Worker time and constant-time MAC before SQL. |
| Replay | For every route including reads insert `(key_id,nonce)` with a unique constraint, expiring only after the validity window plus margin (retain 5 min). Use a plain INSERT first in the same [D1 batch transaction](https://developers.cloudflare.com/d1/worker-api/d1-database/) as access. A duplicate aborts the batch. Never serve a replay. Purge expired entries on schedule. |
| Lost reply | Retry with fresh date and nonce, same operation ID. For writes persist the operation ID, method/target/body digest and result with the mutation. Identical retries return the stored result without a second write. Refuse changed input. Keep receipts for the message lifetime and never recreate expired messages. |
| Response | Authenticate successful responses before acting. Same encoding, response key, fields `cohors-res-v1`, lowercase hex request tag, decimal status and lowercase SHA-256 hex of exact response bytes. Send lowercase hex in `X-Cohors-MAC`. Reject wrong nonce binding, tampering and missing tags. Never acknowledge before durable local capture. Return only required fields. Redact bodies, codes and signatures from diagnostics. |

A network fault could still expose private message text or allow denial of service. A MAC gives no confidentiality and a live request can be relayed once. The unaudited handshake and shared crypto implementation remain risks. Rate-limit the private routes separately, isolate per-request WASM state and keep originals only on the collector until expiry.

---

## 7. Work Packages (Risk-First Wave Order — `docs/blood/packages/`)

Start the store and Worker first. Prove the reducer against the initial schema before building domain writers. Time budgets are estimates, with real-device verification and the 24-hour soak separate.

| Wave | Pkg | Name | Depends On | Parallel With | Time | Proof Gate |
|---|---|---|---|---|---|---|
| **1** | [01](packages/01-toolchain-core-and-bsqlite.md) | Pinned Blood `0.0.25`, `libs/core`, `libs/store` (`pkg/bsqlite` WAL) | — | `02` | 90m | `bsqlite` schema, `open_rw_with_key`, crash & backup tests pass |
| **1** | [01a](packages/01a-replication.md) | Signed changes and deterministic projections | `01` | `02`, `03` | 90m | Partition, replay, conflict, blob and recovery suite |
| **1** | [02](packages/02-worker-wasm-d1.md) | Blood→WASM Cloudflare Worker + D1 (`worker/`) | — | `01` | 90m | `0`-import `.wasm` passes full Tesouro/collector/rate-limit suite on local `workerd`+D1 |
| **1** | [03](packages/03-pure-blood-dbus-notify.md) | Pure-Blood D-Bus notifier & listener (`libs/notify`, zero C) | `01` | `02`, `04`, `05` | 75m | Unit + live session-bus `ActionInvoked` proof, links `libc` only |
| **2** | [04](packages/04-domain-guards-and-overview.md) | Domain CRUD, guards, overview, config & watchdog (`libs/domain`) | `01a` | `03`, `05` | 90m | Guards, `seq`, identity, overview, watchdog tests pass |
| **2** | [05](packages/05-rex-inbox-and-dux-engine.md) | Rex inbox state machine + Blood `dux` gate engine (`libs/rex_inbox`, `libs/dux`) | `01a` | `03`, `04` | 105m | Atomic resolve (late/dup/stale head refused), `t3 thread` gate + `kill -9` resume tests pass |
| **2** | [06](packages/06-app-inbox-collector-triage.md) | Desktop Blood TLS collector and no-tools triage | `02`, `04`, `05` | `07` | 75m | 3-phase dedup, `0600` originals, NDJSON `tools:[]` proof pass |
| **2** | [08a](packages/08a-tailnet-peers.md) | Tailscale identity, enrollment and peer exchange | `01a` | `04`, `05`, `06` | 90m | Deny unlisted nodes, signed automatic catch-up and revocation |
| **3** | [07](packages/07-board-blood-web-ui.md) | `blood-web` live board & rex inbox UI (`libs/board_web`, light/dark, function only) | `04`, `05` | `06` | 90m | Per-tab `LiveSession`, CSRF, light/dark, `BWOP` SSE diff & multipart attach tests pass |
| **3** | [08](packages/08-daemon-http-sse-ipc.md) | `cohors` daemon: `pkg/http` + `SseHub`, `ctl.sock`, ticks & signals (`libs/server`) | `03`, `04`, `05`, `06`, `07`, `08a` | — | 90m | Zero-trap handlers, SSE broadcast, `ctl.sock` RPC, `SIGTERM` exit `0` pass |
| **4** | [09](packages/09-cli-mcp-and-oneshot-import.md) | Single `cohors` binary (`cmd/cohors`), stdio `pkg/mcp` & throwaway `tools/import_legacy/` | `08` | — | 90m | All `cohors` commands, `mcp` stdio, and 100% content-hash import proof pass |
| **4** | [10](packages/10-install-switchover-and-cleanup.md) | Omarchy `install.sh`/`uninstall.sh`, `cohors.service`, port-4681 soak & full cleanup runbook | `02`, `09` | — | 75m | Sandboxed install/uninstall, 24h soak checklist, caller migration & TS/Py/Bun deletion list verified |

## 8. Stop / Abort Lines (Stop and Tell the Rex Immediately If Hit)

1. **Wave 1 failure gate:** If Mistral/DeepSeek cannot pass Packages `01` (`bsqlite`), `01a` (replication), `02` (WASM Worker+D1), or `03` (pure-Blood D-Bus) within 2× their time budget, or hits an unrecoverable Blood `0.0.25` compiler bug.
2. **Data integrity gate:** Any `PRAGMA integrity_check != ok`, lost committed transaction, or WAL frame exhaustion in `pkg/bsqlite` under concurrent soak.
3. **`blood-web` / `pkg/http` soak gate:** Any unhandled runtime trap (`exit 101`), SSE memory growth, or broken DOM patch during the 24 h port-4681 soak test (Package `10`).
4. **Public contract gate:** Any discrepancy in Worker responses for live Tesouro `/v1/messages` payloads on local `workerd`+D1 before cutover.
5. **Replication and access gate.** Stop on a missing operation or blob, hidden conflict, divergent replay, unauthorized access, duplicate execution, stale or double acceptance, or failure of automatic two-machine catch-up.
6. **Collector gate.** Stop on a key leak, unsafe TLS fallback, replay acceptance, unverified response, repeated mutation or private data in shared history.
