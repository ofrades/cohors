# Package 03: Pure-Blood D-Bus Omarchy Notifier & Listener (`libs/notify`)

- **Wave:** 1 (Risky OS integration — runs right after Package `01` core types)
- **Depends on:** Package `01` (`cohors_core`)
- **Can run in parallel with:** Packages `02`, `04`, `05` — zero file overlap
- **Time limit:** 75 minutes

## Goal

Productionize Proof 1 into `cohors/libs/notify/`: a **100% pure-Blood** D-Bus v1 session-bus client over `std.sys.Unix` (ZERO C, ZERO `libsystemd`, ZERO `libdbus-1`) implementing `org.freedesktop.Notifications` (`Notify`, `CloseNotification`, `ActionInvoked`, `NotificationClosed`) with all Omarchy Quickshell `0.3.2` guardrails.

## Mandatory Pre-Reading (Read First!)

1. `~/.cache/checkouts-cohors/blood/skills/blood/SKILL.md` and `docs/guide/{language,bytes,concurrency,traps}.md`
2. `spike/proof1_dbus/main.blood` (verified pure-Blood D-Bus wire encoder/decoder + SASL EXTERNAL auth on `/run/user/1000/bus`!)
3. `docs/blood/findings/02-hex-linux-and-omarchy.md` (§3 Quickshell `0.3.2` notification behavior & gotchas)
4. `cohors/libs/core/types.blood` (`InboxItemRow`, `InboxItemKind`)

## Safety Rules (Strict)

- **ZERO C files, ZERO `ffi`, ZERO `libsystemd`/`libdbus-1`, ZERO `omarchy-notification-send`.** Pure Blood `std.sys.Unix` + `std.sys.Net` + `std.sys.Poll` only!
- `blood test` must NEVER pop live toasts on the rex's desktop (leave DND untouched!). Use `DesktopNotifier.Fake` and pure wire encode/decode unit tests; keep any live session-bus probe behind an opt-in helper.
- Touch **only** `cohors/libs/notify/`.

## Files You May Create / Change

- `cohors/libs/notify/package.blood` (`name: "cohors_notify"`, deps: `cohors_core`, caps: `[.Env, .Fs, .Net, .Poll, .Process]`)
- `cohors/libs/notify/wire.blood` (D-Bus v1 little-endian marshaler/unmarshaler: `Notify`, `CloseNotification`, `Hello`, `AddMatch`, `ActionInvoked`, `NotificationClosed`, plus `a{sv}` hints for `urgency`, `desktop-entry`, `resident`, `transient`)
- `cohors/libs/notify/bus.blood` (persistent non-blocking `AF_UNIX` session bus client: `DBUS_SESSION_BUS_ADDRESS` parser supporting `unix:path=...`, SASL `EXTERNAL` auth using `/proc/self/status` `Uid:`, reconnect-on-EOF, `Poll`-ready fd)
- `cohors/libs/notify/notify.blood` (`DesktopNotifier` service, `DesktopNotifier.Dbus` live layer, `DesktopNotifier.Fake` test layer, `format_item_notification`, `open_inbox_url`)
- `cohors/libs/notify/notify_tests.blood`

## Exact Interface to Neighbours

Namespace `cohors_notify`. Depends only on `cohors_core`.

### Omarchy / Quickshell Guardrails (Enforced in `format_item_notification`)
- Always include `"default" -> "Open"` so clicking the card body emits `ActionInvoked(id, "default")`.
- Drop any action whose key or label matches `settings` (case-insensitive — Quickshell silently drops it).
- Cap extra action buttons to `<= 3` (single hairline row in Quickshell).
- `MergeApproval` & `Decision`: `"default"` only (opens inbox URL in browser via `xdg-open`, which Quickshell auto-focuses via Hyprland urgent tracking; no accidental 1-click merge unless caller opts in).
- `Fyi`: `"default"` + `"ack" -> "Dismiss"`.
- `NotificationClosed` (including reason `2` under DND/fullscreen) **never** resolves or rejects an inbox item — only removes the `notif_id -> item_id` entry.
- Hints: `desktop-entry = "cohors"`, `urgency = 2` (Critical) for `Decision`/`MergeApproval`, `1` (Normal) for `AppMessage`/`Fyi`.

### Exported Types & Service
```blood
@derive(Eq, Show) pub struct NotifyAction { pub key: str, pub label: str }
@derive(Eq, Show) pub struct NotifyRequest {
    pub item_id: str, pub task_key: Option<str>, pub kind: cohors_core.InboxItemKind,
    pub title: str, pub body: str, pub actions: Vec<NotifyAction>,
    pub urgency: u8 = 1u8, pub expire_ms: i32 = 8000i32,
}
@derive(Eq, Show) pub enum DesktopEvent {
    ActionInvoked { item_id: str, action_key: str },
    Closed { item_id: str, reason: u32 },
}
pub service DesktopNotifier {
    fn send(req: NotifyRequest) -> u32 fails { cohors_core.CohorsError }
    fn close(notif_id: u32) fails { cohors_core.CohorsError }
    fn poll_event(timeout_ms: i32) -> Option<DesktopEvent> fails { cohors_core.CohorsError }
}
```
- `open_inbox_url(base_url: str, item_id: str) needs { std.sys.Process }` -> `cohors open` for the stable item route via a single-use local ticket (no shell).
- Graceful headless behavior: if `DBUS_SESSION_BUS_ADDRESS` is unset/unreachable, `DesktopNotifier.Dbus` returns `CohorsError.External` without crashing or trapping the daemon.

## Dispatch boundary

Only the inbox owner dispatches `notify:<item_id>` from its durable effects table. 08 claims before calling D-Bus. On restart suppress duplicates if the call may have succeeded, expose uncertain delivery and keep the inbox item visible. Skip already terminal items. A closed notification never acknowledges a decision. Route an explicit FYI dismissal through the owner resolution path. Test that replica refresh and projection rebuild emit no toasts.

## Tests to Write (`notify_tests.blood`)

- Wire round-trip tests: `Hello`, `AddMatch`, `Notify` (with multiple actions + `a{sv}` hints alignment on 8-byte boundaries!), `CloseNotification`, `ActionInvoked`, `NotificationClosed`, truncated/corrupt frames fail cleanly (never trap!).
- `format_item_notification` for all 4 `InboxItemKind`s + `"settings"` filter + 3-action cap.
- `DesktopNotifier.Fake` end-to-end mapping (`send` -> `ActionInvoked` -> `Closed` eviction).
- Socketpair (`std.sys.Unix.pair`) mock D-Bus server test exercising SASL `EXTERNAL` auth + `Hello` + `Notify` + `ActionInvoked` over real Unix sockets without touching the host session bus!

## Proof Command

```bash
cd cohors && ../scripts/blood.sh check && ../scripts/blood.sh lint && ../scripts/blood.sh test libs/notify
```
Done when check, lint (0 findings), and all notify tests pass with zero C dependencies.
