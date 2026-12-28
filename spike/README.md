# Blood 0.0.25 Phase 1 Spikes (`spike/`)

All proofs run against pinned local Blood `0.0.25` (`.toolchain/blood-0.0.25/blood`, SHA-256 verified) without touching `~/.blood/bin` (`0.0.19`), live port `4680`, DND, or live data.

## Proof Matrix (All 6 Spikes Verified Live)

| Spike | Folder | Build & Size | Dynamic Libs / Runtime | Verified Result |
|---|---|---|---|---|
| **0. Baseline list + HTTP** | `spike/` | `1.50 s`, `920 KiB` | `libc`, `libgcc_s` (+ `libsystemd` in early C shim, superseded by Proof 1) | 100% byte-for-byte match vs `home-tasks list` on 5 MB copy (`6.6 ms / 12.1 MiB` vs Bun `52.1 ms / 64.9 MiB`); loopback HTTP `8.8 MiB` RSS; `7/7` tests. |
| **1. Pure-Blood D-Bus** | `spike/proof1_dbus/` | `406 KiB` | **`libc.so.6` only** (zero C, zero `libsystemd`/`libdbus`) | Connected via `std.sys.Unix` to `/run/user/1000/bus`, SASL `EXTERNAL` auth, `Hello` (`:1.5981`), live `Notify` -> Quickshell `id=8` + `NotificationClosed(8, 2)` (DND on), plus live session-bus `ActionInvoked(4242, "approve")`. |
| **2. `pkg/bsqlite` volume & crash** | `spike/proof2_bsqlite/` | `5.0 MiB` | **`libc`, `libm` only** (zero `libsqlite3`) | Loaded all **7,508 real lines** from `/tmp` copy of `~/Work/scratch/cohors-public/tracker/data/tracker.jsonl` (`6` projects, `902` tasks, `4,357` comments, `200` labels, `1,463` task_labels, `520` attachments, `34` handoffs) in **87 ms** (`8.19 MB` WAL DB). Two concurrent writers (`synchronous=FULL`, `busy_timeout=5s`), Writer A `kill -9`ed mid-write (`40` committed; Writer B finished `400`; `-wal` `3.67 MB`). Reopened in both `bsqlite` and `sqlite3`: `PRAGMA integrity_check = ok`, **0 rows lost or corrupted**. |
| **3. `blood-web` board + SSE** | `spike/proof3_board_web/` | `1.2 MiB` | `libc`, `libgcc_s` + `blood-dom.min.js` (`33.7 KiB` raw / `10.5 KiB` br) | `blood-web/pkg/web` (`0cad9e77`) compiles cleanly on Blood `0.0.25`. `web.LiveSession` + `http.Exchange` + `http.SseHub.Memory` served SSR light/dark board (`prefers-color-scheme` + `data-bw-theme`), streamed **3 live `event: bw-op` binary `BWOP` DOM patch frames** (resume + server push + click event), exited `0` on `SIGTERM`. |
| **4. CF Worker Blood -> WASM + D1** | `spike/proof4_worker/` | `197 KiB` `.wasm` (`0` imports) | Cloudflare `workerd`/Miniflare + real D1 + 65-line ESM D1 bridge (`worker-entry.mjs`) | Compiled `wasm32-unknown-unknown --emit cdylib` (`0` imports). Against real local D1 (`inbox/schema.sql`): `GET /v1/health` `200`, `POST /v1/messages` (exact Tesouro shape) `201`, rate-limit burst `201,201,201,201,429`, `GET /v1/messages` (`X-Device-Code`) `200 (5)`, constant-time SHA-256 collector auth `bad=401 / ok=200 (5)`, `POST /ack` `200 (remaining=4)`. |
| **5. Blood `dux` runner via `t3 thread`** | `spike/proof5_dux_runner/` | `520 KiB` | `libc`, `libgcc_s` + `t3` CLI | Added scratch project, ran `t3 thread start` (`antigravity`/`gemini-helium`), `t3 thread send`, **`kill -9`ed mid-run** (`phase=sent` persisted), restarted -> resumed cleanly -> read `COHORS_BLOOD_OK` when `thread.status == "completed"` -> `t3 thread settle` -> removed scratch project. |

## Friction & Real Discoveries Log

1. **`t3 thread show --json` status nesting:** `status` lives under `thread.status`, not top-level; matching message text without checking `thread.status != "running"` caused an early `settle` refusal (`"Thread ... is still running"`). Fixed and verified.
2. **Cloudflare D1 + WASM boundary:** Cloudflare Workers requires a ~65-line JS ESM loader (`worker-entry.mjs`) to instantiate the `.wasm` module and await `env.DB.prepare().bind().all()/run()` (D1 has no WASI ABI; `blood-web/js/blood-worker.js` does not have a `SQL` action yet).
3. **`blood-web` board gaps found:** `connectLive` has no per-tab session ID or CSRF header; WASM islands have no built-in `EventSource` command; no HTML5 drag-and-drop; no binary file upload event; no general `localStorage` API beyond `bw-theme`; no dev server/HMR.
4. **`bsqlite` production guardrails:** Always use `open_rw_with_key` (random SipKey), `set_clock_wall_ns` before SQL timestamps, `PRAGMA synchronous = FULL`, and periodic `PRAGMA wal_checkpoint(TRUNCATE)` well below the 262,144-frame WAL limit.
5. **Omarchy DND/fullscreen:** Quickshell immediately closes live toasts (`NotificationClosed(id, 2)`) under DND/fullscreen — notifications are nudges only, never the durable inbox.
