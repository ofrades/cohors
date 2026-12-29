# Cohors Full-Blood Switchover & Cleanup Runbook

> **Status:** Ready for owner sign-off. Do **not** run live switchover or delete legacy directories until the 24-hour port-4681 soak passes and the rex approves cutover.

## 1. Automated & 24-Hour Port-4681 Soak

1. Run the 8-stage isolated sandbox verifier (never touches live port `4680`, live systemd units, or live `tracker/data`):
   ```bash
   bash scripts/verify-switch.sh
   ```
   Optional dry-run import against a temporary `/tmp` copy of live data (prints hashes/counts only, never real task text):
   ```bash
   bash scripts/verify-switch.sh --copy-real ~/Work/scratch/cohors-public/tracker/data
   ```
2. Run a 24-hour isolated soak on port `4681` against a `/tmp` copy (`COHORS_RUNTIME_DIR=/tmp/cohors-soak-run COHORS_NO_AUTOSTART=1`) and complete the **manual authorized soak**:
   - Real desktop ↔ laptop Tailscale identity in both directions (`cohors peer status`)
   - Enrolled phone (`--web`) viewing board & resolving a test inbox item
   - Verify non-member / LAN access is denied (`403`)
   - Verify exact listener addresses (`127.0.0.1` + Tailscale IPv4 only; never `0.0.0.0`)
   - Verify resume after sleep, RSS stability (`< 32 MiB`), zero runtime traps (`exit 101`), and measured two-way SSE propagation (`< 5 s`)
   - Record **redacted** soak results only.

## 2. Freeze Legacy & One-Time Desktop Import

1. Freeze legacy writes and collector jobs on the desktop:
   ```bash
   systemctl --user stop home-tasks.service home-tasks-inbox.timer home-tasks-inbox.service cohors-watch.timer cohors-watch.service
   ```
2. Take a safety backup of the live legacy source of truth (`~/Work/scratch/cohors-public/tracker/data` — **never** `~/Work/tracker/data`):
   ```bash
   tar -czf ~/cohors-legacy-pre-cutover-$(date -u +%Y%m%dT%H%M%SZ).tar.gz -C ~/Work/scratch/cohors-public/tracker data
   ```
3. Run the one-time lossless import on the **desktop only** into a fresh `~/.local/share/cohors`:
   ```bash
   ./cohors/build/cohors-import-legacy \
     --from ~/Work/scratch/cohors-public/tracker/data \
     --to ~/.local/share/cohors
   ```
   Confirm `IMPORT_VERIFIED`, review the dropped-field report file beside the first backup, and verify per-table counts and blob digests. **Never import a second time or copy `cohors.sqlite3` to another machine.**
4. Provision desktop-only private collector credentials (`PLAN.md` §6):
   - Generate independent 32-byte lowercase hex `request_key` and `response_key` files (`0600`) under `~/.config/cohors/keys/`.
   - Deploy `worker/` (`worker/build/cohors_worker.wasm` + `worker/js/worker-entry.mjs`) with matching Worker secrets, keeping the public Tesouro/Mohshoo URL and contract unchanged.
   - Write non-secret settings (`INBOX_URL`, `INBOX_KEY_ID`, `INBOX_APP_MAP`, `COHORS_REQUEST_KEY_FILE`, `COHORS_RESPONSE_KEY_FILE`, `COHORS_TAILSCALE_USER_ID`, `COHORS_TAILSCALE_DOMAIN`) to `~/.config/cohors/inbox.env` (`0600` dir `0700`). Never store raw secrets or legacy bearer tokens in `inbox.env`.
   - Verify public (`/v1/health`, `/v1/messages`) and signed private (`/v1/collector/*`) Worker routes before enabling collection.

## 3. Install & Enroll Devices

1. **Desktop (authority + collector):**
   ```bash
   bash scripts/install.sh --port 4680 --peer-port 4682
   cohors peer status
   ```
2. **Additional computers (laptop, third machine):**
   ```bash
   bash scripts/install.sh --port 4680 --peer-port 4682 --authority <DESKTOP_TAILSCALE_NODE_ID>
   ```
   Each replica starts unpaired. From the **desktop**, enroll each computer and the phone:
   ```bash
   cohors peer add <LAPTOP_NODE_ID>
   cohors peer add <PHONE_NODE_ID> --web
   ```
   Wait for `cohors peer status` to report healthy peers, matching frontiers, and verified blobs. The phone needs no installation.

## 4. Switch Over Machine Callers (`PLAN.md` §3)

Update every caller on this machine in the same cutover window:

| Category | Paths to Update / Remove | Action |
|---|---|---|
| **Systemd user units** | `~/.config/systemd/user/{home-tasks.service,home-tasks-inbox.service,home-tasks-inbox.timer,cohors-watch.service,cohors-watch.timer}` | `systemctl --user disable --now ...`, remove all 5 files, `daemon-reload`; keep single `cohors.service` |
| **Binaries & config** | `~/.local/bin/home-tasks`, `~/.config/home-tasks/` | Remove `~/.local/bin/home-tasks` symlink; archive/retire `~/.config/home-tasks/` after verifying `~/.config/cohors/inbox.env` |
| **T3 workflows dir** | `~/.t3/workflows/{dux.ts,dux-v25.ts,repo-task.ts}` | Remove legacy TS workflow files/symlinks |
| **Global workspace docs** | `~/Work/AGENTS.md`, `~/Work/docs/tracker.md`, `~/Work/cos/preferences.md` | Rewrite `home-tasks` commands/paths to `cohors` |
| **Project agent docs** | `~/Work/ofrades/mohshoo/{AGENTS.md,CLAUDE.md}`, `~/Work/ofrades/tesourofieis/{AGENTS.md,CLAUDE.md}`, `~/Work/ofrades/bursa/AGENTS.md`, `~/Work/ofrades/codof/AGENTS.md` | Update CLI instructions to `cohors` |
| **Repo docs & roles** | `README.md`, `cos/roles/dux/SKILL.md`, `cos/roles/praefectus/SKILL.md`, `cos/routing/policy.md`, `cos/workflows/README.md` | Rewrite for `cohors` CLI & Blood `dux` engine |
| **Agent memory** | `~/.claude/projects/-home-ofrades-Work/memory/dont-steer-owner-run-threads.md` | Replace `home-tasks` references with `cohors` |

## 5. Post-Acceptance Legacy Cleanup

Only **after** the rex signs off on the live switchover:

```bash
git rm -r tracker/ inbox/ cos/workflows/dux.ts cos/bin/cohors-watch cohors/tools/import_legacy/
```
Then remove `"tools/*"` from `cohors/workspace.blood`, verify `scripts/blood.sh check && scripts/blood.sh lint && scripts/blood.sh test`, and commit the cleanup.

## 6. Device Loss Recovery & Honest Rollback (`PLAN.md` §5)

- **Lost peer (laptop / phone):** Run `cohors peer remove <NODE_ID>` on the desktop. Track revocation propagation, stale peers, and any unreplicated changes at risk. Removing a peer cannot erase copies already on that device — revoke the device in Tailscale and rotate repository and T3 credentials separately. Never reassign running gates without fencing and fresh approvals.
- **Lost authority (desktop):** Freeze administration and sensitive work, revoke Tailscale/Worker/T3 credentials, reconcile surviving replica snapshots, and re-enroll under a new authority identity.
- **Rollback:**
  1. Freeze writes and effects on every Cohors installation and run `cohors backup <PATH>` on every replica (preserving all unsynced changes, blobs, and pending decisions).
  2. Stop and disable `cohors.service` across all machines (`scripts/uninstall.sh` removes binary/unit/assets while preserving `~/.local/share/cohors/`).
  3. Restore the legacy `home-tasks` service, CLI symlink, and compatible private collector together.
  4. **Honest limitation:** The legacy `tracker.jsonl` board **cannot** read post-cutover Cohors writes. Keep every verified Cohors snapshot for manual reconciliation; never reconnect a restored old origin or re-enable legacy bearer authentication on new Worker routes.
