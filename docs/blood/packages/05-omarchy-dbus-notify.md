# Package 05: Omarchy Desktop Notifications (`sd-bus` C Shim & Listener)

- **Depends on:** Package `01` (`cohors_core`, `scripts/blood.sh`)
- **Can run in parallel with:** Package `02`, `03`, `04`
- **Time limit:** 60 minutes

## Goal

Productionize the Phase 1 spike's `sd-bus` notification shim into `cohors/libs/notify/`: a persistent background D-Bus connection on the user session bus that sends `org.freedesktop.Notifications.Notify` cards with actions, listens for `ActionInvoked` and `NotificationClosed` signals, maps notification IDs back to Cohors inbox item IDs, and obeys all Omarchy/Quickshell `0.3.2` guardrails.

## Mandatory Pre-Reading (Read First!)

1. `/home/ofrades/.cache/checkouts-cohors/blood/skills/blood/SKILL.md` and `docs/guide/{ffi,concurrency,traps}.md`
2. `docs/blood/findings/02-hex-linux-and-omarchy.md` (§3 — exact Quickshell `0.3.2` notification behavior & gotchas!)
3. `spike/c/notify_sdbus.c`, `spike/notify.blood`, and `spike/README.md` (already proven on this machine!)
4. `cohors/libs/core/types.blood` and `errors.blood`

## Safety Rules (Strict)

- Use `sd-bus` (`libsystemd.so.0` via `-lsystemd` or `dlopen("libsystemd.so.0")`). Do **not** shell out to `omarchy-notification-send` (it bypasses `ActionInvoked`).
- `blood test` must NEVER spam the user's live desktop — test formatting, filtering, and callback routing with pure Blood layers, and guard live session-bus tests behind an explicit opt-in env var or separate self-test helper.
- Touch **only** `cohors/libs/notify/`.

## Files You May Create / Change

- `cohors/libs/notify/package.blood`
- `cohors/libs/notify/c/sdbus_notify.c`
- `cohors/libs/notify/notify.blood`
- `cohors/libs/notify/notify_tests.blood`

## Exact Interface to Neighbours

Namespace `cohors_notify`. Depends on `cohors_core`.

### 1. Omarchy / Quickshell Guardrails (Enforced in Code)
- Always include `"default" -> "Open"` so clicking the card body fires `ActionInvoked(id, "default")`.
- Filter out any action whose key or label matches `settings` (case-insensitive) — Quickshell silently drops them.
- Cap actions to `<= 3` buttons (single hairline row in Quickshell).
- For `MergeApproval` and `Decision`: offer only `"default"` (card click -> open inbox URL in browser via `xdg-open`); do **not** attach a 1-click approve/merge button unless explicitly configured by caller.
- For `Fyi`: offer `"default"` + `"ack" -> "Dismiss"` so clicking Dismiss emits `ActionInvoked(id, "ack")` to mark the FYI read.
- **Never** treat `NotificationClosed` (including reason `2` under DND/fullscreen) as a rejection or resolution of any inbox item — only evict the in-memory `notif_id -> item_id` mapping.
- Set hint `desktop-entry` = `"cohors"` and `urgency` (`1` Normal for `AppMessage`/`Fyi`, `2` Critical for `Decision`/`MergeApproval`).

### 2. Service & Types
```blood
@derive(Eq, Show)
pub struct NotifyAction { pub key: str, pub label: str }

@derive(Eq, Show)
pub struct NotifyRequest {
    pub item_id: str,
    pub task_key: Option<str>,
    pub kind: cohors_core.InboxItemKind,
    pub title: str,
    pub body: str,
    pub actions: Vec<NotifyAction>,
    pub urgency: u8 = 1u8,
    pub expire_ms: i32 = 8000i32,
}

@derive(Eq, Show)
pub enum DesktopEvent {
    ActionInvoked { item_id: str, action_key: str },
    Closed { item_id: str, reason: u32 },
}

pub service DesktopNotifier {
    fn send(req: NotifyRequest) -> u32 fails { cohors_core.CohorsError }
    fn close(notif_id: u32) fails { cohors_core.CohorsError }
    fn poll_event(timeout_ms: i32) -> Option<DesktopEvent> fails { cohors_core.CohorsError }
}
```
- Provide `format_item_notification(item: cohors_core.InboxItemRow) -> NotifyRequest` (pure helper).
- Provide `DesktopNotifier.SdBus` (live persistent `sd_bus*` handle storing `notif_id -> item_id` map, returning graceful no-op/error if `DBUS_SESSION_BUS_ADDRESS` is absent so headless servers still run cleanly!).
- Provide `DesktopNotifier.Fake` for deterministic unit tests (used by Package 07 too).
- Provide `open_inbox_url(base_url: str, item_id: str) needs { std.sys.Process }` invoking `xdg-open "$base_url/#/inbox/$item_id"` safely (no shell interpolation).

## Tests to Write (`cohors/libs/notify/notify_tests.blood`)

- `format_item_notification` for all 4 `InboxItemKind`s (`Decision`, `MergeApproval`, `AppMessage`, `Fyi`): checks title prefix `[PROJ-N]`, urgency, and allowed actions (`MergeApproval` has no approve button; `Fyi` has `ack`).
- Action sanitizer drops `"settings"` / `"Settings"` and caps to 3 extra actions.
- `DesktopNotifier.Fake` round-trip: `send` -> `ActionInvoked` resolves to `item_id`; `Closed` evicts mapping without error; unknown `notif_id` ignored cleanly.
- Headless fallback check (when `DBUS_SESSION_BUS_ADDRESS` is empty, `SdBus` fails cleanly with `CohorsError.External`, never traps or segfaults).

## Proof Command

```bash
cd cohors && ../scripts/blood.sh check && ../scripts/blood.sh lint && ../scripts/blood.sh test libs/notify
```
Done when check, lint (0 findings), and all notify tests pass without popping any live toast.
