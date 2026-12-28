# HOM-39 Phase 1 Plan: Moving Cohors to Blood

> **Status:** Phase 1 complete (investigation, spike, plan). No live service, data, or `~/.blood/bin` was touched.
> **Evidence:** [01 Blood](findings/01-blood-lang-and-packages.md) · [02 Hex & Omarchy](findings/02-hex-linux-and-omarchy.md) · [03 Crypt & blood-watch](findings/03-crypt-and-blood-watch.md) · [04 Cohors Audit](findings/04-cohors-current-audit.md) · [Spike](../../spike/README.md)

## Recommendation

**Go — with a strict boundary.** Move the local Cohors runtime (`tracker/` + `cohors-watch`) to **one pinned Blood `0.0.25` binary** (`cohors`, with symlink `home-tasks -> cohors`) backed by **system `libsqlite3` (WAL)**, a **loopback `pkg/http` API + SSE server** serving a **browser web UI** (keeping the future UI designer free), and a **thin `sd-bus` C shim** for Omarchy desktop notifications.

**Keep three things out of Blood:** (1) `inbox/` Cloudflare Worker stays TypeScript, (2) `cos/workflows/dux.ts` stays TypeScript inside T3 Code, (3) do **not** build a native `pkg/ui` + `wgpu` window or use experimental `blood-web`.

Why: the spike proved Blood `0.0.25` compiles in **1.5 s** to a **920 KiB** binary, matches `home-tasks list` **byte-for-byte** on a copy of the real 5 MB `tracker.jsonl` at **6.6 ms / 12.1 MiB RSS** (vs Bun's **52.1 ms / 64.9 MiB**), serves HTTP at **8.8 MiB RSS**, and talks to Omarchy's Quickshell over `sd-bus`. At the same time, our audit disproved two assumptions: Hex 4 has **no** Linux notifications/systemd/updater, and Blood's TLS/crypto are **unaudited** while minor releases break syntax heavily — so we pin `0.0.25`, keep outbound HTTPS on system `curl`, and keep storage on system `libsqlite3` (as Crypt does).

## Decisions Only the Rex Can Make

| # | Decision | Options | Recommended Default |
|---|---|---|---|
| **D1** | **Go / no-go on Blood `0.0.25`** | Proceed to Phase 2 (Mistral/DeepSeek) vs stay on Bun TS and only add the rex inbox | **Proceed** with Phase 2, gated on Wave 1–2 (`01`–`02`) passing on schedule |
| **D2** | **Binary & service name** | `cohors` binary + `home-tasks` symlink, `cohors.service` vs keeping `home-tasks` as primary name | **`cohors`** binary + **`home-tasks`** compatibility symlink, single `cohors.service` |
| **D3** | **Storage engine** | System `libsqlite3` (WAL, Crypt pattern) + `export` to `tracker.jsonl` vs pure-Blood `pkg/bsqlite` vs keeping `tracker.jsonl` as primary | **System `libsqlite3` WAL** + canonical `tracker.jsonl` export for backups/rollback |
| **D4** | **Merge approval from toast** | Clicking toast always opens inbox page (review before merge) vs allowing 1-click "Merge" button on toast | **Toast opens inbox page** for `merge_approval` (prevents accidental merges; FYI/ack allowed on toast) |
| **D5** | **Tray icon** | Add minimal Omarchy `StatusNotifierItem` unread badge (`cohors`) vs notifications + browser only | **Defer tray icon** to a small follow-up after core service ships (notifications + board first) |
| **D6** | **MCP server timing** | Include `cohors mcp` (stdio, `pkg/mcp`) in Phase 2 (Package 08) vs defer to Phase 3 | **Include in Package 08** (small on Blood `0.0.25`'s `pkg/mcp`, zero extra daemon surface) |

---

## 1. What Moves to Blood, What Stays, and Why

| Component | Current LOC | Verdict | Why (with evidence) |
|---|---:|---|---|
| `tracker/` (CLI, store, guards, HTTP board API, coordinator, overview, inbox collector, triage launcher) | 11,532 (incl. 3,066 tests) | **Move to Blood** | Core local service; benefits directly from 920 KiB binary, 8.8 MiB RSS, 8× faster CLI, single-writer concurrency, and direct `sd-bus` notifications (`spike/README.md`). |
| `cos/bin/cohors-watch` | 127 (Python) | **Fold into Blood daemon** | Simple 5-min poll of `t3 workflow`/`thread` + lock + failed units (`04-audit:§6-7`). Folding into `cohors.service` removes Python + a separate timer unit. |
| `tracker/src/board.html` (and future designed UI) | 1,498 (HTML/JS) | **Stay plain web assets** | Served from disk by Blood `pkg/http` (Crypt pattern, `03-crypt:§1.3`). `blood-web` is explicitly unstable with no HTTP host/dev server (`01-blood:§2.2`, `03-crypt:§2.2`). Leaves the future UI designer completely unconstrained. |
| `inbox/` (Cloudflare Worker + D1) | 1,663 (TS) | **Stay TypeScript** | Runs on Cloudflare Workers + D1 (`04-audit:§5`). `blood-watch` is static-only (`03-crypt:§2.1`); `blood-web`'s Worker shim has no native D1 binding and Blood crypto is unaudited (`01-blood:§3.1`). Rewriting risks a live public endpoint for zero gain. |
| `cos/workflows/dux.ts` | 1,276 (TS) | **Stay TypeScript** | Runs inside T3 Code's Effect workflow sandbox (`T3.{workflow,agent,ask,step,within,store}`, `04-audit:§6`). Decouples cleanly via 3 CLI calls (`show`, `comment`, `update`) + new decision-inbox hook. |

## 2. Service Shape: One Binary, One Service, One Way

Modelled on **Crypt's headless architecture** (`03-crypt:§1.1,§1.3`) — not Hex 4's GUI:

| Aspect | Chosen Shape | Rejected Alternative & Why |
|---|---|---|
| **Packaging** | **One binary** (`cohors`) + symlink `home-tasks -> cohors` (`argv[0]` or subcommand dispatch) | Two binaries (CLI + daemon) — duplicates config/store logic and breaks "one way" |
| **Background process** | **One user systemd unit** (`cohors.service`) owning SQLite writes, HTTP/SSE (`127.0.0.1:4680`), Omarchy `sd-bus` listener, periodic inbox pull, and watchdog | Keeping 3 separate units (`home-tasks.service` + 2 timers) — extra lock races and moving parts |
| **UI surface** | **Browser page** served from `~/.local/share/cohors/web/` (optional chromeless Omarchy webapp via `.desktop` / `xdg-open`) | Native `pkg/ui` + `wgpu` window — costs ~10 Linux libs, 128+64 MiB GPU reservation, ~2.4k–4.6k LOC C shims, lacks Linux IME/a11y, and constrains UI design (`01-blood:§2.1`, `02-hex:§1`, `03-crypt:§1.4`) |
| **CLI ↔ Daemon IPC** | `0600` Unix socket `$XDG_RUNTIME_DIR/cohors/ctl.sock` + `service.json` discovery. CLI/MCP talk to live daemon (instant SSE push, zero lock fights); fallback to direct WAL open if daemon is stopped | File `.lock` + full JSONL rewrite on every CLI call — current bottleneck and source of stale board views |
| **Live updates** | **SSE** (`GET /api/events` via `pkg/http` `sse_writer`) pushing `{type, revision}` | WebSocket (`/api/connect`) — Blood's WS handshake touches unaudited `std.crypto` even on plaintext (`01-blood:§2.1`); 30s polling feels sluggish for an inbox |
| **Auth / CSRF** | Fix current gap (`04-audit:§3`): require `fromBoardPage` (`Origin` + `Sec-Fetch-Site != cross-site`) on **every** mutating HTTP route, plus enforce `checkStatusGuard` + handoffs on `/api/task/:key/status` | Leaving `POST /api/tasks`, `/api/projects`, `/api/task/:key/status` unguarded as today |

## 3. How Agents Talk to It: CLI Parity + Optional MCP

- **CLI stays the primary universal contract.** Agents, `dux.ts`, and `cos/roles/*` call `home-tasks` constantly (`04-audit:§2`). The `home-tasks` symlink preserves **all 32 existing commands**, exact `ALLOWED_FLAGS` strict validation, exit codes, status guards (`Spec:`, `Contract:`, non-bypassable `done`-requires-dux), identity guard (`agent` vs `user`), and stdout/`--json` formats:
  - *Read:* `list`, `overview`, `show`, `board`, `counts`, `projects`/`project list`, `labels`/`label list`, `onboarding pending`, `resolve-models`, `group-workflows`, `coordinator status`, `inbox status`, `inbox show`
  - *Write:* `create`, `update`, `comment`, `attach`, `project create|delete`, `label create`, `onboarding clear`, `coordinator login|catch-up|logout`, `inbox pull|triage|answer`, `init`, `export`
  - *Service:* `serve`, `open` (plus new `cohors import-jsonl`, `cohors mcp`, and `cohors decision ask|list|show|resolve|wait`)
- **MCP (`cohors mcp`, stdio):** Worth adding in Package 08 using Blood `0.0.25`'s built-in `pkg/mcp` + `pkg/mcp/stdio` (`01-blood:§2.1`, `03-crypt:§1.5` — avoids Crypt's 8.2k LOC hand-roll). Stdio only (no network MCP port), talks over `ctl.sock` to the daemon (or short-lived direct WAL read if stopped), exposes typed read/write/decision tools with the same guards as CLI.

## 4. How App Messages Arrive (Pull-Only, Zero Inbound Ports)

- **No open ports on this machine.** Tesouro, Mohshoo, and future apps continue posting to the existing Cloudflare Worker (`inbox/` -> D1, `04-audit:§5`).
- **Outbound HTTPS stays off Blood's unaudited TLS:** `pkg/tls` is pre-alpha with 21 `x509-limbo` `false_accept` xfails (`01-blood:§2.1`). The Blood daemon invokes system **`curl`** via `std.sys.Process` (bounded output, strict `--proto =https`, timeout — exact pattern used by Hex 4 in `linux_net.blood`, `02-hex:§1`) to call `/v1/collector/messages`, `/ack`, and `/answer`, loading `INBOX_URL`/`INBOX_COLLECTOR_TOKEN` from `EnvironmentFile=-%h/.config/home-tasks/inbox.env`.
- **Same 3-phase safety + triage:** (1) atomic `0600` local original under `<dataDir>/inbox/<id>.json`, (2) dedup by `Inbox-ID:` and create task in SQLite, (3) ack Worker; then run no-tools `claude`/`pi` triage subprocess verifying `tools: []` in NDJSON (`04-audit:§5`), and create a rex inbox item (`kind = "app_message"`) + Omarchy notification.

## 5. The Rex's Inbox (Model, Data, Notifications & Agent Round-Trip)

Grounded in [Plannotator inbox for Cohors](t3-thread://v2/691705d3-37c1-4bf5-a9b9-fb8125cb65fb/e1b839db-adfc-47c0-8894-5ef29fda08ca) and our Omarchy Quickshell findings (`02-hex:§3`, `spike/README.md`). Visual layout is deliberately omitted for the later UI designer.

| Item Kind | Producer | Bound Fields | Allowed Rex Actions | Effect on Resolution |
|---|---|---|---|---|
| `decision` | `dux.ts` `ask("decision")` or agent CLI `cohors decision ask` | `task_key`, `run_id`, `ask_name`, `choices[]`, `expires_at` | Pick choice (`resume`/`cancel`/custom) + optional note | Writes `user` comment on task; runs `t3 workflow signal` (or wakes `decision wait` caller) |
| `merge_approval` | `dux.ts` `ask("merge")` | `task_key`, `run_id`, `branch`, `head_sha`, `merge_target`, `reviews`, `expires_at` | `merge` / `hold` + optional note | Writes `user` comment bound to exact `head_sha`; signals `dux.ts` (`ask("merge")`) — **inbox never merges git itself** |
| `app_message` | Inbox collector after pull/triage | `task_key`, `inbox_msg_id`, `app`, `triage_summary`, `has_reply_email` | Reply (calls Worker `/answer`), promote to `todo`, dismiss | Sends reply / updates task / archives item |
| `fyi` | Finished workflow, `awaits-release`, watchdog alert | `task_key` (optional), `event`, `summary` | Acknowledge / open task | Marks read; never blocks an agent |

**Core data & safety invariants (`inbox_items` table):**
- Columns: `id` (ULID), `kind`, `state` (`open|resolved|expired|superseded`), `task_id`, `run_id`, `ask_name`, `expected_head_sha`, `title`, `summary`, `payload_json`, `choices_json`, `resolution_choice`, `resolution_note`, `resolved_at`, `expires_at`, `created_at`.
- **Single-winner atomic resolve:** `UPDATE inbox_items SET state='resolved', ... WHERE id=? AND state='open' AND (expires_at IS NULL OR expires_at > now) AND (expected_head_sha IS NULL OR expected_head_sha = ?)`. Late, duplicate, or head-mismatched answers fail closed (`409 Conflict`).
- **Omarchy notifications (`sd-bus` C shim, proven in spike):**
  - Sends standard D-Bus `org.freedesktop.Notifications.Notify` (`default` action + context buttons; never label/id `"settings"`, which Quickshell drops, `02-hex:§3`).
  - **What it says:** `[<TASK-KEY>] <Kind>: <1-line title>` + body `<summary / branch@short-sha>`.
  - **What clicking does:** Clicking the card (`default`) runs `xdg-open http://127.0.0.1:4680/#/inbox/<id>` (Quickshell auto-focuses the browser via Hyprland urgent tracking for 3 s, `02-hex:§3`). Clicking `ack` on an `fyi` item marks it read in-daemon via `ActionInvoked`.
  - **DND / reload law (proven in spike):** Under Omarchy DND/fullscreen, Quickshell immediately closes live toasts (`NotificationClosed(id, 2)` in 9 ms) and reloaded history cards lose `ActionInvoked`. Therefore `NotificationClosed` **never** resolves or rejects an item — the web inbox is always authoritative.
- **Returning answers to waiting agents:** (a) For `dux.ts` workflows, the daemon invokes `t3 workflow signal --run <run_id> --wait <ask_name> --id <inbox_item_id> '{"choice":"<c>"}'` (with retry + durable delivery status); (b) for a chat thread (the dux and the orchestrators, who end their turn instead of waiting), the item carries `reply_thread_id` and the daemon runs `t3 thread send` with the choice, the note and the item id, which wakes that thread; (c) for ad-hoc agents, `cohors decision wait <id> --timeout <sec>` blocks cleanly on the daemon's Unix socket until resolved/expired.

## 6. Data: SQLite WAL, Lossless Import, Side-by-Side & Rollback

- **Reality check:** Today `tracker.jsonl` is **not** an append-only event log — `Store.save()` rewrites all 10 tables (~5 MB) atomically on every mutation (`04-audit:§4`).
- **Recommendation:** Store live state in **system `libsqlite3` WAL** (`cohors.db`, matching Crypt's hardened pragmas: `WAL` fail-closed, `FULLMUTEX`, `busy_timeout=5000`, `foreign_keys=ON`, `synchronous=FULL` for durability) via a thin Blood FFI package (`libs/sqlite`). Why not `pkg/bsqlite`? `bsqlite` is pre-alpha with a 262k-frame WAL cap and unseeded hash defaults (`01-blood:§2.1`); Crypt itself chose system `libsqlite3` (`03-crypt:§1.2`).
- **Lossless import & verification:** `cohors import-jsonl <file>` loads all 10 record types in one transaction (`PRAGMA foreign_keys = OFF` during raw load so legacy rows import intact, then validates counts), and `cohors export` reproduces the exact sorted 10-table `tracker.jsonl` format (preserving optional-null stripping and `blobs/` paths). Proof: re-exporting an imported copy must match row counts 100% and diff cleanly against canonical `home-tasks export`.
- **Which file is live:** `~/Work/scratch/cohors-public/tracker/data/tracker.jsonl` (gitignored; 7,506 lines on 28 Dec). `~/Work/tracker/data/tracker.jsonl` is an old copy from 21 Dec: never import from it or roll back to it.
- **Side-by-side & rollback:** Run Blood daemon on port `4681` against `~/.local/share/cohors-blood/` during soak testing while live Bun stays untouched on `4680`. On cutover: stop old `home-tasks.service`, import latest `tracker.jsonl`, swap `~/.local/bin/home-tasks -> cohors`, start `cohors.service` on `4680`. **Rollback (< 1 min):** `cohors export > ~/Work/scratch/cohors-public/tracker/data/tracker.jsonl`, stop `cohors.service`, restore symlink, start old `home-tasks.service`.

## 7. Install, Login Start, Update & Uninstall on Omarchy/Arch

No `sudo`, no system package installs required (`clang 23.1.7`, `libsqlite3`, `libsystemd`, `libdbus-1`, `curl`, `xdg-open` are all already present on this machine, `02-hex:§1`):

| Lifecycle | Mechanism |
|---|---|
| **Build toolchain** | `scripts/install-toolchain.sh` downloads & SHA-256-verifies Blood `0.0.25` into repo `.toolchain/` (never touches `~/.blood/bin`). |
| **Install** | `scripts/install.sh` (user-owned): installs `~/.local/bin/cohors`, symlink `~/.local/bin/home-tasks -> cohors`, web UI to `~/.local/share/cohors/web/`, `~/.config/systemd/user/cohors.service`, optional `~/.local/share/applications/cohors.desktop`. |
| **Start at login** | `cohors.service`: `After=graphical-session.target network-online.target`, `PartOf=graphical-session.target`, `UMask=0077`, `Restart=on-failure`, `RestartSec=3`, `EnvironmentFile=-%h/.config/home-tasks/inbox.env`, `WantedBy=graphical-session.target` (+ `loginctl enable-linger` optional if headless access via Tailscale is desired). |
| **Update** | Re-run `scripts/install.sh`: builds + runs `blood test`, backs up `cohors.db` before schema migrations, atomically swaps `~/.local/bin/cohors.new -> cohors`, runs `systemctl --user restart cohors.service`. Data untouched. |
| **Uninstall** | `scripts/uninstall.sh`: stops/disables `cohors.service`, removes binary, symlink, unit, web assets, `.desktop`. **Never deletes data.** `--restore-legacy` re-enables previous Bun units. |

## 8. Honest Risks, Upgrade Breakage & Stop Line

| Risk | Severity | Concrete Evidence & Mitigation |
|---|---|---|
| **High Blood `0.0.x` churn** | High | `v0.0.23→24` had 135 migration rules; pending `v0.0.26` silently breaks `{ CONST }` patterns and bumps cache format `37→43` (`01-blood:§3.2`). **Mitigation:** Pin `0.0.25` + `package.lock`; upgrade only on explicit schedule with `blood rewrite`. |
| **HTTP handler traps kill daemon (`exit 101`)** | Medium | Any bounds/overflow/UTF-8 trap in `pkg/http` exits the whole process skipping `defer` (`01-blood:§2.1`). **Mitigation:** Ban raw `[i]`/unchecked math in handlers (`get_view`, `checked_add`, `Bytes.to_str()?`), fuzz HTTP parsers in `blood test`, `Restart=on-failure`. |
| **Unaudited crypto / TLS & HashDoS defaults** | Medium | `pkg/tls` has 21 `x509-limbo` xfails; `std.Map` is unseeded (`01-blood:§3.1`). **Mitigation:** Outbound HTTPS via system `curl`; loopback HTTP (no TLS, no WS); `std.SecureMap` for untrusted HTTP/JSON maps. |
| **Model unfamiliarity with Blood** | Medium | Mistral/DeepSeek have not seen Blood `0.0.25`. **Mitigation:** Every work package mandates reading `skills/blood/SKILL.md` + `docs/guide/`, stays small (< 800 LOC), and gates on `blood check && blood lint && blood test`. |
| **No `blood-web` / `pkg/ui` lock-in** | Low | Avoided completely by serving plain web assets over HTTP/SSE. |

**Stop / abort line (advise against continuing Blood migration if hit):**
1. **Worker friction gate:** If Mistral/DeepSeek cannot pass `blood check && blood test` on Packages `01`–`02` within 2× their time budget, stop — keep Cohors in TypeScript/Bun and implement only the rex inbox + `sd-bus` notifier there.
2. **Daemon stability gate:** If `pkg/http` SSE + Unix IPC shows leaks, crashes, or trap exits during the 24 h side-by-side soak test (Package `09`), do not cut over `4680`.
3. **Upstream breakage gate:** If Blood `0.0.26+` drops `pkg/http` or `pkg/mcp` without a clean `blood rewrite` path and we need a compiler bugfix, freeze on `0.0.25` or revert via `cohors export`.

---

## Work Package Map (`docs/blood/packages/`)

| Pkg | Name | Depends On | Parallel With | Time Limit | Proof Gate |
|---|---|---|---|---|---|
| [01](packages/01-toolchain-and-workspace.md) | Toolchain, workspace & core types | — | — | 45 min | `scripts/blood.sh check && test` |
| [02](packages/02-sqlite-store-and-jsonl.md) | System `libsqlite3` store & JSONL I/O | `01` | `05` | 90 min | Round-trip diff = 0 on synthetic + copied DB |
| [03](packages/03-guards-and-task-ops.md) | Domain CRUD, guards & overview | `02` | `04`, `05` | 90 min | Ported `guards`/`data`/`overview`/`coordinator` tests pass |
| [04](packages/04-rex-inbox-state-machine.md) | Rex inbox items, atomic resolve & T3 signal | `02` | `03`, `05` | 75 min | Late/duplicate/stale-head refusal tests pass |
| [05](packages/05-omarchy-dbus-notify.md) | Omarchy `sd-bus` notifier & callback loop | `01` | `02`, `03`, `04` | 60 min | Unit + live session-bus `ActionInvoked` proof |
| [06](packages/06-app-inbox-collector-triage.md) | Pull-only collector (`curl`) & no-tools triage | `03`, `04` | — | 75 min | Mock Worker + NDJSON `tools:[]` isolation tests pass |
| [07](packages/07-daemon-http-sse-and-ipc.md) | HTTP/SSE server, CSRF guards, Unix IPC & loops | `03`, `04`, `05`, `06` | — | 90 min | All 13+ routes, SSE push, `ctl.sock` round-trip pass |
| [08](packages/08-cli-mcp-and-dux-bridge.md) | Single binary (`home-tasks` CLI), `pkg/mcp` & `dux.ts` | `07` | — | 90 min | All 32 CLI verbs + `mcp` stdio + `dux.ts` seam tests pass |
| [09](packages/09-packaging-migration-and-soak.md) | Install/uninstall scripts, systemd, side-by-side soak | `08` | — | 60 min | Port 4681 soak + export/rollback drill passes |
