# Blood 0.0.25 Phase 1 Spike (`cohors_spike`)

Proves the four HOM-39 Phase 1 spike requirements using a pinned local Blood `0.0.25` toolchain (`.toolchain/blood-0.0.25/blood`, SHA-256 verified against `v0.0.25`) without touching `~/.blood/bin` (`0.0.19`) or any live service/data.

## Layout

| File | Purpose |
| --- | --- |
| `package.blood` / `package.lock` | Pinned `toolchain: "0.0.25"`, `http` package (`v0.0.25`) with explicit `caps`/`grants`, and Linux `sd-bus` C shim (`-lsystemd`). |
| `tracker.blood` | Zero-copy `std.json.Cursor` JSONL reader, SQLite-equivalent sort & filter (`prefix`, status rank, `f64` position, `number`), UTF-16-aware 56-char title truncation, exact `home-tasks list` table formatter. |
| `server.blood` | `pkg/http` `http.App` serving `GET /health`, `GET /tasks`, `GET /api/tasks` on `127.0.0.1:<port>` (including ephemeral `--port 0`) with clean `SIGINT`/`SIGTERM` shutdown. |
| `notify.blood` + `c/notify_sdbus.c` | Direct `sd-bus` (`<systemd/sd-bus.h>`) FFI sending `org.freedesktop.Notifications.Notify` with `default` + `approve` actions, listening for `ActionInvoked`/`NotificationClosed`, plus live session-bus `ActionInvoked` callback proof. |
| `main.blood` | CLI entrypoint (`list`, `serve`, `notify`, `help`). |
| `spike_tests.blood` | 7 unit + `http.call` loopback tests using synthetic fixtures only (no real task data). |

## Measured Results (2026-12-28, Linux x86_64, Clang 23.1.7, Omarchy + Quickshell 0.3.2)

| Check / Metric | Result | Notes |
| --- | --- | --- |
| `blood check` | `ok: check` (0 errors) | — |
| `blood lint` | `ok: 0 lint findings` | Caught 2 real style items (`manual_for_else`, `swappable_str_params`) before cleanup. |
| `blood test` | **7/7 passed** in `0.864s` | Includes JSONL parse, Unicode truncation, table format, `http.call` loopback, action dispatch. |
| Dev build (`--dev`) | `3.180s` (cold), **2.62 MiB** (`2,743,176` B) | Compiler peak RSS ~948 MiB. |
| Release build | `1.502s` (warm), **920.2 KiB** (`942,296` B) | Links only `libsystemd.so.0`, `libc.so.6`, `libgcc_s.so.1`. |
| `(a)` Real `tracker.jsonl` parity (5.03 MB, 5,628 lines, copied to `/tmp`) | **100% byte-for-byte match** (`default`, `--open`, `--status backlog,todo,in_progress,in_review --limit 500`) | 102 lines / 17,166 B; 9 lines / 1,488 B; 37 lines / 6,031 B — zero byte diffs vs `home-tasks list`. |
| `(a)` CLI speed & memory (`--open`) | Blood: **6.6 ms**, **12.1 MiB** peak RSS | Bun `home-tasks`: **52.1 ms**, **64.9 MiB** peak RSS (**7.9× faster, 5.4× less RAM**). |
| `(b)` Loopback HTTP (`--port 0`) | Bound `127.0.0.1:35311`, `GET /tasks` **byte-for-byte match**, **8.8 MiB** RSS (`VmHWM=9036 kB`) | `SIGTERM` exited cleanly with code `0`. |
| `(c)` Desktop notification + callback proof | Live `Notify` -> Quickshell returned `id=5` then `NotificationClosed(id=5, reason=2)` in 9 ms (DND/fullscreen active); session-bus `ActionInvoked(4242, "approve")` -> `ActionDecision.Approve` | Proves both live Quickshell D-Bus round-trip and exact `on_action_invoked` C-to-Blood callback path. Also exposed Omarchy's silent-dismiss under DND/fullscreen. |

## What Fought Us (Honest Friction Log)

1. **Local clone vs `.Blood` tag resolution:** Pointing `BLOOD_PKG_OFFICIAL_REPO` at the shallow clone `~/.cache/checkouts-cohors/blood` failed (`refs/tags/v0.0.25` absent); fetching from GitHub worked cleanly in 15s and locked 5 deps.
2. **Global `blood` (`0.0.19`) vs pinned `0.0.25`:** Required `BLOOD_TOOLCHAIN=local` whenever invoking `.toolchain/blood-0.0.25/blood` so it would not look for `~/.blood/toolchains/v0.0.25`.
3. **`view str` vs owned `str`:** `(v.get_view(i) ?? "").clone()` stays `view str`; converting to owned `str` requires `.to_owned()` or `v.get_cloned(i)`.
4. **Error handling quirks:** `try { pair.find("=") } catch ...` was rejected until `?` was added inside `try` (`pair.find("=")?`), and `http.RouteConflict` is an enum (struct pattern `{ .. }` rejected).
5. **UTF-8 bytes vs JS UTF-16 column width:** Blood `str.len()` counts UTF-8 bytes while `home-tasks` (`format.ts`) pads/truncates by JS UTF-16 code units; writing a small `utf16_len` helper achieved 100% byte-for-byte parity on accented titles.
6. **Omarchy DND/fullscreen dismissal:** Quickshell immediately closes live notifications (`NotificationClosed(id, 2)`) and strips `ActionInvoked` when DND or fullscreen is active — proving notifications can only be nudges, never the durable inbox.

## Reproduce

```bash
BLOOD="$PWD/.toolchain/blood-0.0.25/blood"
cd spike
BLOOD_TOOLCHAIN=local "$BLOOD" check
BLOOD_TOOLCHAIN=local "$BLOOD" lint
BLOOD_TOOLCHAIN=local "$BLOOD" test
BLOOD_TOOLCHAIN=local "$BLOOD" build cohors_spike.main -o build/cohors_spike
./build/cohors_spike notify --wait-ms 2500 --prove-callback
```
