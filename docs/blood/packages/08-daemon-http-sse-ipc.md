# Package 08: `cohors` Daemon — `pkg/http` + `SseHub`, Unix IPC, Ticks & Signals (`libs/server`)

- **Wave:** 3
- **Depends on:** Packages `03`, `04`, `05`, `06`, `07`, [08a](08a-tailnet-peers.md)
- **Can run in parallel with:** None (integrates every library into the single-writer daemon)
- **Time limit:** 90 minutes

## Goal

Build `cohors/libs/server/`: the single-writer `cohors` daemon on Blood `0.0.25` `pkg/http` (`BoundServer` + `http.Exchange` + `http.SseHub.Memory`) binding `127.0.0.1:4680` plus exact-address Tailscale listeners via 08a, serving the `blood-web` live UI + JSON REST API + multipart attachment upload + `0600` Unix control socket (`$XDG_RUNTIME_DIR/cohors/ctl.sock`) + `DesktopNotifier` D-Bus loop + periodic ticks (feedback pull, `dux` gate tick, watchdog, WAL checkpoint, daily backup) + clean `SIGINT`/`SIGTERM` shutdown.

## Mandatory Pre-Reading (Read First!)

1. `~/.cache/checkouts-cohors/blood/skills/blood/SKILL.md`, `docs/guide/{concurrency,traps}.md`, and `pkg/http/README.md`
2. `spike/proof3_board_web/main.blood` (verified `BoundServer` + `http.Exchange` + `SseHub.Memory` + `Signals` shutdown!)
3. `~/.cache/checkouts-cohors/hex-blood/libs/hex_net/ctl.blood` (verified `0600` `AF_UNIX` stale-socket recovery pattern!)
4. Neighbour interfaces in `cohors/libs/{store,replica,peers,notify,domain,rex_inbox,dux,feedback,board_web}/`

## Safety Rules (Strict)

- **Zero-trap HTTP handlers:** Any trap kills the whole daemon (`exit 101`). Use ONLY checked ops (`get_view`, `checked_add`, `Bytes.to_str()?`, `std.SecureMap`).
- **SSE only.** Expose only loopback and authenticated tailnet listeners per 08a. No wildcard binds, forwarding headers, public proxy or network control socket.
- Enforce `from_board_page` (verified session principal, CSRF token, explicit allowed Host and matching Origin AND `Sec-Fetch-Site != cross-site`) on **every** mutating board route (`/event`, `/api/tasks`, `/api/task/*/status`, `/api/task/*/comment`, `/api/task/*/attach`, `/api/inbox/*/resolve`, `/api/projects*`, `/api/config`, `/api/runs*`).
- Never bind port `4680` in tests — use ephemeral port `0` or `http.call`. Touch **only** `cohors/libs/server/`.

## Files You May Create / Change

- `cohors/libs/server/package.blood` (`name: "cohors_server"`, deps: all `cohors_*` libs + `http` `.Blood`)
- `cohors/libs/server/security.blood` (`from_board_page`, strict static asset path check for `assets/blood-dom.min.js` & `assets/base.css`, multipart attachment parser)
- `cohors/libs/server/http_exchange.blood` (`http.Exchange` layer wiring `board_web` (`/`, `/events?sid=`, `/event?sid=`, `/assets/*`) + JSON API (`/api/health`, `/api/board`, `/api/tasks`, `/api/task/{key}`, `/api/task/{key}/status`, `/api/task/{key}/comment`, `/api/task/{key}/attach`, `/api/inbox`, `/api/inbox/{id}/resolve`, `/api/runs`, `/api/config`, `/api/projects`))
- `cohors/libs/server/ipc.blood` (`0600` `AF_UNIX` `$XDG_RUNTIME_DIR/cohors/ctl.sock` JSON-line RPC server & client + `0600` `service.json` discovery + blocking `inbox.wait` waiters)
- `cohors/libs/server/daemon.blood` (single-writer `Store` owner, periodic timers: 5s `dux.tick_runs`, 30s sidebar group, 5m `watchdog`, 10m `feedback.pull` when configured, 1h `WAL checkpoint`, 24h `backup_to`; `DesktopNotifier` loop dispatching `ActionInvoked` -> ticketed inbox navigation / owner-routed FYI dismissal; `std.sys.Signals` drain & shutdown)
- `cohors/libs/server/server_tests.blood`

## Exact Interface to Neighbours

Namespace `cohors_server`:
- `pub struct DaemonConfig { pub port: u16 = 4680u16, pub data_dir: str, pub runtime_dir: str, pub web_assets_dir: str, pub tailscale: bool = true, pub peer_port: u16 = 4682u16, pub enable_dbus: bool = true }`
- `pub fn run_daemon(cfg: DaemonConfig) -> u8 needs { std.sys.Host, cohors_peers.TailIdentity, cohors_notify.DesktopNotifier, cohors_feedback.WorkerClient, cohors_feedback.TriageRunner, cohors_dux.T3Client, cohors_dux.VerifyAndGit, cohors_rex_inbox.ReplyDelivery }`
- `pub fn ipc_call(ctl_sock: str, op: str, params_json: str) -> Result<str, cohors_core.CohorsError> needs { std.sys.Unix, std.sys.Net }` (used by Package `09` CLI & MCP to attach to the live daemon!).
- Only this service acquires the per-directory lock and opens the store. Serialize all writes through one queue including HTTP, IPC, feedback, workflow and remote batches. Never share a database file. Authorize local browser access with a short-lived single-use ticket issued via the private socket for `cohors open`, then an HttpOnly SameSite session. Keep session IDs out of logs. For tail browsers use 08a's verified principal. Do not trust caller-supplied owner or host fields.
- Drive `PeerManager` every two seconds, on commit and on network changes. Use 08a for admission, range exchange, membership and blobs. No peer routes on the board listener. Refresh affected sessions via `BoardUiHub.broadcast_refresh` and SSE after both local and remote commits. Keep blocking I/O off the store queue.
- Route actions through 04–06. On a queued answer return `202` with request and owner IDs. On authoritative refusal return `409` and reason. Wake `inbox.wait` only on committed terminal state, including owner receipts received by replication. Local ticks must check host and epoch before collection, triage, dux, handoff, reply and D-Bus dispatch. A replicated row alone never triggers an effect. Claim pending actions durably. Stop uncertain actions for reconciliation.
- Compare monotonic and wall-clock progression and check OS time synchronization after startup or suspicious jumps. Block time-sensitive actions on uncertainty and expose degraded status. Keep basic offline edits available.
- Implement 09's isolated bootstrap service mode with a dedicated 0600 socket, no web, peer or effect processing. Accept typed batches, blob writes and verification reads only while importing into an empty directory. Close bootstrap RPCs permanently on finalization. No legacy parser in the service.

## Tests to Write (`server_tests.blood`)

- Loopback & ephemeral-port tests for `/` (SSR), `/assets/blood-dom.min.js`, `/events?sid=…` (live `bw-op` SSE stream), `/event?sid=…`, and all `/api/*` JSON routes.
- CSRF tests: missing/mismatched `Origin` or `Sec-Fetch-Site: cross-site` returns `403` on **all** mutating board endpoints.
- `/api/inbox/{id}/resolve` returns `409` at the owner on a competing request, expired item or stale SHA. An identical request ID and payload return the original result. A reused ID with different bytes is a conflict.
- `ctl.sock` round-trip in `TempDir`: `inbox.ask` triggers `DesktopNotifier.Fake` + SSE `bw-op` frame; `inbox.resolve` wakes a blocked `inbox.wait` client!
- Adversarial malformed JSON / invalid UTF-8 / oversized headers never trap.

- Run two isolated services on ephemeral ports with fake identities. Assert automatic edit-to-SSE propagation within five seconds on a healthy link, convergence after disconnect and SIGKILL, one remote answer receipt, no duplicate effects, no cross-device session reuse, denied non-members and no accidental wildcard listen. Verify local-only startup and reconnect when LocalAPI returns.

## Proof Command

```bash
cd cohors && ../scripts/blood.sh check && ../scripts/blood.sh lint && ../scripts/blood.sh test libs/server
```
Done when check, lint (0 findings), and all server + IPC + SSE tests pass.
