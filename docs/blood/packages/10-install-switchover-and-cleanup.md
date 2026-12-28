# Package 10: Omarchy Install/Uninstall, Port-4681 Soak, Switchover & Legacy Cleanup

- **Wave:** 4 (Final packaging, verification & switchover preparation)
- **Depends on:** Packages `02` (`worker/`) and `09` (`cohors` + `cohors-import-legacy`)
- **Can run in parallel with:** None
- **Time limit:** 75 minutes

## Goal

Ship the rootless Omarchy/Arch lifecycle (`scripts/install.sh`, `scripts/uninstall.sh`, `cohors/systemd/cohors.service.in`, `cohors/desktop/cohors.desktop.in`), an automated **end-to-end switchover & soak verification script** (`scripts/verify-switch.sh`), and the exact cutover/cleanup runbook (`docs/blood/SWITCHOVER.md`) covering every caller on this machine (`PLAN.md` §3) and final deletion of `tracker/`, `inbox/`, `cos/workflows/dux.ts`, `cos/bin/cohors-watch`, and `cohors/tools/import_legacy/`.

## Mandatory Pre-Reading (Read First!)

1. `docs/blood/PLAN.md` (§2 Old→New command table, §3 Machine Caller Inventory, §5 Rollback truth, §8 Stop lines)
2. `docs/blood/findings/02-hex-linux-and-omarchy.md` (§3 Omarchy systemd & `.desktop` conventions)
3. `docs/blood/packages/02-worker-wasm-d1.md` and `09-cli-mcp-and-oneshot-import.md`

## Safety Rules (Strict)

- **NO `sudo`, NO system package installs.** Everything installs strictly under `$HOME/.local/` and `$HOME/.config/`.
- **Zero `home-tasks` aliases, symlinks, units, or config dirs created by `install.sh`.**
- **NEVER touch live port `4680`, live `home-tasks.service`, `~/Work/scratch/cohors-public/tracker/data`, `~/.config/home-tasks`, or DND during automated verification!** All `verify-switch.sh` tests run in a temp sandbox + port `4681` against a `/tmp` copy (deleted on exit!).
- Do **not** delete `tracker/`, `inbox/`, or `cos/workflows/dux.ts` in this package unless explicitly instructed for the final switchover commit — prepare the exact cleanup script/checklist in `SWITCHOVER.md` so the rex signs off after the 24 h port-4681 soak!

## Files You May Create / Change

- `cohors/systemd/cohors.service.in` (single user unit replacing all 5 legacy units)
- `cohors/desktop/cohors.desktop.in` (Omarchy app launcher running `cohors open` for a single-use local ticket)
- `scripts/install.sh` (builds + tests `cohors`, installs `~/.local/bin/cohors` atomically via `.new` + `mv`, installs `~/.local/share/cohors/assets/{blood-dom.min.js,base.css}`, `~/.config/systemd/user/cohors.service`, `~/.local/share/applications/cohors.desktop`, backs up `cohors.db` before restart on upgrade; supports `--prefix`, `--no-systemd`, `--port`, `--peer-port`, `--authority NODE`, `--local-only`)
- `scripts/uninstall.sh` (stops/disables `cohors.service`, removes binary, unit, assets, `.desktop`; **never deletes `~/.local/share/cohors/` data**)
- `scripts/verify-switch.sh` (automated 8-stage sandbox verification)
- `docs/blood/SWITCHOVER.md` (1-page step-by-step runbook: 24 h port-4681 soak -> one-time import -> update all callers in `PLAN.md` §3 -> swap units -> post-acceptance deletion of `tracker/`, `inbox/`, `cos/workflows/dux.ts`, `cos/bin/cohors-watch`, `cohors/tools/import_legacy/`, and honest rollback instructions)

## Rollout and loss recovery

1. Install pinned binaries and web assets locally on each computer. Start without waiting for network availability. Keep private directories 0700, keys and IPC 0600. A missing LocalAPI disables tail listeners only. Give each service a fresh origin and key. Provision separate Worker keys on the desktop only. `inbox.env` carries non-secret configuration.
2. Soak on isolated data, never importing twice into the same cluster. At switch freeze legacy writes and collector jobs. Bootstrap the desktop through 09 once, validate hashes, pin repository owners, initialize the membership authority and provision the signed private Worker routes together with the desktop collector. Keep the public address unchanged. Verify public and private gates before enabling collection.
3. On installation configure every additional computer with `--authority NODE` pointing to the desktop's stable Tailscale ID. It starts unpaired. From the desktop run `cohors peer add NODE` for each installed replica including a third machine, or `cohors peer add NODE --web` for the phone. Wait for healthy status, matching frontiers and blob verification. No DB copying. The phone needs no installation.
4. For loss run `cohors peer remove NODE` on the desktop. Track signed revocation propagation, stale peers and unreplicated changes at risk. Removing a peer cannot erase copies already on it. Revoke the device through Tailscale and remove repository and T3 credentials. Never reassign running gates. Require fencing and new approvals before moving a repository. If the authority is lost, freeze administration and sensitive work, revoke credentials, reconcile surviving snapshots and re-enroll under a new authority.
5. For rollback follow PLAN §5 across all replicas. Keep verified snapshots, blobs and pending work. Do not reconnect a restored old origin or activate legacy bearer authentication on new routes.

## Exact Interface to Neighbours

### 1. Single Systemd User Unit (`cohors/systemd/cohors.service.in`)
```ini
[Unit]
Description=Cohors — task tracker, board, rex inbox & dux engine
After=graphical-session.target
PartOf=graphical-session.target

[Service]
Type=simple
ExecStart=@BINDIR@/cohors serve --port @PORT@ --peer-port @PEERPORT@ --data-dir @DATADIR@ --assets-dir @ASSETSDIR@
EnvironmentFile=-%h/.config/cohors/inbox.env
UMask=0077
Restart=on-failure
RestartSec=3
MemoryMax=256M

[Install]
WantedBy=graphical-session.target
```

### 2. Automated Verification (`scripts/verify-switch.sh`)
Use fresh HOME, runtime, config and data directories, fake LocalAPI and T3, synthetic data and no real unit activation. Abort on a busy test port. Never fall back to a live socket, unit, collector or tailnet.
1. Full Blood workspace gate (`check`, `lint`, `test`, release build `cohors` + `cohors-import-legacy`; asserts `ldd cohors` links ONLY `libc`/`libm`/`libgcc_s` — zero `libsqlite3`, zero `libsystemd`!).
2. Builds `worker/build/cohors_worker.wasm` (`0` imports) and runs `worker/scripts/test-local.mjs` on local `workerd`+D1.
3. Runs `cohors-import-legacy` on a synthetic legacy dir (and supports `--copy-real <path>` for a `/tmp` copy without printing real task text!), asserting `IMPORT_VERIFIED`.
4. Starts `cohors serve --local-only --port 4681` in a temp dir, obtains a test session from IPC and verifies `GET /` (light/dark SSR + `blood-dom.min.js`), `GET /events?sid=…` receives live `event: bw-op` `BWOP` frames when `cohors task new` runs via `ctl.sock`, `POST /api/inbox/<id>/resolve` rejects stale heads and competing answers (`409`), checks RSS `< 32 MiB`, and verifies `SIGTERM` exits `0`.
5. Runs `cohors backup` and verifies the service reports `PRAGMA integrity_check = ok` on the snapshot and validates its blob manifest.
6. Runs sandboxed `PREFIX=$TMP/local XDG_CONFIG_HOME=$TMP/cfg scripts/install.sh --no-systemd` + `scripts/uninstall.sh --no-systemd`, verifying clean removal and preserved `cohors.db`.
7. Verifies zero `home-tasks` references exist anywhere inside `cohors/` or `worker/`.
8. Exercise two services, a joining third and a web-only phone principal over synthetic identities. Check two-way SSE within five seconds on a healthy link, independent offline mutations, replay after crash, duplicate aliases, one authoritative approval, denied unauthorized requests and removal mid-stream. Require no effects during bootstrap and a safe restore drill.

The manual authorized soak additionally checks real desktop/laptop Tailscale identity in both directions, an enrolled phone, no access from another member or LAN, resume after sleep, exact listener addresses and measured propagation times. Record only redacted results. Never run this live step as part of the automated verifier.

## Proof Command

```bash
bash scripts/verify-switch.sh
```
Done when all 8 stages exit `0`, zero `home-tasks` symbols appear in `cohors/` or `worker/`, and `git status` confirms no live files or private data were touched.
