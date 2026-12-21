# Model routing policy

Model selections are **concrete per-role choices** — provider instance,
model, and provider options (e.g. reasoning effort). They start **empty**
and are filled by the **dux onboarding interview**, not by hand-edited
matchers or free text.

## The flow

```
first dux session (or retrigger)          tracker                 consumers
        │                                   │                         │
        │ 1. orchestrator_capabilities      │                         │
        │    (live providers + models       │                         │
        │     + option descriptors)         │                         │
        │                                   │                         │
        │ 2. save snapshot as-is            │                         │
        ├──────────────────────────────────►│ tracker/data/           │
        │                                   │   capabilities.json     │
        │                                   │   (drives Settings      │
        │                                   │    dropdowns)           │
        │                                   │                         │
        │ 3. recommend per role             │                         │
        │    (intelligence vs cost),        │                         │
        │    rex agrees or dictates         │                         │
        │                                   │                         │
        │ 4. write concrete selections      │                         │
        ├──────────────────────────────────►│ config.json → routing   │
        │                                   │                         │
        │                                   │ 5a. resolve-models ─────┼──► workflow
        │                                   │     payload fragment    │    (dux.ts
        │                                   │                         │     agent model=)
        │                                   │                         │
        │                                   │ 5b. praefectus reads ───┼──► delegate_task
        │                                   │     role entry          │    target:
        │                                   │                         │    providerInstanceId,
        │                                   │                         │    model, options
```

## Onboarding

Runs at first dux session when `config.json` → `routing` is empty, and
retriggered on rex request — in chat, or from the board's Settings page
(global or per role). Board retrigger buttons write a **durable request**
to `tracker/data/onboarding-queue.json` (the board server cannot send
thread messages reliably); the dux checks the queue at session start /
catch-up via `home-tasks onboarding pending` and clears it with
`onboarding clear` after the interview. A coordinator-thread nudge is
sent best-effort on top.

1. **Discover**: call `orchestrator_capabilities`, save `providers` as-is
   to `tracker/data/capabilities.json` (with `savedAt`). The snapshot keeps
   real option descriptors — that is what the Settings dropdowns render.
2. **Recommend**: per role, propose provider + model + options from what
   the snapshot offers. Heuristic — intelligence vs cost:
   - `miles`, `explorator`: cheapest capable; routine execution.
   - `quaesitor`, `provocator`: capable reviewers; **different model from
     the praefectus** (same provider is fine).
   - `dux`, `praefectus`: strongest available; coordination and judgment.
   - `artifex`: strong creative/UI models; design work needs taste, not
     the cheapest tier.
3. **Agree**: the rex approves or dictates changes conversationally.
4. **Write**: save to `config.json` → `routing`:

```json
{
  "routing": {
    "praefectus": {
      "instanceId": "antigravity",
      "model": "gemini-4-neon",
      "options": { "effort": "high" }
    }
  }
}
```

Option ids and valid values come from the snapshot's option descriptors —
never invent them. A role without an entry uses the T3 Code default.

## Consumers

**Workflow payload** (dux → praefectus/quaesitor/provocator):

```bash
bun run tracker/src/cli.ts resolve-models
```

Prints the `{"models": {...}}` fragment to merge into the payload. Options
are converted from config's Record shape to the workflow's array shape
(`[{id, value}]`). Warnings go to stderr — notably reviewer independence.

**delegate_task** (praefectus → miles/explorator/artifex): the praefectus
reads the role's entry from `config.json` and passes
`target: { providerInstanceId, model, options }` (Record shape, per the
delegate_task schema).

## Reviewer independence

Quaesitor and provocator must not share the author's (praefectus) exact
`instanceId`+`model`. Same provider is fine — independence comes from the
model. Enforced as a warning at three levels: onboarding recommendations,
the Settings UI (inline warning), and `resolve-models` stderr. The workflow
also double-checks the payload and posts a warning comment.

## Settings page

The board's Settings page renders per-role dropdowns populated from the
capabilities snapshot: provider → model → that model's options. Changes
save to `config.json`. Empty state prompts for onboarding; retrigger
buttons (global + per role) notify the coordinator thread.

## Rotation rules

1. Refresh the capabilities snapshot when subscriptions or catalogs change
   (`orchestrator_capabilities` with `refresh: true`).
2. Never change a model mid-task on a continuing thread — the runtime
   keeps how the thread started. Rotate at task boundaries only.
3. Re-onboard a role when its model leaves the catalog or the rex wants
   different trade-offs.
