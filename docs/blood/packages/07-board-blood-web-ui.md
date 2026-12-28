# Package 07: `blood-web` Live Board & Rex Inbox UI (`libs/board_web`)

- **Wave:** 3
- **Depends on:** Packages `04` (`cohors_domain`) and `05` (`cohors_rex_inbox`, `cohors_dux`)
- **Can run in parallel with:** Package `06` (`libs/feedback`) — zero file overlap
- **Time limit:** 90 minutes

## Goal

Build the pure-Blood `blood-web` UI in `cohors/libs/board_web/` using `web.LiveSession` + `web.View<Msg>` + `blood-dom.min.js` (`connectLive` + `data-bw-theme`): plain functional Overview, Kanban Board, Task Detail Drawer (comments, `#N` jump, unread marker, status move, multipart attachment form), Rex Decision Inbox (`decision`, `merge_approval` with head SHA confirmation, `app_message` reply, `fyi` dismiss), Active `dux` Runs view, and Settings, in **light and dark** mode. **Plain semantic HTML/CSS only** — leave visual polish and layout creativity to the later designer model!

## Mandatory Pre-Reading (Read First!)

1. `~/.cache/checkouts-cohors/blood/skills/blood/SKILL.md` and `docs/guide/{language,traps}.md`
2. `spike/proof3_board_web/main.blood` (verified `blood-web` `0cad9e77` + `web.LiveSession` + `http.SseHub` + light/dark `data-bw-theme`!)
3. `docs/blood/PLAN.md` (§4.1 "`blood-web` Gaps & How Cohors Handles Them")
4. `cohors/libs/domain/` (Package `04`) and `cohors/libs/rex_inbox/` + `cohors/libs/dux/` (Package `05`)

## Safety Rules (Strict)

- **Zero hand-written application JS or TypeScript.** Only `blood-web`'s vendored `blood-dom.min.js` runtime (pinned to commit `0cad9e775519704e4b986a0b8c9a15ffa6078bd4`) + minimal semantic CSS (`prefers-color-scheme` + `[data-theme=dark|light]` tokens so a later designer can restyle CSS cleanly without rewriting Blood views!).
- **Zero-trap rendering:** never index slices with raw `[i]`; always use `get_view`.
- Touch **only** `cohors/libs/board_web/`.

## Files You May Create / Change

- `cohors/libs/board_web/package.blood` (`name: "cohors_board_web"`, deps: `cohors_core`, `cohors_domain`, `cohors_rex_inbox`, `cohors_dux`, `web` pinned `.Git { url: "https://github.com/anomalyco/blood-web.git", rev: "0cad9e775519704e4b986a0b8c9a15ffa6078bd4", path: "pkg/web" }`)
- `cohors/libs/board_web/assets/blood-dom.min.js` (copied verbatim from `blood-web@0cad9e77/js/blood-dom.min.js`)
- `cohors/libs/board_web/assets/base.css` (minimal light/dark CSS custom properties via `@media (prefers-color-scheme: dark)` + `[data-theme="dark"|"light"]`; plain legible structure only)
- `cohors/libs/board_web/state.blood` (`TabState`, `UiMsg`, `TabSession` wrapping `web.LiveSession<TabState, UiMsg>`, per-tab `sid` registry using `std.SecureMap` capped at 32 tabs with idle eviction)
- `cohors/libs/board_web/views.blood` (`draw_app`: Overview, Board columns, Rex Inbox queue + resolve form, Task detail drawer + comment form + `<form enctype="multipart/form-data">` attachment upload, Active `dux` runs, Settings & Projects)
- `cohors/libs/board_web/board_web_tests.blood`

## Exact Interface to Neighbours

Namespace `cohors_board_web`. Consumed by Package `08` (`cohors_server`):
- `pub struct BoardUiHub` (holds bounded `std.SecureMap<str, TabSession>` keyed by unguessable per-tab `sid` from `std.sys.Random`, max 32 sessions).
- `BoardUiHub.render_initial_page(mut hub, mut store, sid: str, route: str) -> str`:
  - Builds initial `TabState` snapshot from `bsqlite`, renders resumable SSR HTML via `LiveSession.init_view`, injects `<html data-bw-theme-init>`, `/assets/base.css`, `[data-bw-theme]` toggle button, and `<script type="module">import{connectLive,initClientOps}from'/assets/blood-dom.min.js';initClientOps();connectLive('/events?sid=$sid','/event?sid=$sid',document.getElementById('app'));</script>`.
- `BoardUiHub.initial_resume_frame(mut hub, sid: str) -> Option<(str, str)>` -> returns `(event_id, b64_bwop)` for initial SSE frame.
- `BoardUiHub.handle_event(mut hub, mut store, sid: str, slot: u32, kind: u8, value: str) -> Result<UiActionResult, cohors_core.CohorsError>`:
  - Applies UI navigation locally (tab switch, project filter, open drawer, mark task read in `bsqlite`) OR dispatches store mutations (`move_task`, `add_comment`, `resolve_inbox_item`, `create_task`, `save_config`) with `CallerContext { is_owner: true, thread_id: .None }`.
  - Returns affected per-tab `(sid, event_id, b64_bwop)` diff frames for `SseHub` to push!
- `BoardUiHub.broadcast_refresh(mut hub, mut store) -> Vec<(str, str, str)>`:
  - Called whenever CLI, MCP, feedback pull, or `dux` mutates `bsqlite` — recomputes each active tab's `LiveSession.commit` and returns `(sid, event_id, b64_bwop)` frames so every open browser updates live!

## Tests to Write (`board_web_tests.blood`)

- SSR output includes `data-bw-theme-init`, `data-bw-theme`, light/dark CSS tokens, Overview/Board/Inbox sections, and per-tab `sid` in `connectLive` URLs.
- `handle_event`: switching views, opening task drawer (marks unread `seq` in `bsqlite`), advancing status (enforces guards!), resolving an inbox item (returns `Conflict` on wrong head SHA!), all emit valid `BWOP` base64 frames (`magic == "BWOP"`).
- `broadcast_refresh`: external DB task creation emits a minimal `BWOP` diff to all active sessions.
- Session cap eviction: opening 33 tabs evicts oldest idle tab cleanly without growing unbounded.

## Proof Command

```bash
cd cohors && ../scripts/blood.sh check && ../scripts/blood.sh lint && ../scripts/blood.sh test libs/board_web
```
Done when check, lint (0 findings), and all `board_web` tests pass.
