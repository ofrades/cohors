# Package 01: Pinned Blood 0.0.25 Toolchain, Workspace & Core Types

- **Depends on:** None (Wave 1 — runs first)
- **Can run in parallel with:** None (establishes the workspace root and shared core types)
- **Time limit:** 45 minutes

## Goal

Set up a reproducible, pinned Blood `0.0.25` toolchain installer (SHA-256 verified, isolated in `.toolchain/blood-0.0.25/` — never touching `~/.blood/bin`), create the Blood workspace under `cohors/`, and define all shared domain types, enums, error types, and formatting primitives in `cohors/libs/core/`.

## Mandatory Pre-Reading (Read First!)

You have seen nothing else about Blood or Cohors. Read these exact files before editing:
1. `/home/ofrades/.cache/checkouts-cohors/blood/skills/blood/SKILL.md`
2. `/home/ofrades/.cache/checkouts-cohors/blood/docs/guide/language.md`
3. `/home/ofrades/.cache/checkouts-cohors/blood/docs/guide/packages.md`
4. `/home/ofrades/.cache/checkouts-cohors/blood/docs/guide/traps.md`
5. `docs/blood/PLAN.md` and `spike/tracker.blood` (verified Blood `0.0.25` idioms)
6. `tracker/src/types.ts` (exact Cohors domain types & valid enum strings)

## Safety Rules (Strict)

- Never modify `~/.blood/bin` (host has `0.0.19`). Install `0.0.25` strictly inside repo `.toolchain/blood-0.0.25/`.
- Never touch live services, port 4680, `~/Work/scratch/cohors-public/tracker/data`, `~/.config/home-tasks`, or `inbox.env`.
- Never commit real task text or binary build artifacts.

## Files You May Create / Change

- `scripts/install-toolchain.sh` (create)
- `scripts/blood.sh` (create — thin wrapper invoking `.toolchain/blood-0.0.25/blood` with `BLOOD_TOOLCHAIN=local`)
- `cohors/workspace.blood` (create)
- `cohors/libs/core/package.blood` (create)
- `cohors/libs/core/types.blood` (create)
- `cohors/libs/core/errors.blood` (create)
- `cohors/libs/core/text.blood` (create — UTF-16 length, title truncation, ASCII case-fold, ULID helpers)
- `cohors/libs/core/core_tests.blood` (create)
- `.gitignore` (append `cohors/build/`, `cohors/.blood-db/` only if missing)

Do **not** create or edit files under `cohors/libs/{sqlite,store,domain,rex_inbox,notify,app_inbox,server}` or `cohors/cmd/` — those belong to later packages.

## Exact Interface to Neighbours

### 1. Toolchain & Wrapper (`scripts/`)
- `scripts/install-toolchain.sh`: downloads `https://github.com/anomalyco/blood/releases/download/v0.0.25/blood-0.0.25-linux-x86_64.tar.gz` (and supports `linux-arm64`), verifies exact SHA-256 (`0c5e90877eda2a174500dbe02f37b35b0c5e771a7e60919b3eb42cb517fd7e84` for `linux-x86_64`, `68a0dd09f4386ee8a39c4120857e015fc94afa1830ca98341bb7a0fb294b2249` for `linux-arm64`), unpacks atomically into `.toolchain/blood-0.0.25/` with bundled `std-store`, idempotent if `.sha256` stamp matches.
- `scripts/blood.sh`: invokes `"$ROOT/.toolchain/blood-0.0.25/blood" "$@"` with `BLOOD_TOOLCHAIN=local` (failing with a clear hint to run `scripts/install-toolchain.sh` if missing).

### 2. Workspace (`cohors/workspace.blood`)
```blood
Workspace {
    toolchain: "0.0.25"
    members: ["libs/*"]
}
```
*(Later packages will add `"cmd/*"` or new members via `libs/*` wildcard cleanly without conflicting edits — `libs/*` automatically picks up every library package!)*

### 3. Shared Core Package (`cohors/libs/core/`, `name: "cohors_core"`, `caps: []`)
Namespace `cohors_core`. Pure library (`caps: []`, zero FFI, zero I/O). Must export:
- Enums with `@derive(Copy, Eq, Show)` + `parse(s: str) -> Option<T>` + `as_str(self) -> str`:
  - `TaskStatus`: `Backlog`, `Todo`, `InProgress`, `InReview`, `Done`, `Canceled` (`"backlog"`, `"todo"`, `"in_progress"`, `"in_review"`, `"done"`, `"canceled"`)
  - `TaskPriority`: `Urgent`, `High`, `Medium`, `Low`, `None` (`"urgent"`, `"high"`, `"medium"`, `"low"`, `"none"`)
  - `CommentKind`: `User`, `Agent`, `System` (`"user"`, `"agent"`, `"system"`)
  - `Rigor`: `Low`, `Medium`, `High`
  - `InboxItemKind`: `Decision`, `MergeApproval`, `AppMessage`, `Fyi` (`"decision"`, `"merge_approval"`, `"app_message"`, `"fyi"`)
  - `InboxItemState`: `Open`, `Resolved`, `Expired`, `Superseded`
- Row / DTO structs with `@derive(std.Json, Eq, Show)` matching `tracker/src/types.ts` field names 1:1:
  - `FolderRow`, `ProjectRow`, `TaskRow`, `LabelRow`, `TaskLabelRow`, `CommentRow`, `CommentCitation`, `TaskComment`, `AttachmentRow`, `PresetRow`, `TaskThreadRow`, `HandoffNoticeRow`, `TaskSummary`, `ShowTask`, `ListFilters`, `InboxItemRow`
- Shared error enum `@derive(Eq, Show) pub enum CohorsError`:
  - `NotFound { entity: str, key: str }`
  - `InvalidInput { message: str }`
  - `GuardDenied { reason: str }`
  - `Conflict { message: str }`
  - `Storage { message: str }`
  - `External { message: str }`
- Text & key utilities (`cohors_core`):
  - `parse_task_key(key: str) -> Option<(str, u64)>` (matches `^[A-Za-z][A-Za-z0-9]{0,9}-(\d+)$`, returns uppercase prefix + number >= 1)
  - `utf16_len(s: str) -> u64`
  - `truncate_title(value: str, width: u64) -> str` (exact JS `\s+` collapse + 56 UTF-16 unit truncation with `…`)
  - `ascii_eq_ignore_case(a: str, b: str) -> bool`
  - `cmp_ascii_nocase(a: str, b: str) -> Ordering`
  - `status_rank(status: TaskStatus) -> u64` (`InProgress=0, InReview=1, Todo=2, Backlog=3, Done=4, Canceled=5`)

## Tests to Write (`cohors/libs/core/core_tests.blood`)

- Round-trip `parse` / `as_str` for every variant of `TaskStatus`, `TaskPriority`, `CommentKind`, `InboxItemKind`, `InboxItemState`.
- `parse_task_key`: valid (`"HOM-39"`, `"hom-1"`, `"A9-42"`), invalid (`""`, `"1-2"`, `"TOOLONGPREFIX-1"`, `"HOM-0"`, `"HOM-abc"`).
- `utf16_len` and `truncate_title`: ASCII, Portuguese accents (`"Ação"`), whitespace collapse (`\t\n`), 56-unit boundary, emoji surrogate pair (`> 0xFFFF`).
- `@derive(std.Json)` encode/decode round-trip for `TaskSummary` and `InboxItemRow` using invented data only.

## Proof Command

```bash
bash scripts/install-toolchain.sh && \
  (cd cohors && ../scripts/blood.sh check && ../scripts/blood.sh lint && ../scripts/blood.sh test)
```
Done when exit code is `0` with 0 check errors, 0 lint findings, and all tests passing.
