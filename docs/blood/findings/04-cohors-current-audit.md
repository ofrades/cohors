# 04 — Cohors Current-State Audit (HOM-39)

Scope: read-only audit of `/home/ofrades/.t3/worktrees/cohors-public/hom-39-blood-1194ffa0db00fd1a` and the five live systemd user units (`systemctl --user cat`). No repo source files were modified, no live services/ports were touched, and no secrets (`inbox.env`, `~/.config/home-tasks`) or real task text (`~/Work/scratch/cohors-public/tracker/data`) were read.

---

## 1. Codebase Inventory

Total tracked files across `tracker/`, `inbox/`, and `cos/`: **15,407 lines** (including 1 `.pyc` cache file in `cos/bin/__pycache__`).

### `tracker/` (CLI, SQLite-in-memory store, HTTP board, inbox collector, triage)

| Path | Lines | Responsibility |
| --- | ---: | --- |
| `tracker/bin/home-tasks` | 2 | Bun executable entrypoint importing `../src/cli.ts` (`tracker/bin/home-tasks:1-2`). |
| `tracker/package.json` | 13 | Package metadata (`home-tasks@0.1.0`), scripts `cli`, `serve`, `import-bb` (`tracker/package.json:1-13`). |
| `tracker/tsconfig.json` | 12 | TypeScript config. |
| `tracker/thread-sources.example.json` | 6 | Example T3 project list (`sources[].{label,path,prefix}`) for overview thread discovery (`tracker/thread-sources.example.json:1-6`). |
| `tracker/src/cli.ts` | 1,073 | Full CLI surface, strict flag validation (`ALLOWED_FLAGS`), status transition guards (`checkStatusGuard`), and `open`/`serve` launchers. |
| `tracker/src/data.ts` | 1,072 | `Store` backed by in-memory `bun:sqlite`, JSONL full-snapshot load/save (`tracker.jsonl`), file lock (`.lock`), ULID generator, CRUD, comments, handoffs, attachments. |
| `tracker/src/schema.ts` | 144 | SQLite DDL for 10 tables + indexes (`folders`, `projects`, `tasks`, `labels`, `task_labels`, `comments`, `attachments`, `task_threads`, `handoff_notices`, `presets`). |
| `tracker/src/types.ts` | 240 | TS row/summary/filter types, status/priority enums and validators. |
| `tracker/src/format.ts` | 229 | Human-readable text formatters (`formatList`, `formatShow`, `formatBoard`, `formatCounts`, `formatProjects`, `formatLabels`, `formatOverview`). |
| `tracker/src/serve.ts` | 350 | `Bun.serve` HTTP board server on `127.0.0.1`, REST API routes, same-origin check (`fromBoardPage`), 10s thread cache, 30s Cohors sidebar grouping loop, optional `tailscale serve`. |
| `tracker/src/board.html` | 1,498 | Single-file HTML/CSS/JS SPA served at `/` and `/index.html`; Overview/Roster + Kanban Board + Task Drawer + New Task/Projects/Settings modals. |
| `tracker/src/coordinator.ts` | 787 | Coordinator handle (`coordinator.json`), `acp-mcp-call` / `t3` CLI sender, owner comment & handoff envelopes, `postComment`, `notifyHandoff`, `catchUpPendingComments`. |
| `tracker/src/overview.ts` | 522 | Attention-ordered grouping (`waiting`, `awaiting_coordinator`, `running`, `up_next`, `backlog`), joins tasks with `t3 thread list --json` output, strips linker env vars. |
| `tracker/src/identity.ts` | 77 | Detects agent shells via env markers, prevents agents from posting `kind=user` comments (`HOME_TASKS_OWNER=1` escape hatch). |
| `tracker/src/config.ts` | 123 | Reads/writes `config.json` (rotation thresholds, `defaultBaseRef`, `boardRefreshSeconds`, `routing` per role). |
| `tracker/src/onboarding.ts` | 71 | Durable onboarding request queue (`onboarding-queue.json`) written by board retrigger button. |
| `tracker/src/routing.ts` | 157 | Transforms `config.json` routing into workflow payload `models` array shape (`buildWorkflowModels`) and `delegate_task` target shape (`buildDelegateTarget`). |
| `tracker/src/task-feed.ts` | 65 | Deterministic per-task comment sequence (`seq`) projection, `#N` citation parsing, `@coordinator` doorbell regex. |
| `tracker/src/cohors-group.ts` | 65 | Calls `t3_thread_list` + `t3_thread_group` via `acp-mcp-call` to move live `workflow:` threads into sidebar group `Cohors`. |
| `tracker/src/inbox.ts` | 888 | Collector client (`pullInbox`, `answerInboxTask`, `triageInboxTask`, `readInboxOriginal`, `inboxStatus`), 0600 local original store, expiry purge, daily quota tracking, single batch coordinator notice. |
| `tracker/src/triage.ts` | 651 | Input/output sanitization, PII rejection (email/phone), strict 5-key JSON validation, nonce-delimited prompt builder, no-tools `claude` (default) and `pi` adapters with NDJSON isolation proof. |
| `tracker/systemd/home-tasks-inbox.service` | 11 | Template oneshot unit running `home-tasks inbox pull --triage`. |
| `tracker/systemd/home-tasks-inbox.timer` | 11 | Template timer (every 10 min, 60s randomized delay, persistent). |
| `tracker/src/*.test.ts` (14 files) | 3,066 | Unit/integration tests: `cli-flags` (108), `cohors-group` (13), `config` (128), `coordinator` (737), `data` (141), `guards` (308), `identity` (69), `inbox` (541), `onboarding` (87), `overview` (276), `routing` (151), `serve` (34), `task-feed` (209), `triage` (264). |

### `inbox/` (Cloudflare Worker + D1 feedback inbox)

| Path | Lines | Responsibility |
| --- | ---: | --- |
| `inbox/src/worker.ts` | 247 | HTTP router (`/v1/health`, `/v1/messages`, `/v1/collector/*`), CORS gate, daily `scheduled` purge cron. |
| `inbox/src/db.ts` | 154 | D1 prepared statements: insert, device listing, uncollected listing, idempotent ack, answer (extends expiry), purge expired. |
| `inbox/src/rate-limit.ts` | 114 | D1 bucket rate limiter keyed by device-code hash, app, and daily-salted hashed IP. |
| `inbox/src/security.ts` | 297 | Constant-time SHA-256 bearer check, fail-closed env checks, strict origin allowlist, security headers, 16 KiB streaming JSON reader, message ID generation. |
| `inbox/src/validation.ts` | 215 | Strict key-set and field validators for new message, ack, answer, device code header extraction. |
| `inbox/src/types.ts` | 67 | Worker `Env`, D1 row, sender view, collector view, and input types. |
| `inbox/src/worker.test.ts` | 443 | Worker endpoint, auth, CORS, rate-limit, and retention tests. |
| `inbox/schema.sql` | 41 | D1 SQL schema (`messages`, `rate_limits`) and indexes. |
| `inbox/wrangler.toml` | 31 | Worker config, vars, D1 binding placeholder, cron `0 3 * * *`. |
| `inbox/scripts/dev-local.ts` | 101 | Local dev server script. |
| `inbox/README.md` | 103 | Deployment, env vars, privacy model, and endpoint docs. |
| `inbox/package.json`, `tsconfig.json`, `bun.lock` | 163 | Dependencies and scripts. |

### `cos/` (Operating model, role prompts, watcher, durable workflow)

| Path | Lines | Responsibility |
| --- | ---: | --- |
| `cos/workflows/dux.ts` | 1,276 | Durable T3 Code workflow (`dux`, version 26) implementing Gates 1–7, agent orchestration, verify lock, fast-forward rebase/push, cleanup, `onEnd` comment. |
| `cos/workflows/README.md` | 112 | Workflow pipeline summary, symlink install/reload steps, payload schema, env vars. |
| `cos/roles/dux/SKILL.md` | 258 | Dux coordinator playbook, onboarding interview, workflow launch/relay rules, miles/explorator/artifex brief templates. |
| `cos/roles/praefectus/SKILL.md` | 121 | Per-repo praefectus playbook, contract format, report format, workflow-mode rules, self-succession. |
| `cos/bin/cohors-watch` | 127 | External Python watchdog polling `t3 workflow list/show`, `t3 thread show`, verify flock, and failed `cohors-*` user units. |
| `cos/systemd/cohors-watch.service` | 7 | Oneshot systemd unit for `cohors-watch`. |
| `cos/systemd/cohors-watch.timer` | 9 | Timer firing 5 min after boot and 5 min after inactive. |
| `cos/systemd/cohors-tmp.conf` | 11 | `tmpfiles.d` rule expiring `/tmp` files after 2d while excluding `/tmp/cohors-verify.lock` etc. |
| `cos/operating-model.md` | 75 | Roman-hierarchy roles, structured artifacts, concurrency caps, rotation summary. |
| `cos/host-operations.md` | 34 | T3 tool quick-reference and role boundaries. |
| `cos/routing/policy.md` | 119 | Model onboarding & routing policy. |
| `cos/preferences.example.md` | 16 | Example owner preferences. |
| `cos/schedules/README.md` | 28 | Schedules documentation. |
| `cos/templates/repo-brief.md` | 16 | Repo brief template. |
| `cos/README.md` | 30 | `cos/` overview. |
| `cos/bin/__pycache__/cohors-watchcpython-314.pyc` | 59 | Python bytecode cache (not source). |

---

## 2. CLI Surface (`tracker/src/cli.ts`)

### Parsing & Strict-Flag Rules
- Parser: `parseArgs(Bun.argv.slice(2))` (`tracker/src/cli.ts:183-216`). Supports `--flag value`, `--flag=value`, and `--` end-of-flags separator.
- Boolean flags (never consume the next token): `json`, `open`, `all`, `help`, `check`, `force`, `triage` (`tracker/src/cli.ts:109`).
- Strict validation: `assertKnownFlags(commandKey, flags)` throws on any flag not listed in `ALLOWED_FLAGS[commandKey]` (`tracker/src/cli.ts:170-181`).
  - For `coordinator`, `inbox`, `onboarding`, `project`, `label`, `projects`, `labels`, validation runs against `${command} ${sub}` with default subs: `coordinator`/`inbox` → `status`; `onboarding` → `pending`; `project`/`label`/`projects`/`labels` → `list` (`tracker/src/cli.ts:328-346`).
  - `--help` / `-h` bypass `assertKnownFlags` (`tracker/src/cli.ts:346`).
- Exit codes: `0` on success; `1` on any thrown error, printing `error: <message>` to stderr (`tracker/src/cli.ts:1062-1065`).

### Complete Command Table

| Command / Subcommand | Aliases | Positional Args | Allowed Flags (`ALLOWED_FLAGS`) | Output (text / `--json`) | Ref |
| --- | --- | --- | --- | --- | --- |
| `help` | `--help`, `-h`, *(none)* | — | *(none checked)* | Usage string | `cli.ts:116,355-359` |
| `init` | — | — | *(none)* | `Tracker initialized at <dir>` | `cli.ts:117,361-369` |
| `list` | — | — | `--project`, `--status`, `--priority`, `--label`, `--search`, `--limit`, `--json` | Table (`KEY STATUS PRIORITY TITLE LABELS COMMENTS UPDATED`) or `No tasks.` / `TaskSummary[]` | `cli.ts:118,371-385`, `format.ts:43-57` |
| `overview` | — | — | `--project`, `--all`, `--json` | Attention-grouped text (backlog collapsed unless `--all`) / `Overview` JSON | `cli.ts:119,387-402`, `format.ts:187-229` |
| `show` | — | `<KEY>` (required) | `--json` | Header, Description, Subtasks, Comments (`#seq [YYYY-MM-DD HH:MM] author (kind)`), Attachments / `ShowTask` JSON | `cli.ts:120,404-410`, `format.ts:59-100` |
| `board` | — | — | `--project`, `--all` | Kanban columns (excludes `done`/`canceled` unless `--all`, limit 500) | `cli.ts:121,412-417`, `format.ts:102-125` |
| `counts` | — | — | `--json` | Per-project + `TOTAL` status count table / `{ projects, total }` | `cli.ts:122,419-423`, `format.ts:127-159` |
| `group-workflows` | — | — | *(none)* | *(Undocumented in `help()`)* JSON `GroupResult` from `cohors-group.ts` | `cli.ts:123,425-429` |
| `resolve-models` | — | — | *(none)* | Always JSON `{ models }`; warnings/empty notice on stderr | `cli.ts:124,430-449` |
| `onboarding pending` | `onboarding` | — | `--json` | `<scope> — requested <iso> via <source>` or `No pending onboarding requests.` / `OnboardingRequest[]` | `cli.ts:125,451-471` |
| `onboarding clear` | — | — | `--scope` | Confirmation string with remaining count | `cli.ts:126,472-480` |
| `create` | — | — | `--project`*, `--title`*, `--description`, `--description-file` (`-`=stdin), `--status`, `--priority`, `--due-date`, `--parent`, `--label` (csv), `--json` | `Created <KEY>: <title>` / `ShowTask` JSON | `cli.ts:127-138,484-511` |
| `update` | — | `<KEY>` (required) | `--status`, `--priority`, `--title`, `--description`, `--description-file`, `--due-date`, `--parent`, `--add-label` (csv), `--remove-label` (csv), `--force`, `--json` | `Updated <KEY>: status=<s> priority=<p>[ (coordinator ...)]` / `ShowTask` JSON | `cli.ts:139-151,513-607` |
| `comment` | — | `<KEY>` (required) | `--body`, `--body-file` (`-`=stdin), `--author`, `--kind` (`user\|agent\|system`), `--json` | `Comment added to <KEY>[ (delivered/awaiting/notified...)]` / `CommentRow` JSON | `cli.ts:152,609-640` |
| `coordinator status` | `coordinator` | — | `--check`, `--json` | Handle, optional live check, pending comment/handoff counts / `{ handle, error, live, pending_comments, pending_handoffs }` | `cli.ts:153,709-775` |
| `coordinator login` | — | `[ID]` fallback for `--thread` | `--thread`, `--host` (default `t3`), `--link`, `--title`, `--json` | Registration confirmation + awaiting hint / handle + pending counts JSON | `cli.ts:154,644-680` |
| `coordinator catch-up` | `catchup`, `flush` | — | `--json` | Delivered count + non-delivered lines / `CatchUpResult` JSON | `cli.ts:155-157,681-701` |
| `coordinator logout` | — | — | `--json` | `Coordinator logged out.` or `No coordinator registered.` / `{ removed }` | `cli.ts:158,702-708` |
| `inbox status` | `inbox` | — | `--json` | `Inbox tasks: N (triaged: X, untriaged: Y, pending triage: Z)` / `{ total, triaged, untriaged, needsTriage }` | `cli.ts:159,787-796` |
| `inbox show` | — | `<KEY>` (required) | `--json` | Metadata + fenced untrusted text + sent answer (or expired/missing note) / `{ taskKey, header, record, expired }` | `cli.ts:160,797-833` |
| `inbox pull` | — | — | `--triage`, `--json` | Summary counts + created/dedup/ackFailed/triaged/notice / `PullInboxResult` JSON | `cli.ts:161,834-870` |
| `inbox triage` | — | `<KEY>` or `--all` | `--all`, `--json` | `<KEY>: <status> (<detail>)` per line / result array JSON | `cli.ts:162,871-891` |
| `inbox answer` | — | `<KEY>` (required) | `--body`, `--body-file` (`-`=stdin), `--json` | `Answer sent for <KEY> (<id>) at <iso>.` / result JSON | `cli.ts:163,892-911` |
| `attach` | — | `<KEY>` (required) | `--file`*, `--json` | `Attached <file_name> to <KEY>` / `AttachmentRow` JSON | `cli.ts:164,916-929` |
| `project list` | `projects`, `project` | — | `--json` | Table (`PREFIX NAME NEXT`) / `ProjectRow[]` | `cli.ts:165-166,931-968` |
| `project create` | — | — | `--name`*, `--prefix`*, `--color`, `--json` | `Created project <PREFIX>: <name>` / `ProjectRow` JSON | `cli.ts:167,934-949` |
| `project delete` | — | `<PREFIX>` (or `--prefix`) | `--prefix`, `--json` | `Deleted project <PREFIX> (T tasks, A attachments)` / `{ prefix, tasks, attachments }` | `cli.ts:168,950-963` |
| `label list` | `labels`, `label` | — | `--project`, `--json` | Table (`PROJECT LABEL COLOR`) / `LabelRow[]` | `cli.ts:169-170,970-1004` |
| `label create` | — | — | `--project`*, `--name`*, `--color`, `--json` | `Created label <name> in <project>` / `LabelRow` JSON | `cli.ts:171,973-990` |
| `export` | — | — | *(none)* | Re-saves snapshot: `Exported <dataDir>/tracker.jsonl` | `cli.ts:172,1006-1010` |
| `serve` | — | — | `--port` (default `4680`), `--open`, `--tailscale` | Starts board HTTP server; prints URL(s) | `cli.ts:173,1012-1021` |
| `open` | — | `[KEY]` | `--port` (default `4680`) | Checks `/api/health`, spawns detached `serve` if down, runs `xdg-open`, prints URL | `cli.ts:174,1023-1055` |

### Exact `home-tasks list` Behavior (for Phase 1 spike)

- **Columns** (`tracker/src/format.ts:43-57`):
  `KEY  STATUS  PRIORITY  TITLE  LABELS  COMMENTS  UPDATED`
  - Header divider row uses U+2500 (`─`) matching column widths; columns padded left-aligned, joined by two spaces, trailing whitespace trimmed (`tracker/src/format.ts:27-41`).
  - `TITLE`: whitespace collapsed to single space, truncated to **56 chars** with `…` (`tracker/src/format.ts:21-25,49`).
  - `LABELS`: `task.labels.join(", ") || "-"` (`tracker/src/format.ts:50`).
  - `COMMENTS`: `String(task.comment_count)` (`tracker/src/format.ts:51`).
  - `UPDATED`: `task.updated_at.slice(0, 10)` (`YYYY-MM-DD`) (`tracker/src/format.ts:52`).
  - Empty result: `"No tasks."` (`tracker/src/format.ts:44`).
- **Sorting** (`tracker/src/data.ts:403-415`):
  1. `p.prefix` ASC (alphabetical)
  2. Status rank: `in_progress` (0), `in_review` (1), `todo` (2), `backlog` (3), `done` (4), `canceled`/other (5)
  3. `t.position` ASC
  4. `t.number` ASC
- **Filtering** (`tracker/src/data.ts:374-398`):
  - `--project`: case-insensitive exact prefix match (`upper(p.prefix) = upper(?)`).
  - `--status`: CSV list validated against `TASK_STATUSES`; SQL `IN (...)`.
  - `--priority`: exact validated match (`urgent|high|medium|low|none`).
  - `--label`: case-insensitive exact match via `EXISTS (... task_labels JOIN labels ...)`.
  - `--search`: SQL `LIKE %search%` on `t.title` or `t.description` (SQLite case-insensitive for ASCII).
- **Defaults & Limit** (`tracker/src/data.ts:399-401`):
  - No status filter by default (returns **all** statuses, including `done` and `canceled`).
  - Default limit: **`100`**, clamped to `[1, 500]` (note: `help()` text at `cli.ts:277` prints `--limit 50` as an example, while actual code default is `100`).
  - `--all` is **not** an allowed flag for `list` (`cli.ts:114`).
- **`--json` shape** (`tracker/src/types.ts:171-189`, `data.ts:352-371`): array of `TaskSummary`:
  `{ key, id, project, project_name, number, title, description, status, priority, due_date, parent_task_id, labels, comment_count, attachment_count, rigor, created_at, updated_at }`.

### Callers of `home-tasks` / `tracker/src/cli.ts` in This Repo

| Caller | Exact Command Invoked | Ref |
| --- | --- | --- |
| `cos/workflows/dux.ts` (`postTaskComment`) | `bun run <cliPath> show <taskKey> --json` | `cos/workflows/dux.ts:193` |
| `cos/workflows/dux.ts` (`postTaskComment`) | `bun run <cliPath> comment <taskKey> --body <body> --author <author> --kind agent` | `cos/workflows/dux.ts:198-201` |
| `cos/workflows/dux.ts` (`setStatus`) | `bun run <cliPath> update <taskKey> --status <status>` | `cos/workflows/dux.ts:429` |
| `cos/workflows/dux.ts` (praefectus prompt) | `bun run <cliPath> comment <taskKey> --body "..." --author "praefectus 🛡️" --kind agent` | `cos/workflows/dux.ts:464` |
| `cos/workflows/dux.ts` (praefectus resume prompt) | `bun run <cliPath> show <taskKey>` | `cos/workflows/dux.ts:883` |
| `cos/roles/dux/SKILL.md` | `bun run tracker/src/cli.ts onboarding pending`, `onboarding clear [--scope <role>]`, `resolve-models`, `create --project HOM --label rsi` | `cos/roles/dux/SKILL.md:14,86,133` |
| `cos/routing/policy.md` | `home-tasks onboarding pending`, `bun run tracker/src/cli.ts resolve-models` | `cos/routing/policy.md:47,85` |
| `tracker/systemd/home-tasks-inbox.service` | `%h/.local/bin/home-tasks inbox pull --triage` | `tracker/systemd/home-tasks-inbox.service:10` |
| Live `home-tasks.service` | `%h/Work/scratch/cohors-public/tracker/bin/home-tasks serve --port 4680` | `systemctl --user cat home-tasks.service` |
| `tracker/src/coordinator.ts` (envelopes) | Embeds hint `Read it: home-tasks show <KEY>` / `Read the report: home-tasks show <KEY>` | `tracker/src/coordinator.ts:383,558` |
| `tracker/src/inbox.ts` (descriptions/comments) | Embeds hint `home-tasks inbox show <KEY>` | `tracker/src/inbox.ts:398,862` |

*(Note: `cos/bin/cohors-watch` does **not** invoke `home-tasks`; it reads `tracker/data/coordinator.json` directly at `cos/bin/cohors-watch:111`.)*

---

## 3. Board HTTP Server & Web UI

### Server Binding, Caching, Background Loops & Security (`tracker/src/serve.ts`)

- **Binding**: `Bun.serve({ hostname: "127.0.0.1", port: options.port })` (`tracker/src/serve.ts:163-165`). Default port `4680` (`tracker/src/cli.ts:991`). Optional `tailscale serve --bg <port>` (`tracker/src/serve.ts:127-141`).
- **Static assets**: Only `board.html` is read into memory at startup and served at `/` and `/index.html` (`tracker/src/serve.ts:19,169-174`). No CSS/JS/blob static routes exist.
- **SSE / WebSockets**: None. UI polls `GET /api/board` via `setInterval` using `config.boardRefreshSeconds` (default `30s`), paused while a task drawer is open (`tracker/src/board.html:1414-1417,1476-1492`).
- **Server-side caching**: `t3 thread list` results are cached in-memory for `THREAD_TTL_MS = 10_000` (10s) (`tracker/src/serve.ts:62-72`).
- **Sidebar grouping loop**: `groupWorkflowThreads()` runs at server startup and every `30_000` ms (`tracker/src/serve.ts:154-161`).
- **CORS / Auth**: No CORS headers emitted (`Access-Control-*` absent). No authentication tokens. Protection is loopback binding plus `fromBoardPage(request)` (checks `Origin` header host matches `Host` or `X-Forwarded-Host`, `tracker/src/serve.ts:28-41`).
- **Security gap / inconsistency**:
  - `fromBoardPage` IS enforced on: `PUT /api/config`, `POST /api/onboarding/retrigger`, `POST /api/task/:key/comment`.
  - `fromBoardPage` is **NOT** enforced on: `POST /api/projects`, `DELETE /api/projects/:prefix`, `POST /api/tasks`, `POST /api/task/:key/status`.
  - `POST /api/task/:key/status` also **bypasses `checkStatusGuard` and does NOT call `notifyStatusHandoff`** (`tracker/src/serve.ts:310-316`).
- **Error handling**: Any unhandled exception returns HTTP `400` `{ error: message }` (`tracker/src/serve.ts:320-325`).

### HTTP Routes (`tracker/src/serve.ts:169-319`)

| Method | Path | Query / Body | Response | `fromBoardPage`? |
| --- | --- | --- | --- | --- |
| `GET` | `/` or `/index.html` | — | `200 text/html` (`board.html`) | No |
| `GET` | `/api/health` | — | `200 { ok: true, service: "home-tasks" }` | No |
| `GET` | `/api/config` | — | `200 CohorsConfig` | No |
| `PUT` | `/api/config` | Partial `CohorsConfig` JSON | `200` merged `CohorsConfig` | **Yes** (`403`) |
| `GET` | `/api/capabilities` | — | `200 CapabilitiesSnapshot` (or `{ providers: [], savedAt: null }` if missing/invalid) | No |
| `POST` | `/api/onboarding/retrigger` | `{ role?: ModelRole }` | `200 { ok, queued, delivered, pending, note? }` (`400` on unknown role) | **Yes** (`403`) |
| `GET` | `/api/board` | `?project=PREFIX\|all` | `200 { projects, project, tasks, counts, project_counts, total, overview, generated_at }` | No |
| `POST` | `/api/projects` | `{ name, prefix, color? }` | `201 ProjectRow` | No |
| `DELETE` | `/api/projects/:prefix` | Path param `:prefix` | `200 { prefix, tasks, attachments }` | No |
| `POST` | `/api/tasks` | `{ project, title, description?, priority? }` (status forced `"backlog"`) | `201 ShowTask` | No |
| `GET` | `/api/task/:key` | Path param `:key` | `200 ShowTask` | No |
| `POST` | `/api/task/:key/comment` | `{ body, author? }` (forces `kind: "user"`, notifies coordinator) | `201 CommentRow` | **Yes** (`403`) |
| `POST` | `/api/task/:key/status` | `{ status }` (no guard, no handoff notice) | `200 ShowTask` | No |

### Human Actions Available in Board UI (`tracker/src/board.html`)

- Switch view: Overview (Roster + Posts) vs Kanban Board (`board.html:1447-1452`); filter by project tab (`board.html:689-695`); toggle Show/Hide Done (`board.html:1454-1459`) and Show/Hide Backlog (`board.html:873-878`).
- Create task modal (`POST /api/tasks`, status locked to `backlog`, `board.html:475-513,1125-1148`).
- Manage projects modal: create (`POST /api/projects`) and delete with `confirm()` (`DELETE /api/projects/:prefix`, `board.html:515-553,1173-1215`).
- Task drawer (`GET /api/task/:key`): change status dropdown (`POST /api/task/:key/status`), post owner comment (`POST /api/task/:key/comment`), jump to cited `#N` comment, track unread seq in `localStorage` (`board.html:995-1091`).
- Settings modal (`GET /api/config`, `GET /api/capabilities`): edit rotation thresholds, `defaultBaseRef`, `boardRefreshSeconds`, per-role provider/model/options dropdowns, reviewer-independence warning banner, save (`PUT /api/config`), retrigger onboarding globally or per role (`POST /api/onboarding/retrigger`, `board.html:555-613,1232-1421`).

---

## 4. Data Model, `tracker.jsonl`, Guards & Invariants

### Storage Format & Important Architectural Fact

- **`tracker.jsonl` is NOT an append-only event log.** It is a **full-snapshot dump** of 10 SQLite tables overwritten atomically (`writeFileSync` to `tracker.jsonl.<pid>.tmp` → `renameSync` over `tracker.jsonl`) on every mutation (`tracker/src/data.ts:169-193`).
- On load, `Store.load` creates an in-memory `bun:sqlite` DB, runs **`PRAGMA foreign_keys = OFF`** (`tracker/src/data.ts:276`), executes `SCHEMA`, and inserts every JSONL row matching `row.type` (`tracker/src/data.ts:116-135`).
- `saveRows` serializes tables in fixed order (`TABLES` at `tracker/src/data.ts:41-52`), sorted deterministically per table (`compareRows`, `tracker/src/data.ts:137-167`).
- Optional `null` columns are stripped on write to avoid bloating diffs: `delivered_at`, `delivered_to`, `delivery_note`, `seq` on `comments`; `delivered_at`, `delivered_to`, `delivery_note` on `handoff_notices` (`tracker/src/data.ts:58-60,176-184`).
- Default data directory: `process.env.HOME_TASKS_DATA ?? <tracker>/data` (`tracker/src/data.ts:62-64`).

### Sidecar Files in `<dataDir>/`

| File | Writer | Purpose |
| --- | --- | --- |
| `tracker.jsonl` | `data.ts:66-68,187-192` | Full snapshot of all 10 tables. |
| `.lock` | `data.ts:195-225` | Exclusive lockfile (`O_CREAT\|O_EXCL`) containing PID; stale after 30s; timeout after 10s (50ms sleep poll). |
| `blobs/<ulid>/<safeName>` | `data.ts:1013-1021` | Copied attachment bytes. |
| `coordinator.json` | `coordinator.ts:81-83,157-161` | Registered coordinator handle `{ host, thread_id, link, title, registered_at, updated_at }`. |
| `config.json` | `config.ts:65-93` | Runtime config & per-role `routing`. |
| `capabilities.json` | `serve.ts:189-196` | Saved `orchestrator_capabilities` snapshot (written externally by dux). |
| `onboarding-queue.json` | `onboarding.ts:25-69` | Debounced durable onboarding requests (`{ scope, requestedAt, source }[]`). |
| `inbox/<msg_id>.json` | `inbox.ts:127-159` | Mode `0600` (dir `0700`) local inbox originals + sent answers (excluded from `tracker.jsonl`). |
| `inbox/triage-quota.json` | `inbox.ts:138-184` | Mode `0600` `{ date, count }` UTC daily triage counter. |

### `tracker.jsonl` Record Types & Schema (`tracker/src/schema.ts:5-144`, `data.ts:41-52`)

Every line is JSON with `{ "type": "<record_type>", ...columns }`:

| `type` | SQLite Table | Columns & Constraints |
| --- | --- | --- |
| `folder` | `folders` | `id` PK, `name`, `parent_folder_id`, `created_at`. |
| `project` | `projects` | `id` PK, `name`, `prefix` UNIQUE uppercase `^[A-Z][A-Z0-9]{0,9}$` (`data.ts:500`), `next_task_number` >= 1 (default 1), `color`, `folder_id`, `linked_bb_project_id` (`proj_*`), `created_at`. |
| `task` | `tasks` | `id` PK, `project_id`, `number` >= 1 (`UNIQUE(project_id,number)`), `title`, `description` (default `''`), `status` (`backlog\|todo\|in_progress\|in_review\|done\|canceled`), `priority` (`urgent\|high\|medium\|low\|none`), `due_date` (`YYYY-MM-DD` or null), `parent_task_id` (`<> id`), `position` REAL, `created_at`, `updated_at`. Key = `<PREFIX>-<number>`. |
| `label` | `labels` | `id` PK, `project_id`, `name` (`UNIQUE(project_id,name)` NOCASE), `color`. |
| `task_label` | `task_labels` | `task_id`, `label_id` composite PK. |
| `comment` | `comments` | `id` PK, `task_id`, `kind` (`user\|agent\|system`), `author_name`, `preset_name`, `thread_id` (`thr_*`), `body`, `notified_count` >= 0, `created_at`, `delivered_at`?, `delivered_to`?, `delivery_note`?, `seq`? (unique per task when non-null). |
| `attachment` | `attachments` | `id` PK, `task_id` XOR `comment_id`, `file_name`, `mime`, `size_bytes` >= 0, `blob_path`, `is_image` (`0\|1`), `created_at`. |
| `preset` | `presets` | `id` PK, `name` UNIQUE, `provider_id`, `model_id`, `reasoning_level`, `permission_mode`, `instructions`, `builtin` (`0\|1`), `created_at`, `environment_kind` (`project-default\|new-worktree`), `base_branch`, `machine_id`, `service_tier`. *(Legacy bb schema; unused by CLI/board.)* |
| `task_thread` | `task_threads` | `id` PK, `task_id`, `thread_id` (`thr_*`), `preset_name`, `title`, `live_status` (`starting\|working\|idle\|completed\|failed`), `attached_at`, `updated_at`. *(Legacy bb schema; unused by CLI/board.)* |
| `handoff_notice` | `handoff_notices` | `id` PK, `task_id`, `event`, `author_name`, `message`, `created_at`, `delivered_at`?, `delivered_to`?, `delivery_note`?. |

**Absent record types**: There are **no** dedicated record types for `verdicts`, `approvals`, or `releases`. Rigor is parsed dynamically from the latest comment matching `%Spec:%` or `%Contract:%` via `/\brigor[:\s]+(low|medium|high)\b/i` (`tracker/src/data.ts:337-350`). Special labels used as workflow signals: `needs-rex` (`overview.ts:43`), `awaits-release` (`overview.ts:49`), `inbox`, `triaged`, `untriaged` (`inbox.ts:471,690,881-885`).

### IDs, Timestamps & Guards

- **IDs**: 26-char Crockford Base32 ULID (`10` timestamp chars + `16` random bytes mod 32; `tracker/src/data.ts:74-85`). Task keys are monotonic per project via `projects.next_task_number` (`tracker/src/data.ts:643-652`).
- **Timestamps**: `new Date().toISOString()` UTC (`tracker/src/data.ts:87-89`).
- **Comment sequence (`seq`)**: Monotonic per task; `addComment` backfills legacy null `seq` values inside the same transaction (`tracker/src/data.ts:782-841`; `task-feed.ts:8-48`). Throws on non-integer or duplicate `seq`.
- **CLI status guards** (`checkStatusGuard`, `tracker/src/cli.ts:46-107`):
  - `in_progress`: requires an existing comment matching `/(?:^|\n)\s*Spec:/i`. Bypassable with `--force` (logs `[guard bypass]` system comment, `cli.ts:569-576`).
  - `in_review`: requires an existing comment matching `/(?:^|\n)\s*Contract:/i`. Bypassable with `--force`.
  - `done`: **never** bypassable with `--force` (`cli.ts:539-541`). Allowed only if `isOwner` (`agentContext() === null`, which includes `HOME_TASKS_OWNER=1`) OR `T3CODE_THREAD_ID`/`CODEX_THREAD_ID`/`OPENCODE_SESSION_ID` equals registered `coordinator.json` `thread_id`.
- **Closed-task rules**: **None** in `Store` or CLI — `done`/`canceled` tasks can still be updated, commented on, or transitioned back without restriction. In `overview.ts:154-156,315-316`, closed tasks and their pending handoffs are hidden from attention groups.
- **Identity guard** (`tracker/src/identity.ts:12-76`): Agent shell detected by `AI_AGENT`, `T3CODE_THREAD_ID`, `CLAUDECODE`, `CODEX_THREAD_ID`, `CODEX_SANDBOX`, `OPENCODE`, `OPENCODE_SESSION_ID`. Refuses `--kind user`; defaults to `kind=agent` (vs `user` in human terminal).
- **Duplicate checks**: `projects.prefix` unique (case-insensitive), `labels.(project_id, name)` unique, `tasks.(project_id, number)` unique, `onboarding-queue.json` debounces by `scope`. Inbox deduplicates by scanning `label="inbox"` task descriptions for matching `Inbox-ID:` (`inbox.ts:403-412`). No duplicate-title check on normal task creation.

---

## 5. App Message Inbox Pipeline (`inbox/` + `tracker/src/inbox.ts` + `triage.ts`)

### Worker Endpoints & Auth (`inbox/src/worker.ts:62-246`)

| Method | Path | Auth | Limits / Notes |
| --- | --- | --- | --- |
| `GET` | `/v1/health` | None | Returns `{ ok: true }`; bypasses CORS (`worker.ts:63-65`). |
| `OPTIONS` | `*` | CORS | `204` preflight (`worker.ts:72-77`). |
| `POST` | `/v1/messages` | Public (requires `ALLOWED_APPS` + `RATE_LIMIT_SALT`) | Strict JSON schema, 16 KiB streaming cap (`security.ts:3,210-264`), `201 { id, status: "new", created_at, expires_at }`. |
| `GET` | `/v1/messages` | `X-Device-Code` or `Authorization: Device <code>` (query params refused `400`) | Returns sender's non-expired messages + answers (`LIMIT 50`, `db.ts:44-61`). |
| `GET` | `/v1/collector/messages?limit=50` | `Authorization: Bearer <COLLECTOR_TOKEN>` | Uncollected (`status = 'new'`), non-expired, oldest first (`limit` clamped 1..100, `worker.ts:36-44`, `db.ts:63-80`). |
| `POST` | `/v1/collector/messages/:id/ack` | Bearer | Idempotent; optional `{ task_key }`; never regresses `answered` (`db.ts:82-105`). |
| `POST` | `/v1/collector/messages/:id/answer` | Bearer | `{ text }` (1–4000 chars); extends `expires_at` to `>= answered_at + ANSWER_RETENTION_DAYS` (`db.ts:107-128`). |
| `POST` | `/v1/collector/purge` | Bearer | Deletes expired `messages` and `rate_limits`; also runs via cron `0 3 * * *` (`worker.ts:219-222,243-245`, `wrangler.toml:30-31`). |

### D1 Schema (`inbox/schema.sql:7-41`)
- `messages`: `id` PK (`msg_<9-char base36 ms>_<20 hex>`), `app` (1–32 chars), `device_code_hash` (SHA-256 hex), `text`, `page`, `app_version`, `language`, `reply_email` (nullable), `status` (`new|collected|answered`), `created_at`, `collected_at`, `task_key`, `answer_text`, `answered_at`, `expires_at`.
- `rate_limits`: `bucket_key` PK, `count`, `expires_at` (epoch seconds).

### Env Vars & Secrets (names only — no values read)
- **Worker vars/secrets** (`inbox/wrangler.toml:12-23`, `inbox/src/types.ts:5-13`): `DB` (D1 binding), `COLLECTOR_TOKEN` (secret, >=32 chars, fails closed `503`), `RATE_LIMIT_SALT` (secret, >=32 chars, fails closed `503`), `ALLOWED_APPS` (csv, fails closed `503`), `ALLOWED_ORIGINS` (exact browser origins, no wildcards; empty refuses browser `Origin` with `403`), `RETENTION_DAYS` (default `90`), `ANSWER_RETENTION_DAYS` (default `30`).
- **Collector env** (`tracker/src/inbox.ts:304-335`, `triage.ts:635-651`, `inbox/README.md:33-43`): `INBOX_URL` (HTTPS or loopback HTTP), `INBOX_COLLECTOR_TOKEN` (>=32 chars), `INBOX_APP_MAP` (JSON `{app: PREFIX}`), `INBOX_TRIAGE_ADAPTER` (`claude` default | `pi` | `none`), `INBOX_TRIAGE_MODEL` (default `claude-haiku-5-5`), `INBOX_TRIAGE_PROVIDER` (for `pi`), `INBOX_TRIAGE_MAX_PER_PULL` (default `5`), `INBOX_TRIAGE_MAX_PER_DAY` (default `20`).

### Rate Limits (`inbox/src/rate-limit.ts:68-114`)
- `POST /v1/messages`: per device-code hash `5/10m`, `20/24h`; per app `100/10m`, `500/24h`; per daily-salted IP hash `60/10m`.
- `GET /v1/messages`: per device-code hash `60/10m`; per daily-salted IP hash `300/10m`.
- Returns `429` with `Retry-After` seconds (`worker.ts:102-107,145-150`).

### Tesouro / Mohshoo Payload Shapes
- **Nothing in `inbox/` or `tracker/` is Tesouro- or Mohshoo-specific.** Both apps use the generic payload validated by `validateNewMessage` (`inbox/src/validation.ts:71-161`):
  `{ app, text (1–4000), page (1–200), app_version (1–64), language (BCP-47, 2–32), reply_email (optional <=254), device_code ([A-Za-z0-9_-]{32,128}) }`. Unknown keys are rejected (`400`).
- Across the entire repo, only `cos/workflows/dux.ts:260` mentions Mohshoo (pre-push hook comment) and `cos/workflows/dux.ts:280` mentions `tesourofieis` (generated-file rebuild rule on rebase).

### Local Collector, Dedup & No-Tools Triage Flow (`tracker/src/inbox.ts`, `triage.ts`)
- **No cursor file**: server returns `status = 'new'` messages oldest-first (up to 20 pages × 50 msgs, `inbox.ts:624-631`).
- **Strict 3-phase ordering per message** (`inbox.ts:660-733`):
  1. Write full original (with sanitized control chars, raw `page`, `reply_email_present` boolean) atomically to `<dataDir>/inbox/<id>.json` (`0600`).
  2. Under `.lock`, scan `label="inbox"` tasks for matching `Inbox-ID:`. If absent, create `backlog`/`none` task labelled `inbox` with metadata-only description (`Page` query/fragment stripped, `Reply-Email: yes|no`, pointer to `home-tasks inbox show <KEY>`).
  3. `POST /v1/collector/messages/<id>/ack` with `{ task_key }`.
- **Expiry purge**: every pull deletes local originals where `expires_at <= now` and stale `.tmp` files >1h old (`inbox.ts:218-246`).
- **No-tools triage** (`inbox.ts:736-750`, `triage.ts:251-651`):
  - Quota enforced by `<dataDir>/inbox/triage-quota.json` (`0600`, UTC day), bounded by `min(maxPerPull, maxPerDay - count)`.
  - Default `claude` adapter (`claude-haiku-5-5`, 45s timeout, empty temp cwd, minimal env, stdin prompt) runs with `--tools "" --strict-mcp-config --mcp-config '{"mcpServers":{}}' --no-session-persistence --setting-sources "" --permission-mode manual --output-format stream-json --verbose`.
  - Runtime assertion (`extractClaudeNoToolsText`, `triage.ts:305-397`) aborts unless `system/init` reports `tools: []` and `mcp_servers: []`, zero tool/server_tool events, and zero spawned subagents.
  - Strict output parser (`parseTriageOutput`, `triage.ts:138-249`) requires raw JSON (`<=4096` bytes, no fences) with exact keys `{ kind, page, summary, urgency, possible_duplicate_key }`, rejecting control/bidi chars, emails, and phone numbers. Drops non-existent duplicate keys.
  - On pass: updates title to `[inbox] <kind>: <summary>` (neutralizes `@coordinator`, dangerous schemes, markdown links), adds `triaged` label, posts `system` comment (`author: "inbox-triage"`). On failure: adds `untriaged` label + reason comment; no fallback provider.
- **Batch wake**: if `created.length > 0`, sends **one** `notifyHandoff()` containing only count, task keys, and triage deferral count (`inbox.ts:754-764`).

---

## 6. Workflows (`cos/workflows/dux.ts` & `cos/`)

### Runtime & T3 Code Dependencies
- Installed as symlink `~/.t3/workflows/dux.ts -> <repo>/cos/workflows/dux.ts` (`cos/workflows/README.md:33-42`).
- Declares `workflow("dux", { version: 26, payload: DuxPayload, returns: DuxResult, concurrency: 4, asks: { merge, decision }, onEnd })` (`cos/workflows/dux.ts:593-623`).
- Depends on T3 Code global runtime **`T3`**: `{ workflow, agent, ask, step, within, title, stop, store }` (`dux.ts:9`), plus Effect globals **`Effect`**, **`Schema`**, **`Option`** (`dux.ts:69,206,741`).
- Also requires Node built-ins `node:child_process`, `node:fs`, `node:os`, `node:path`, `node:util` inside the workflow sandbox (`dux.ts:1-5`).
- Agents launched by `dux.ts` are instructed to call T3 MCP tools: `t3_thread_group` (sidebar group `Cohors`, `dux.ts:434`) and `t3_submit_output` (structured return JSON, `dux.ts:483,507,545,582`).
- External watchdog `cos/bin/cohors-watch` polls `t3 workflow list --json`, `t3 workflow show <runId> --json`, `t3 thread show <threadId> --json`, `/tmp/cohors-verify.lock`, and failed `cohors-*` systemd units (`cos/bin/cohors-watch:28-96`), alerting `coordinator.json`'s `thread_id` via `t3 thread send` after 2 consecutive observations (`cohors-watch:106-119`).

### `ask("decision")` & `ask("merge")` and Timeouts

| Primitive | Name / Step | Choices / Limit | Timeout | Behavior | Ref |
| --- | --- | --- | --- | --- | --- |
| `ask` | `"decision"` | `["resume", "cancel"]` | `"2 days"` | Triggered when praefectus reports `blocked`/`needs decision`; posts `@coordinator` comment first. `resume` continues same thread; `cancel`/timeout stops run. | `dux.ts:858-892` |
| `ask` | `"merge"` | `["merge", "hold"]` | `"2 days"` | Only when `payload.mergeApproval === "ask"` (default is `"auto"`). Posts `in_review` status first. `hold`/timeout stops run (`Rex held; no merge performed.`). | `dux.ts:1166-1216` |
| `within` | `"praefecti"` | `limit: 4` | — | Caps concurrent praefectus executions across runs. | `dux.ts:779-783,799-815` |
| `agent.try` | `explorator` | optional | `"1 hour"` | Read-only research; failure never blocks run. | `dux.ts:690-698` |
| `agent` / `agent.try` | `praefectus`, `-fallback`, `-retry`, `-resume` | 1 fallback on quota match | `"4 hours"` | Fresh worktree from local `baseRef`; fallback uses fresh thread/worktree. | `dux.ts:750-827,879-886` |
| `agent` | `praefectus-fix`, `praefectus-review-fix`, `praefectus-small-fix`, `praefectus-challenge-fix` | 1 round each | `"2 hours"` | Continues same praefectus thread. | `dux.ts:915-924,1036-1046,1137-1146` |
| `agent` | `quaesitor`, `quaesitor-recheck` | medium+high rigor; optional fallback | `"2 hours"` | Fresh worktree at `report.head`. | `dux.ts:986-1024,1068-1072` |
| `agent` | `provocator` | high rigor only | `"2 hours"` | Fresh worktree at `report.head`. | `dux.ts:1100-1114` |
| `execFileAsync` | `runVerifyCommand` (`flock -o /tmp/cohors-verify.lock`) | serialized globally | `3h` | 20 MiB buffer; tail 2000 chars kept. | `dux.ts:210-226` |
| `execFileAsync` | `git` | — | `45m` default | Rebase/push hooks; cleanup uses `60s`/`120s`. | `dux.ts:262-269,393-424` |

### Tracker Integration from `dux.ts`
- Resolves CLI path as `process.env.TRACKER_CLI_PATH ?? join(workspaceRoot, "tracker", "src", "cli.ts")` (`dux.ts:58-60`).
- Posts comments idempotently by running `show <KEY> --json` and checking exact trimmed body equality before running `comment <KEY> --body ... --author ... --kind agent` (`dux.ts:184-203`).
- Updates status via `update <KEY> --status in_review` (`dux.ts:428-430,1190,1264`). Never sets `in_progress` or `done`.
- Also uses T3 workflow KV store `store.entry("praefectus-thread/<project>", ...)` for thread-rotation tracking (`dux.ts:72-80,736-850`).

### Why `dux.ts` Can or Cannot Move to Blood
- **Cannot move directly as-is**: `dux.ts` is tightly coupled to T3 Code's durable Effect-based workflow runtime (`T3.{workflow,agent,ask,step,within,title,stop,store}`, `Effect`, `Schema`, `Option`), T3-managed worktree agent spawning, `t3_submit_output` structured returns, `t3 workflow signal` human approval gates (`ask("decision")`, `ask("merge")`), `t3_thread_group` sidebar grouping, and T3's `onEnd` replay model.
- **What can decouple cleanly**: its **tracker I/O layer** is only three CLI commands (`show <KEY> --json`, `comment <KEY> --body ... --author ... --kind agent`, `update <KEY> --status in_review`), wrapped in `postTaskComment` (`dux.ts:184-203`) and `setStatus` (`dux.ts:428-430`). Pointing those two functions at a Blood-backed CLI/adapter lets `dux.ts` keep running in T3 Code while the tracker backend moves to Blood.

---

## 7. Live Systemd User Setup (read-only)

Output captured via `systemctl --user cat home-tasks.service home-tasks-inbox.timer home-tasks-inbox.service cohors-watch.timer cohors-watch.service` (no `EnvironmentFile` contents read):

| Unit | File / Symlink Target | Type | Schedule / Restart | `ExecStart` & Key Paths | `TimeoutStartSec` / Env |
| --- | --- | --- | --- | --- | --- |
| `home-tasks.service` | `~/.config/systemd/user/home-tasks.service` | `simple` | `Restart=on-failure`, `RestartSec=3`, `WantedBy=default.target` | `%h/Work/scratch/cohors-public/tracker/bin/home-tasks serve --port 4680` | `PATH=/home/ofrades/.local/share/mise/shims:/usr/local/bin:/usr/bin:/bin` *(no `WorkingDirectory` set)* |
| `home-tasks-inbox.timer` | `~/.config/systemd/user/home-tasks-inbox.timer` | Timer | `OnBootSec=2min`, `OnUnitActiveSec=10min`, `RandomizedDelaySec=60s`, `Persistent=true` | Triggers `home-tasks-inbox.service` | `WantedBy=timers.target` |
| `home-tasks-inbox.service` | `~/.config/systemd/user/home-tasks-inbox.service` | `oneshot` | After `network-online.target` | `%h/.local/bin/home-tasks inbox pull --triage` | `TimeoutStartSec=120`; `PATH=%h/.local/bin:%h/.local/share/mise/shims:/usr/local/bin:/usr/bin:/bin`; `EnvironmentFile=%h/.config/home-tasks/inbox.env` *(not read)* |
| `cohors-watch.timer` | symlink → `~/Work/scratch/cohors-public/cos/systemd/cohors-watch.timer` | Timer | `OnBootSec=5min`, `OnUnitInactiveSec=5min` | Triggers `cohors-watch.service` | `WantedBy=timers.target` |
| `cohors-watch.service` | symlink → `~/Work/scratch/cohors-public/cos/systemd/cohors-watch.service` | `oneshot` | — | `%h/Work/scratch/cohors-public/cos/bin/cohors-watch` | `TimeoutStartSec=5min` |

*(No `WorkingDirectory=` is configured in any of the five units. Note that `home-tasks.service` points at `%h/Work/scratch/cohors-public`, not this worktree, and `home-tasks-inbox.service` invokes `%h/.local/bin/home-tasks`.)*
