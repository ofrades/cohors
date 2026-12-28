# Package 07: Daemon HTTP/SSE Server, Unix Control IPC & Background Loops

- **Depends on:** Packages `03`, `04`, `05`, `06`
- **Can run in parallel with:** None (integrates all core libraries into the daemon runtime)
- **Time limit:** 90 minutes

## Goal

Build `cohors/libs/server/` on Blood `0.0.25`'s `pkg/http`: the single-writer loopback daemon serving all 13 existing board HTTP routes (with fixed CSRF & status-guard enforcement!), the new `/api/inbox/*` rex decision-inbox routes, live `GET /api/events` SSE push, disk-served web UI assets, a `0600` Unix domain control socket (`ctl.sock`) for CLI/MCP attachment, periodic inbox-pull + watchdog + sidebar-grouping ticks, Omarchy `DesktopNotifier` event dispatch, and clean `SIGINT`/`SIGTERM` shutdown.

## Mandatory Pre-Reading (Read First!)

1. `/home/ofrades/.cache/checkouts-cohors/blood/skills/blood/SKILL.md`, `docs/guide/{concurrency,traps}.md`, and `pkg/http/README.md`
2. `docs/blood/PLAN.md` (§2, §5, §8 — especially zero-trap handler rules and SSE instead of WebSocket!)
3. `tracker/src/serve.ts` (all 13 existing routes, `fromBoardPage`, 10s thread cache, 30s sidebar grouping)
4. `cos/bin/cohors-watch` (5-min watchdog checks to fold into daemon periodic tick)
5. `/home/ofrades/.cache/checkouts-cohors/hex-blood/libs/hex_net/ctl.blood` (clean `0600` `AF_UNIX` stale-socket recovery pattern!)
6. Neighbour interfaces in `cohors/libs/{domain,rex_inbox,notify,app_inbox}/`

## Safety Rules (Strict)

- **Zero-trap HTTP handlers:** A runtime trap (`bounds_check`, `integer_overflow`, `utf8_boundary`) kills the entire `pkg/http` process with exit `101`. Use ONLY checked/recoverable operations (`get_view`, `checked_add`, `Bytes.to_str()?`, `std.SecureMap` for untrusted maps) in every request handler!
- **Bind `127.0.0.1` only** (never `0.0.0.0`); use SSE (`text/event-stream`), NOT WebSockets (avoids unaudited `std.crypto`).
- Never bind port `4680` in tests — use `http.call` loopback or ephemeral port `0`.
- Touch **only** `cohors/libs/server/`.

## Files You May Create / Change

- `cohors/libs/server/package.blood`
- `cohors/libs/server/security.blood` (`from_board_page` checking `Origin` vs `Host`/`X-Forwarded-Host` + `Sec-Fetch-Site != cross-site`, safe disk asset resolver rejecting `..`/symlinks/non-regular files)
- `cohors/libs/server/http_app.blood` (all board + rex inbox HTTP routes + `/api/events` SSE stream)
- `cohors/libs/server/ipc.blood` (`0600` `AF_UNIX` `ctl.sock` JSON-line RPC server & client + `service.json` atomic registration + blocking `decision.wait` waiters)
- `cohors/libs/server/daemon.blood` (single-writer DB actor/channel, periodic scheduler: 30s sidebar group, 5m watchdog, 10m inbox pull when `INBOX_URL` set, `DesktopNotifier` loop + `ActionInvoked` handler, `std.sys.Signals` graceful shutdown)
- `cohors/libs/server/server_tests.blood`

## Exact Interface to Neighbours

Namespace `cohors_server`. Depends on `cohors_core`, `cohors_sqlite`, `cohors_store`, `cohors_domain`, `cohors_rex_inbox`, `cohors_notify`, `cohors_app_inbox`, and `http` (`.Blood`, `0.0.25`).

### 1. HTTP Routes (100% Existing Parity + Rex Inbox + SSE)

| Method | Path | Guard | Behavior |
|---|---|---|---|
| `GET` | `/`, `/index.html`, `/assets/*` | Safe path check | Serves disk web UI from `web_dir` (defaulting to existing `board.html` on day 1; any future UI drops into `web_dir` with zero Blood edits) |
| `GET` | `/api/health` | — | `200 {"ok":true,"service":"cohors","version":"..."}` |
| `GET` | `/api/events` | — | `200 text/event-stream` (`sse_writer`): emits `event: revision\ndata: {"revision":N,"kind":"..."}\n\n` on every write + 25s keepalive comment |
| `GET` | `/api/board?project=` | — | Matches `serve.ts:boardData` JSON shape + `open_inbox_count` |
| `GET` / `PUT` | `/api/config` | `PUT`: `from_board_page` | Reads/saves config |
| `GET` | `/api/capabilities` | — | Reads `capabilities.json` |
| `POST` | `/api/onboarding/retrigger` | `from_board_page` | Queues onboarding + wakes coordinator |
| `POST` | `/api/projects` | **`from_board_page`** | Creates project (`201`) |
| `DELETE` | `/api/projects/{prefix}` | **`from_board_page`** | Deletes project (`200`) |
| `POST` | `/api/tasks` | **`from_board_page`** | Creates task (`201`) |
| `GET` | `/api/task/{key}` | — | Returns `ShowTask` JSON |
| `POST` | `/api/task/{key}/comment` | `from_board_page` | Posts owner (`user`) comment (`201`) |
| `POST` | `/api/task/{key}/status` | **`from_board_page` + `check_status_guard`** | Updates status with owner context & emits handoff notice (`200`) |
| `GET` | `/api/inbox` | — | `?state=open&kind=` -> `Vec<InboxItemRow>` |
| `GET` | `/api/inbox/{id}` | — | Single `InboxItemRow` (`404` if missing) |
| `POST` | `/api/inbox/{id}/resolve` | `from_board_page` | `{ choice, note?, expected_head_sha? }` -> `ResolveResult` (`200`), or `409 Conflict` on late/duplicate/stale head! Wakes any waiting `ctl.sock` caller and emits SSE revision! |

### 2. Unix Control Socket IPC (`ctl.sock`, consumed by Package 08 CLI & MCP)
- Path: `$XDG_RUNTIME_DIR/cohors/ctl.sock` (fallback `<dataDir>/ctl.sock`), mode `0600`.
- Discovery file: `<dataDir>/service.json` (`0600`, `{ pid, port, ctl_socket, data_dir, started_at }`), removed cleanly on shutdown; stale sockets unlinked only on `ECONNREFUSED` + matching `(dev, inode)`.
- Framing: newline-delimited JSON RPC `{ "id": u64, "op": str, "params": <json> }` -> `{ "id": u64, "ok": bool, "data"?: <json>, "error"?: { "code": str, "message": str } }`.
- Supports all read/write ops (tasks, projects, labels, comments, overview, coordinator, config, onboarding, app inbox, rex inbox `decision.ask`/`decision.list`/`decision.show`/`decision.resolve`/`decision.wait`, `service.status`/`service.stop`).
- On `decision.ask`: creates `inbox_items` row, sends Omarchy notification via `DesktopNotifier`, bumps SSE revision.
- On `DesktopNotifier` `ActionInvoked`: `"default"`/`"open"` calls `open_inbox_url`; `"ack"` on `Fyi` resolves item as `"ack"` and bumps SSE revision.

### 3. Daemon Entrypoint
- `pub fn run_daemon(cfg: DaemonConfig) -> u8 needs { ... }` (binds HTTP port + `ctl.sock`, runs single-writer loop + background ticks + signal watcher, drains cleanly on `SIGINT`/`SIGTERM`).

## Tests to Write (`cohors/libs/server/server_tests.blood`)

- `http.call` loopback tests for every route: `/api/health`, `/api/board`, `/api/tasks`, `/api/task/{key}`, `/api/task/{key}/status`, `/api/task/{key}/comment`, `/api/inbox`, `/api/inbox/{id}/resolve`.
- CSRF / `from_board_page` refuses missing `Origin`, mismatched `Origin`, and `Sec-Fetch-Site: cross-site` with `403` on **all** mutating endpoints.
- `/api/inbox/{id}/resolve` returns `409` on duplicate resolve, expired item, and mismatched `expected_head_sha`.
- Path traversal tests on static asset server (`/../etc/passwd`, `%2e%2e`, symlinks) all return `404`/`400`.
- `ctl.sock` round-trip test in `TempDir`: client sends `decision.ask` -> `DesktopNotifier.Fake` receives notification -> `decision.resolve` wakes a concurrent `decision.wait` caller cleanly!
- Fuzz/adversarial input test: malformed JSON, huge query params, invalid UTF-8 never trap.

## Proof Command

```bash
cd cohors && ../scripts/blood.sh check && ../scripts/blood.sh lint && ../scripts/blood.sh test libs/server
```
Done when check, lint (0 findings), and all server + IPC tests pass.
