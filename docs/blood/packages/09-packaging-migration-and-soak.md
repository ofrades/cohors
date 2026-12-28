# Package 09: Omarchy Install/Uninstall, User Systemd Unit, Side-by-Side Parity & Rollback Drill

- **Depends on:** Package `08` (`cohors/build/cohors` passing all workspace tests)
- **Can run in parallel with:** None (final integration, packaging & verification wave)
- **Time limit:** 60 minutes

## Goal

Create the user-owned Omarchy/Arch install, update, and uninstall lifecycle (`scripts/install.sh`, `scripts/uninstall.sh`, `cohors/systemd/cohors.service`, `cohors/desktop/cohors.desktop`) and an automated **side-by-side verification & rollback drill** (`scripts/verify-migration.sh`) that proves lossless import, CLI byte-for-byte parity, port `4681` live daemon health, SSE delivery, and clean rollback without touching live port `4680` or `~/Work/scratch/cohors-public/tracker/data`.

## Mandatory Pre-Reading (Read First!)

1. `docs/blood/PLAN.md` (§6, §7, §8 — side-by-side cutover, rollback, stop/abort criteria)
2. `docs/blood/findings/02-hex-linux-and-omarchy.md` (§3 Omarchy systemd/desktop conventions)
3. `docs/blood/findings/03-crypt-and-blood-watch.md` (§1.6 rootless systemd lifecycle)
4. `docs/blood/findings/04-cohors-current-audit.md` (§7 existing systemd units)
5. `cohors/cmd/cohors/main.blood` (Package 08)

## Safety Rules (Strict)

- **NO `sudo`, NO system package installs.** Everything installs strictly under `$HOME/.local/` and `$HOME/.config/`.
- **NEVER touch live `home-tasks.service`, `home-tasks-inbox.timer`, `cohors-watch.timer`, port `4680`, `~/.local/bin/home-tasks`, `~/Work/scratch/cohors-public/tracker/data`, or `~/.config/home-tasks` during testing!** Run `install.sh` / `uninstall.sh` tests against a sandboxed `PREFIX` + `XDG_CONFIG_HOME` / `XDG_DATA_HOME` temp directory, and run side-by-side daemon verification on an ephemeral/free port (e.g. `4681`) against a temporary copy of `tracker.jsonl` in `/tmp` (deleted on exit!).
- Never commit real task text or `inbox.env`.

## Files You May Create / Change

- `cohors/systemd/cohors.service.in` (systemd user unit template)
- `cohors/desktop/cohors.desktop.in` (optional Omarchy app launcher `.desktop` template)
- `scripts/install.sh` (build/test/stage/atomic-swap installer supporting `--prefix`, `--no-systemd`, `--dry-run`, `--cutover-from-legacy`)
- `scripts/uninstall.sh` (stops/disables unit, removes binary/symlink/unit/web assets/`.desktop`, **never deletes data**, supports `--restore-legacy`)
- `scripts/verify-migration.sh` (automated side-by-side parity, JSONL round-trip, HTTP/SSE, `ctl.sock`, and rollback proof script)
- `docs/blood/RUNBOOK.md` (short 1-page cutover, soak-test, and rollback runbook for the rex)

## Exact Interface to Neighbours

### 1. Systemd User Unit (`cohors/systemd/cohors.service.in`)
```ini
[Unit]
Description=Cohors task tracker, board & rex inbox service
After=graphical-session.target network-online.target
PartOf=graphical-session.target

[Service]
Type=simple
ExecStart=@BINDIR@/cohors serve --port @PORT@ --data-dir @DATADIR@ --web-dir @WEBDIR@
EnvironmentFile=-%h/.config/home-tasks/inbox.env
UMask=0077
Restart=on-failure
RestartSec=3
MemoryMax=256M

[Install]
WantedBy=graphical-session.target
```
- `install.sh` substitutes `@BINDIR@`, `@PORT@` (default `4680`), `@DATADIR@`, `@WEBDIR@`, installs `~/.local/bin/cohors` atomically (`cohors.new` -> `mv`), creates `~/.local/bin/home-tasks -> cohors` symlink (only when `--cutover-from-legacy` or no existing non-cohors `home-tasks` is present; refuses silent overwrite otherwise!), copies `tracker/src/board.html` -> `@WEBDIR@/index.html` (preserving any custom UI already installed unless `--force-web`), and backs up `cohors.db` before restarting on upgrade.
- `uninstall.sh` never deletes `@DATADIR@`.

### 2. Automated Verification Script (`scripts/verify-migration.sh`)
Runs cleanly in a temp sandbox (zero impact on live services):
1. Builds `cohors/build/cohors` and runs full `blood test`.
2. Creates synthetic multi-project `tracker.jsonl` (and optionally accepts `--copy-real <path>` to test against a read-only `/tmp` copy without printing any task text!).
3. Runs `cohors import-jsonl <copy> --verify`, confirming 0 row loss and canonical export parity.
4. Compares `cohors list`, `cohors list --status todo,in_progress,in_review`, `cohors counts`, `cohors projects` against Bun `tracker/bin/home-tasks` byte-for-byte.
5. Starts `cohors serve --port 4681` in temp dir: verifies `GET /api/health`, `GET /api/board`, `GET /api/inbox`, `GET /api/events` (SSE stream receives a live `revision` event when `cohors create` runs over `ctl.sock`!), `POST /api/inbox/<id>/resolve` rejects stale head & duplicate with `409`, checks daemon RSS < 32 MiB, sends `SIGTERM` and asserts exit `0`.
6. Runs sandboxed `PREFIX=$TMP/local XDG_CONFIG_HOME=$TMP/cfg scripts/install.sh --no-systemd` followed by `scripts/uninstall.sh --no-systemd`, verifying clean file layout and preserved data directory.
7. Runs rollback drill: `cohors export > $TMP/rollback/tracker.jsonl` and verifies Bun `tracker/bin/home-tasks list` reads it with zero errors and exact count match.

## Tests to Write

- `scripts/verify-migration.sh` acts as the end-to-end integration test suite covering all 7 steps above.
- Include a negative test in `verify-migration.sh` confirming `scripts/uninstall.sh` preserves `cohors.db` and `blobs/` intact.

## Proof Command

```bash
bash scripts/verify-migration.sh
```
Done when all 7 verification stages exit `0`, sandboxed install/uninstall passes, rollback export loads cleanly in Bun `home-tasks`, and `git status` confirms zero live files or private data were touched.
