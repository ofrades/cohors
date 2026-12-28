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
- `cohors/desktop/cohors.desktop.in` (Omarchy app launcher opening `http://127.0.0.1:4680`)
- `scripts/install.sh` (builds + tests `cohors`, installs `~/.local/bin/cohors` atomically via `.new` + `mv`, installs `~/.local/share/cohors/assets/{blood-dom.min.js,base.css}`, `~/.config/systemd/user/cohors.service`, `~/.local/share/applications/cohors.desktop`, backs up `cohors.db` before restart on upgrade; supports `--prefix`, `--no-systemd`, `--port`)
- `scripts/uninstall.sh` (stops/disables `cohors.service`, removes binary, unit, assets, `.desktop`; **never deletes `~/.local/share/cohors/` data**)
- `scripts/verify-switch.sh` (automated 7-stage sandbox verification)
- `docs/blood/SWITCHOVER.md` (1-page step-by-step runbook: 24 h port-4681 soak -> one-time import -> update all callers in `PLAN.md` §3 -> swap units -> post-acceptance deletion of `tracker/`, `inbox/`, `cos/workflows/dux.ts`, `cos/bin/cohors-watch`, `cohors/tools/import_legacy/`, and honest rollback instructions)

## Exact Interface to Neighbours

### 1. Single Systemd User Unit (`cohors/systemd/cohors.service.in`)
```ini
[Unit]
Description=Cohors — task tracker, board, rex inbox & dux engine
After=graphical-session.target network-online.target
PartOf=graphical-session.target

[Service]
Type=simple
ExecStart=@BINDIR@/cohors serve --port @PORT@ --data-dir @DATADIR@ --assets-dir @ASSETSDIR@
EnvironmentFile=-%h/.config/cohors/inbox.env
UMask=0077
Restart=on-failure
RestartSec=3
MemoryMax=256M

[Install]
WantedBy=graphical-session.target
```

### 2. Automated Verification (`scripts/verify-switch.sh`)
Runs cleanly in `/tmp` with zero impact on live services:
1. Full Blood workspace gate (`check`, `lint`, `test`, release build `cohors` + `cohors-import-legacy`; asserts `ldd cohors` links ONLY `libc`/`libm`/`libgcc_s` — zero `libsqlite3`, zero `libsystemd`!).
2. Builds `worker/build/cohors_worker.wasm` (`0` imports) and runs `worker/scripts/test-local.mjs` on local `workerd`+D1.
3. Runs `cohors-import-legacy` on a synthetic legacy dir (and supports `--copy-real <path>` for a `/tmp` copy without printing real task text!), asserting `IMPORT_VERIFIED`.
4. Starts `cohors serve --port 4681` in temp dir: verifies `GET /` (light/dark SSR + `blood-dom.min.js`), `GET /events?sid=…` receives live `event: bw-op` `BWOP` frames when `cohors task new` runs via `ctl.sock`, `POST /api/inbox/<id>/resolve` rejects stale head/duplicate (`409`), checks RSS `< 32 MiB`, and verifies `SIGTERM` exits `0`.
5. Runs `cohors backup` and verifies `PRAGMA integrity_check = ok` on the backup DB.
6. Runs sandboxed `PREFIX=$TMP/local XDG_CONFIG_HOME=$TMP/cfg scripts/install.sh --no-systemd` + `scripts/uninstall.sh --no-systemd`, verifying clean removal and preserved `cohors.db`.
7. Verifies zero `home-tasks` references exist anywhere inside `cohors/` or `worker/`.

## Proof Command

```bash
bash scripts/verify-switch.sh
```
Done when all 7 stages exit `0`, zero `home-tasks` symbols appear in `cohors/` or `worker/`, and `git status` confirms no live files or private data were touched.
