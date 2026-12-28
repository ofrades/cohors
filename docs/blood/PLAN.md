# HOM-39 Plan: Full Blood, Full Cohors

> **Status:** Phase 1 complete (revised after rex's full-Blood, full-Cohors decision and commit `5622fa0`). All 5 risky parts are proved live in `spike/`. No live service, data, DND setting, or `~/.blood/bin` was touched.
> **Evidence:** [01 Blood](findings/01-blood-lang-and-packages.md) · [02 Hex & Omarchy](findings/02-hex-linux-and-omarchy.md) · [03 Crypt & blood-watch](findings/03-crypt-and-blood-watch.md) · [04 Cohors Audit](findings/04-cohors-current-audit.md) · [All 6 Spikes](../../spike/README.md)

## Recommendation

**Go — full Blood `0.0.25`, full Cohors.** Build **one Blood binary (`cohors`)**, **one user systemd service (`cohors.service`)**, **one pure-Blood database (`pkg/bsqlite` WAL)**, **one pure-Blood D-Bus notifier** (zero C, zero `libsystemd`), **one `blood-web` live board & rex inbox**, **one Blood `dux` workflow engine** driving `t3 thread` CLI, and **one Blood→WASM Cloudflare Worker** (with the minimum ~65-line Cloudflare JS D1 loader required by `workerd`). At switchover, delete all TypeScript, Python, Bun, `home-tasks` names, and old units from the repository.

**One explicit safety exception to bring to the rex (TLS):** Keep system `curl` (OpenSSL + Arch CA bundle) for the **single outbound HTTPS pull** from the Cloudflare Worker (`INBOX_COLLECTOR_TOKEN` + users' private messages) until Blood's `pkg/tls` is audited or `pkg/tls/openssl` ships in a pinned release. See §6 below.

## Decisions Only the Rex Can Make

*(Naming `cohors`, `pkg/bsqlite` WAL storage, and risk-first package order are settled with the dux.)*

| # | Decision | Options | Recommendation |
|---|---|---|---|
| **R1** | **Outbound Worker pull TLS exception** | System `curl` for this single internet call until `pkg/tls` is audited / `pkg/tls/openssl` lands vs pure Blood `pkg/http` TLS now | **System `curl` for this single call** (safety of people's private messages wins over purity; ~30 lines, zero C of ours) |
| **R2** | **Approve full Blood Phase 2 build** | Proceed to Phase 2 (Mistral/DeepSeek) starting with Wave 1 riskiest packages (`bsqlite` store + WASM Worker + pure-Blood D-Bus) vs pause | **Proceed**, gated by the stop lines in §8 |
| **R3** | **Merge approval on desktop toast** | Clicking a `merge_approval` toast always opens the inbox item in browser vs adding a 1-click "Merge" button on the toast | **Always open inbox item** (prevents accidental merges; `fyi` toasts allow 1-click Dismiss) |
| **R4** | **Switchover rollback window** | Accept that rolling back to the untouched old `cohors-public` folder after a day of use loses tasks/comments/decisions made during that day vs keeping a daily manual export during week 1 | **Accept clean break** after a 24 h port-4681 soak; keep old folder untouched until rex signs off |

---

## 1. What Every Part Becomes (Zero TS, Python, Bun, or Custom C Left)

| Subsystem | Old Implementation | New Full-Blood Implementation | Proof Status (`spike/`) |
|---|---|---|---|
| **Core CLI + Daemon + Watchdog** | Bun TS `tracker/` + Python `cohors-watch` (3 systemd units) | Single Blood `0.0.25` binary `cohors` + single `cohors.service` (`pkg/http` + `std.sys.Unix` `ctl.sock` + periodic ticks) | **Proved** (`spike/`, `920 KiB`, `8.8 MiB` RSS) |
| **Storage** | Full-snapshot `tracker.jsonl` loaded into in-memory `bun:sqlite` | Pure-Blood **`pkg/bsqlite` WAL** (`open_rw_with_key`, `synchronous=FULL`, clock sync, periodic checkpoint; zero `libsqlite3`) | **Proved** (`proof2_bsqlite`: 7,508 real lines in `87 ms`, 2 writers + `kill -9`, `integrity_check=ok`, `0` lost) |
| **Omarchy Notifications** | None | **Pure-Blood D-Bus** over `$DBUS_SESSION_BUS_ADDRESS` (`std.sys.Unix`, SASL `EXTERNAL`, `Notify`/`ActionInvoked`/`NotificationClosed`; zero C, zero `libsystemd`) | **Proved** (`proof1_dbus`: `406 KiB`, links `libc` only, live Quickshell `id=8` + `ActionInvoked` round-trip) |
| **Board & Rex Inbox UI** | 1,498-line hand-written `board.html` (30s poll) | **`blood-web` (`LiveSession` + `View<Msg>`)** served by `pkg/http` `BoundServer` + `SseHub.Memory` (`event: bw-op` live patches, light/dark via `prefers-color-scheme` + `data-bw-theme`; plain function only — visual design deferred) | **Proved** (`proof3_board_web`: `1.2 MiB`, `3` live `BWOP` SSE frames, light/dark, clean `SIGTERM`) |
| **Public App Inbox Worker** | TS Cloudflare Worker + D1 (`inbox/`) | **Blood `caps: []` → zero-import `wasm32-unknown-unknown`** (`197 KiB`) + ~65-line Cloudflare JS ESM D1 loader (`worker-entry.mjs`; zero TS/Bun/app logic). Exact Tesouro/Mohshoo HTTP contract preserved | **Proved** (`proof4_worker`: real local `workerd`/Miniflare + D1, `/v1/health`, `/v1/messages`, rate-limit `429`, CT SHA-256 auth, `/ack`) |
| **`dux` Gate Workflow** | TS `cos/workflows/dux.ts` inside T3 workflow sandbox | **Blood `libs/dux` engine inside `cohors.service`** driving `t3 thread start/send/show/settle` + durable `bsqlite` state + native rex inbox approvals | **Proved** (`proof5_dux_runner`: `520 KiB`, start + send + `kill -9` + resume + read + settle on `gemini-helium`) |
| **Agent MCP** | None | Built-in **`cohors mcp`** (stdio only, Blood `pkg/mcp` + `pkg/mcp/stdio`) attaching to `ctl.sock` | Verified in `01-blood` / `03-crypt` |

---

## 2. Clean `cohors` Command Set & Old → New Table

No `home-tasks` binary, symlink, unit, `~/.config/home-tasks`, or `HOME_TASKS_*` env var remains. All config/secrets move to `~/.config/cohors/` (`inbox.env`), data to `~/.local/share/cohors/` (`cohors.db`, `blobs/`, `inbox/`), runtime socket to `$XDG_RUNTIME_DIR/cohors/ctl.sock`, env overrides to `COHORS_DATA`, `COHORS_CONFIG`, `COHORS_OWNER=1`.

| Old (`home-tasks` / `cohors-watch`) | New (`cohors`) | Notes |
|---|---|---|
| `home-tasks list [--project --status --priority --label --search --limit --json]` | `cohors task list [--project --status --priority --label --search --limit --json]` | Default still shows open or all via `--all`; strict flags kept |
| `home-tasks show <KEY> [--json]` | `cohors task show <KEY> [--json]` | Includes comments (`#seq`), subtasks, attachments, active workflow/inbox |
| `home-tasks create --project P --title T ...` | `cohors task new --project P --title T ...` | Same flags; auto-numbers per project |
| `home-tasks update <KEY> [--status --priority ... --force]` | `cohors task edit <KEY> ...` / `cohors task move <KEY> <STATUS> [--force]` | Enforces `Spec:`, `Contract:`, non-bypassable `done`-requires-dux on BOTH CLI & HTTP |
| `home-tasks comment <KEY> --body ...` | `cohors task comment <KEY> --body ...` | Same agent-shell identity guard & `@coordinator` handoff |
| `home-tasks attach <KEY> --file PATH` | `cohors task attach <KEY> --file PATH` | Copies into `blobs/<ulid>/` |
| `home-tasks overview` / `board` / `counts` | `cohors overview` / `cohors board` / `cohors counts` | Top-level read views |
| `home-tasks project[s] list\|create\|delete` | `cohors project list\|new\|rm` | Same prefix rules |
| `home-tasks label[s] list\|create` | `cohors label list\|new` | Same per-project uniqueness |
| `home-tasks coordinator status\|login\|catch-up\|logout` | `cohors dux status\|login\|catch-up\|logout` | Plus `cohors run start\|list\|show\|cancel` for Blood-driven gate runs! |
| *(new)* | `cohors inbox ask\|list\|show\|resolve\|wait` | Rex decision inbox (`decision`, `merge_approval`, `app_message`, `fyi`) |
| `home-tasks inbox status\|show\|pull\|triage\|answer` | `cohors feedback status\|show\|pull\|triage\|reply` | Clean split: `inbox` = rex decisions; `feedback` = external app messages |
| `home-tasks onboarding pending\|clear` / `resolve-models` / `group-workflows` | `cohors config onboarding pending\|clear` / `cohors config models` / `cohors dux group` | Consolidated under `config` & `dux` |
| `home-tasks serve` / `open` / `init` / `export` | `cohors serve` / `cohors open [KEY]` / `cohors init` / `cohors backup <PATH>` / `cohors mcp` | No JSONL `export`; native SQLite `VACUUM INTO` / consistent snapshot backup |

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
| **Binaries & config** | `~/.local/bin/home-tasks` (symlink), `~/.config/home-tasks/{inbox.env,inbox-wrangler.toml,.wrangler/}` | Remove symlink; copy secrets to `~/.config/cohors/inbox.env` (0600) |
| **Agent memory files** | `~/.claude/projects/-home-ofrades-Work/memory/dont-steer-owner-run-threads.md` | Update `home-tasks` references to `cohors` |
| **Stale scratch clones** | `~/Work/scratch/{m282-tree,moh279-snapshot,moh303-master,moh304-t2-head}/{AGENTS,CLAUDE}.md` | Ignore (old snapshots; delete when cleaning scratch) |

---

## 4. `blood-web` Gaps, Blood `dux` vs T3 Workflows & Upstream Notes

### 4.1 What `blood-web` Cannot Do (and How Cohors Handles It)
Proof 3 proved `web.LiveSession` + `http.SseHub.Memory` works cleanly in light & dark mode, and exposed 6 concrete gaps:
1. **No per-tab session ID or CSRF token in `connectLive`:** `blood-dom.js` POSTs `{slot, kind, value}` to one URL. *Way through:* mint an unguessable per-connection `sid` in the SSR page (`connectLive('/events?sid=…','/event?sid=…')`), keep a bounded `SecureMap<str, LiveSession>` (max 32 tabs, idle-evicted), and enforce `Origin` + `Sec-Fetch-Site != cross-site` on `/event`.
2. **No `EventSource` command in WASM islands:** Solved by using server-owned `LiveSession` (`connectLive`), which requires zero client WASM.
3. **No HTML5 drag-and-drop (`dragstart`/`drop`):** Use click/select status controls (works cleanly with keyboard and mobile too).
4. **No binary file upload event:** Attachments use a standard `<form method="post" enctype="multipart/form-data" action="/api/task/{key}/attach">` (zero custom JS).
5. **No `localStorage` API beyond `bw-theme`:** Store unread comment markers per task in `bsqlite` (actually better — syncs across browsers/Tailscale!).
6. **No dev server/HMR & upstream pre-alpha warning:** Pin `blood-web` to exact commit `0cad9e775519704e4b986a0b8c9a15ffa6078bd4`.
- *Upstream report candidate (do not file ourselves):* adding `sid`/CSRF header support to `connectLive` in `blood-web/js/blood-dom.js` and adding a generic `SQL`/`HOST_CALL` action to `blood-web/js/blood-worker.js`.

### 4.2 Blood `dux` Engine vs T3 Workflows (`cos/workflows/dux.ts`)
Proof 5 proved `cohors` can drive T3 Code threads (`start`, `send`, `show`, `settle`) and survive `kill -9`. What T3 workflows give today vs Blood replacements:

| T3 Workflow Primitive | Still Native in `t3 thread` CLI? | How Blood `cohors` Replaces It |
|---|---|---|
| **Git worktrees** | **Yes** (`t3 thread start --worktree <ref> --branch <name>`) | Zero loss — invoke `t3 thread start --worktree` directly |
| **Structured results (`t3_submit_output`)** | **Yes** (`t3 thread start/send --output-schema <file> --json`) | Zero loss — write gate JSON schemas to temp/data dir and pass `--output-schema` |
| **Model & reasoning options** | **Yes** (`--provider`, `--model`, `--option id=val`) | Zero loss — read from `bsqlite` `config` routing |
| **Step replay & crash recovery** | Lost (was Effect journal) | Replaced by `workflow_runs` + `workflow_steps` rows in `bsqlite` (idempotent phase machine, proved in Proof 5!) |
| **Time limits (`4h`/`2h`/`48h`)** | Lost (was `agent(..., timeout)`) | Replaced by `deadline_at` columns checked on daemon `TimerHeap` tick -> marks step timed out & alerts rex/dux |
| **Concurrency cap (`within("praefecti", 4)`)** | Lost | Replaced by `bsqlite` active-run counter + FIFO queue inside the single-writer daemon |
| **Human gates (`ask("decision")`, `ask("merge")`)** | Lost (was `t3 workflow signal`) | **Better:** native `inbox_items` inside the same `cohors` daemon (zero external signal hop; chat-thread answers still use `t3 thread send` with choice + note + item id per `5622fa0`!) |

---

## 5. Data: One-Time Import, Native Backups & Honest Rollback

- **Live source of truth today:** `~/Work/scratch/cohors-public/tracker/data/tracker.jsonl` (`7,508` lines as of 28 Dec; **never** `~/Work/tracker/data/tracker.jsonl`, which is stale from 21 Dec).
- **No living JSONL:** After switchover, `cohors.db` (`pkg/bsqlite` WAL, `open_rw_with_key`, `synchronous=FULL`, periodic `PRAGMA wal_checkpoint(TRUNCATE)`) is the sole store.
- **One-time importer (`tools/import_legacy/`):** Built separately, **never linked into `cohors`**, and deleted from the repo after the rex accepts the switch. Imports all 10 record types + copies `blobs/` + verifies exact per-table row counts AND full field-by-field SHA-256 content hashes (tasks, comments, attachments, labels, task_labels, threads, handoffs, projects, folders, presets) before printing `IMPORT_VERIFIED`.
- **Backups:** `cohors backup <dest.db>` checkpoints WAL under the single writer and copies a verified `PRAGMA integrity_check = ok` snapshot (`0600`) on demand + daily automatic rotation (keep 14 days in `~/.local/share/cohors/backups/`).
- **Going back (plain truth):** Until the rex accepts the switch, `~/Work/scratch/cohors-public/` and its last `tracker.jsonl` remain completely untouched. Rolling back means stopping `cohors.service` and re-enabling the old `home-tasks.service` + symlink. **What is lost by rolling back after a day of use:** every task, status change, comment, attachment, feedback pull, workflow run, and rex inbox decision created in `cohors.db` after the cutover moment (no reverse JSONL exporter exists). Mitigate by soaking `cohors` on port `4681` for 24 h first, then cutting over at a quiet boundary.

---

## 6. Outbound Worker Pull TLS Security Argument (Argue, Not Assume)

We inspected all **22** entries in `blood/tools/tls-limbo/xfail.tsv` (21 `false_accept`, 1 `false_reject`) and all **9** rules in `skips.tsv` (`01-blood`, verified directly):

| Category in `x509-limbo` | Count | What `pkg/tls` Does Wrong | Can a Network Attacker Read/Modify Worker Traffic? |
|---|---:|---|---|
| `rfc5280::aki::*`, `ski::*`, `root-non-critical-basic-constraints`, `webpki::aki::root-with-aki-all-fields` | 7 | Accepts missing AKI/SKI or non-critical BC on roots/intermediates/leaves | **No** — attacker still needs a cert signed by a trusted root CA for our exact hostname |
| `webpki::cn::*` (case, IPv4/IPv6, punycode, not-in-san) | 9 | Ignores Subject CN when SAN is present (standard WebPKI behavior) | **No** — SAN hostname matching still runs |
| `rfc5280::nc::invalid-dnsname-leading-period`, `san::underscore-dns`, `webpki::eku::*` | 4 | Accepts Go/OpenSSL-style leading-dot constraints, underscore SANs, missing leaf EKU / root EKU | **No** — still requires a trusted-CA-signed cert for our hostname |
| `webpki::san::public-suffix-multi-label-wildcard-san` | 1 | No embedded Public Suffix List (would accept `*.workers.dev` if a trusted CA ever issued it) | **Theoretical only** (blocked by CA/B Forum + CT), still a real gap |
| `skips.tsv`: `has-crl` (no CRL/OCSP), `has-policy-constraints` | — | No certificate revocation checks | **Yes if our cert/key is compromised & revoked** before expiry |
| **Unaudited TLS 1.3 handshake + `std.crypto` + BoGo** (`pkg/tls/README.md:3-5,163`) | All | Handshake state machine, AEAD, X25519/ECDSA/RSA/Ed25519 are **unaudited**; BoGo has **20 `XFailTests`** and 5 fuzzers are **not in CI** | **YES — real unknown risk** of silent signature/handshake/parser bug allowing active MITM |

**Recommendation (for rex decision R1):** The 21 `x509-limbo` xfails are mostly pedantic, **but the unaudited TLS 1.3 / `std.crypto` stack and missing revocation checks ARE a real risk on the public internet** for traffic carrying `INBOX_COLLECTOR_TOKEN` and people's private feedback messages. Blood's own authors added `pkg/tls/openssl` on `dev` for this exact reason. **Use system `curl` (`--proto =https --tlsv1.2`, auth header via stdin `-K -`) for this single outbound Worker pull** until `pkg/tls` is audited or `pkg/tls/openssl` lands in a pinned Blood release. Zero C of ours, ~30 lines of Blood `std.sys.Process`, trivial to swap later.

---

## 7. Work Packages (Risk-First Wave Order — `docs/blood/packages/`)

**Wave 1 runs the three riskiest subsystems FIRST** (`bsqlite` store, WASM Cloudflare Worker + D1, pure-Blood D-Bus) so any blocker surfaces immediately.

| Wave | Pkg | Name | Depends On | Parallel With | Time | Proof Gate |
|---|---|---|---|---|---|---|
| **1** | [01](packages/01-toolchain-core-and-bsqlite.md) | Pinned Blood `0.0.25`, `libs/core`, `libs/store` (`pkg/bsqlite` WAL) | — | `02` | 90m | `bsqlite` schema, `open_rw_with_key`, crash & backup tests pass |
| **1** | [02](packages/02-worker-wasm-d1.md) | Blood→WASM Cloudflare Worker + D1 (`worker/`) | — | `01` | 90m | `0`-import `.wasm` passes full Tesouro/collector/rate-limit suite on local `workerd`+D1 |
| **1** | [03](packages/03-pure-blood-dbus-notify.md) | Pure-Blood D-Bus notifier & listener (`libs/notify`, zero C) | `01` | `02`, `04`, `05` | 75m | Unit + live session-bus `ActionInvoked` proof, links `libc` only |
| **2** | [04](packages/04-domain-guards-and-overview.md) | Domain CRUD, guards, overview, config & watchdog (`libs/domain`) | `01` | `03`, `05` | 90m | Guards, `seq`, identity, overview, watchdog tests pass |
| **2** | [05](packages/05-rex-inbox-and-dux-engine.md) | Rex inbox state machine + Blood `dux` gate engine (`libs/rex_inbox`, `libs/dux`) | `01` | `03`, `04` | 105m | Atomic resolve (late/dup/stale head refused), `t3 thread` gate + `kill -9` resume tests pass |
| **2** | [06](packages/06-app-inbox-collector-triage.md) | Pull-only feedback collector (`curl` TLS exception) & no-tools triage (`libs/feedback`) | `04`, `05` | `07` | 75m | 3-phase dedup, `0600` originals, NDJSON `tools:[]` proof pass |
| **3** | [07](packages/07-board-blood-web-ui.md) | `blood-web` live board & rex inbox UI (`libs/board_web`, light/dark, function only) | `04`, `05` | `06` | 90m | Per-tab `LiveSession`, CSRF, light/dark, `BWOP` SSE diff & multipart attach tests pass |
| **3** | [08](packages/08-daemon-http-sse-ipc.md) | `cohors` daemon: `pkg/http` + `SseHub`, `ctl.sock`, ticks & signals (`libs/server`) | `03`, `04`, `05`, `06`, `07` | — | 90m | Zero-trap handlers, SSE broadcast, `ctl.sock` RPC, `SIGTERM` exit `0` pass |
| **4** | [09](packages/09-cli-mcp-and-oneshot-import.md) | Single `cohors` binary (`cmd/cohors`), stdio `pkg/mcp` & throwaway `tools/import_legacy/` | `08` | — | 90m | All `cohors` commands, `mcp` stdio, and 100% content-hash import proof pass |
| **4** | [10](packages/10-install-switchover-and-cleanup.md) | Omarchy `install.sh`/`uninstall.sh`, `cohors.service`, port-4681 soak & full cleanup runbook | `02`, `09` | — | 75m | Sandboxed install/uninstall, 24h soak checklist, caller migration & TS/Py/Bun deletion list verified |

## 8. Stop / Abort Lines (Stop and Tell the Rex Immediately If Hit)

1. **Wave 1 failure gate:** If Mistral/DeepSeek cannot pass Packages `01` (`bsqlite`), `02` (WASM Worker+D1), or `03` (pure-Blood D-Bus) within 2× their time budget, or hits an unrecoverable Blood `0.0.25` compiler bug.
2. **Data integrity gate:** Any `PRAGMA integrity_check != ok`, lost committed transaction, or WAL frame exhaustion in `pkg/bsqlite` under concurrent soak.
3. **`blood-web` / `pkg/http` soak gate:** Any unhandled runtime trap (`exit 101`), SSE memory growth, or broken DOM patch during the 24 h port-4681 soak test (Package `10`).
4. **Public contract gate:** Any discrepancy in Worker responses for live Tesouro `/v1/messages` payloads on local `workerd`+D1 before cutover.
