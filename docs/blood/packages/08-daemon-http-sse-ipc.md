# Package 08: `cohors` Daemon — `pkg/http` + `SseHub`, Unix IPC, Ticks & Signals (`libs/server`)

- **Wave:** 3
- **Depends on:** Packages `03`, `04`, `05`, `06`, `07`
- **Can run in parallel with:** None (integrates every library into the single-writer daemon)
- **Time limit:** 90 minutes

## Goal

Build `cohors/libs/server/`: the single-writer `cohors` daemon on Blood `0.0.25` `pkg/http` (`BoundServer` + `http.Exchange` + `http.SseHub.Memory`) binding `127.0.0.1:4680` (with optional `tailscale serve`), serving the `blood-web` live UI + JSON REST API + multipart attachment upload + `0600` Unix control socket (`$XDG_RUNTIME_DIR/cohors/ctl.sock`) + `DesktopNotifier` D-Bus loop + periodic ticks (feedback pull, `dux` gate tick, watchdog, WAL checkpoint, daily backup) + clean `SIGINT`/`SIGTERM` shutdown.

## Mandatory Pre-Reading (Read First!)

1. `~/.cache/checkouts-cohors/blood/skills/blood/SKILL.md`, `docs/guide/{concurrency,traps}.md`, and `pkg/http/README.md`
2. `spike/proof3_board_web/main.blood` (verified `BoundServer` + `http.Exchange` + `SseHub.Memory` + `Signals` shutdown!)
3. `~/.cache/checkouts-cohors/hex-blood/libs/hex_net/ctl.blood` (verified `0600` `AF_UNIX` stale-socket recovery pattern!)
4. Neighbour interfaces in `cohors/libs/{store,notify,domain,rex_inbox,dux,feedback,board_web}/`

## Safety Rules (Strict)

- **Zero-trap HTTP handlers:** Any trap kills the whole daemon (`exit 101`). Use ONLY checked ops (`get_view`, `checked_add`, `Bytes.to_str()?`, `std.SecureMap`).
- **Loopback only (`127.0.0.1`), SSE only (NO WebSockets — avoids unaudited `std.crypto`).**
- Enforce `from_board_page` (`Origin` matching `Host`/`X-Forwarded-Host` AND `Sec-Fetch-Site != cross-site`) on **every** mutating HTTP route (`/event`, `/api/tasks`, `/api/task/*/status`, `/api/task/*/comment`, `/api/task/*/attach`, `/api/inbox/*/resolve`, `/api/projects*`, `/api/config`, `/api/runs*`).
- Never bind port `4680` in tests — use ephemeral port `0` or `http.call`. Touch **only** `cohors/libs/server/`.

## Files You May Create / Change

- `cohors/libs/server/package.blood` (`name: "cohors_server"`, deps: all `cohors_*` libs + `http` `.Blood`)
- `cohors/libs/server/security.blood` (`from_board_page`, strict static asset path check for `assets/blood-dom.min.js` & `assets/base.css`, multipart attachment parser)
- `cohors/libs/server/http_exchange.blood` (`http.Exchange` layer wiring `board_web` (`/`, `/events?sid=`, `/event?sid=`, `/assets/*`) + JSON API (`/api/health`, `/api/board`, `/api/tasks`, `/api/task/{key}`, `/api/task/{key}/status`, `/api/task/{key}/comment`, `/api/task/{key}/attach`, `/api/inbox`, `/api/inbox/{id}/resolve`, `/api/runs`, `/api/config`, `/api/projects`))
- `cohors/libs/server/ipc.blood` (`0600` `AF_UNIX` `$XDG_RUNTIME_DIR/cohors/ctl.sock` JSON-line RPC server & client + `0600` `service.json` discovery + blocking `inbox.wait` waiters)
- `cohors/libs/server/daemon.blood` (single-writer `Store` owner, periodic timers: 5s `dux.tick_runs`, 30s sidebar group, 5m `watchdog`, 10m `feedback.pull` when configured, 1h `WAL checkpoint`, 24h `backup_to`; `DesktopNotifier` loop dispatching `ActionInvoked` -> `open_inbox_url` / FYI `ack`; `std.sys.Signals` drain & shutdown)
- `cohors/libs/server/server_tests.blood`

## Exact Interface to Neighbours

Namespace `cohors_server`:
- `pub struct DaemonConfig { pub port: u16 = 4680u16, pub data_dir: str, pub runtime_dir: str, pub web_assets_dir: str, pub tailscale: bool = false, pub enable_dbus: bool = true }`
- `pub fn run_daemon(cfg: DaemonConfig) -> u8 needs { std.sys.Host, cohors_notify.DesktopNotifier, cohors_feedback.WorkerClient, cohors_feedback.TriageRunner, cohors_dux.T3Client, cohors_dux.VerifyAndGit, cohors_rex_inbox.ReplyDelivery }`
- `pub fn ipc_call(ctl_sock: str, op: str, params_json: str) -> Result<str, cohors_core.CohorsError> needs { std.sys.Unix, std.sys.Net }` (used by Package `09` CLI & MCP to attach to the live daemon!).
- Every mutation (from HTTP, `ctl.sock`, `dux`, or `feedback`) triggers `BoardUiHub.broadcast_refresh` -> `SseHub.publish` to each active tab topic `"tab:<sid>"`, and new `inbox_items` trigger `DesktopNotifier.send`!

## Tests to Write (`server_tests.blood`)

- Loopback & ephemeral-port tests for `/` (SSR), `/assets/blood-dom.min.js`, `/events?sid=…` (live `bw-op` SSE stream), `/event?sid=…`, and all `/api/*` JSON routes.
- CSRF tests: missing/mismatched `Origin` or `Sec-Fetch-Site: cross-site` returns `403` on **all** mutating endpoints.
- `/api/inbox/{id}/resolve` returns `409` on duplicate/late/wrong `expected_head_sha`.
- `ctl.sock` round-trip in `TempDir`: `inbox.ask` triggers `DesktopNotifier.Fake` + SSE `bw-op` frame; `inbox.resolve` wakes a blocked `inbox.wait` client!
- Adversarial malformed JSON / invalid UTF-8 / oversized headers never trap.

## Proof Command

```bash
cd cohors && ../scripts/blood.sh check && ../scripts/blood.sh lint && ../scripts/blood.sh test libs/server
```
Done when check, lint (0 findings), and all server + IPC + SSE tests pass.
