# Model routing policy

Models are resolved from **preferences** (what you want) against a
**capabilities snapshot** (what you have). This maps cleanly onto whatever
subscriptions each user has — preferences are portable matchers, not
hardcoded provider IDs.

## The flow

```
dux session                          tracker                    workflow sandbox
     │                                  │                              │
     │ 1. orchestrator_capabilities     │                              │
     │    (session tool)                │                              │
     │                                  │                              │
     │ 2. write snapshot                │                              │
     ├─────────────────────────────────►│ tracker/data/                │
     │    (JSON, format below)          │   capabilities.json          │
     │                                  │                              │
     │ 3. resolve-models                │                              │
     ├─────────────────────────────────►│ reads snapshot +             │
     │                                  │   config.json preferences    │
     │                                  │   → concrete models          │
     │                                  │                              │
     │ 4. start workflow with           │                              │
     │    models in payload             │                              │
     ├─────────────────────────────────────────────────────────────────►│
     │                                  │                              │ 5. agent()
     │                                  │                              │    passes model
```

The workflow sandbox cannot discover models itself — resolution always
happens outside and flows in via the payload. This matches the pattern in
`repo-task.ts` (`model` is a payload field).

## Capabilities snapshot format

`tracker/data/capabilities.json` (gitignored). The dux session writes it
after calling `orchestrator_capabilities`:

```json
{
  "savedAt": "2026-12-21T12:00:00Z",
  "models": [
    { "instanceId": "my-mistral-sub", "model": "mistral-5-0-flash" },
    { "instanceId": "my-mistral-sub", "model": "deepseek-v4-1-flash" },
    { "instanceId": "my-claude-sub", "model": "haiku-5-5" }
  ]
}
```

One entry per available model. `instanceId` is the provider instance slug,
`model` is the model name — both as `orchestrator_capabilities` reports them.
Refresh the snapshot when subscriptions or models change.

## Preferences format

`tracker/data/config.json` → `routing` (editable via the board's Settings
page). Three ordered lists of matchers:

| List | Roles | Purpose |
|---|---|---|
| `workers` | miles, explorator | Routine execution — optimize cost/speed |
| `reviewers` | quaesitor, provocator | Review — must differ from the author's model |
| `coordination` | dux, praefectus | Coordination — optimize intelligence |

Each matcher is a **case-insensitive substring** matched against
`"{instanceId}/{model}"`. First preference with an available match wins;
within one preference, snapshot order decides. Empty list = no override =
T3 Code default.

Example (a user with a Mistral subscription plus Claude fallback):

```json
{
  "routing": {
    "workers": ["mistral-5", "deepseek", "glm", "haiku"],
    "reviewers": ["deepseek", "glm", "mistral-5", "haiku"],
    "coordination": ["neon", "opus", "astra", "helium"]
  }
}
```

## Reviewer independence

Reviewers must use a **different model** than the author (praefectus).
Same provider instance is fine — independence comes from the model, not
the provider. The resolver enforces this by excluding the author's exact
`instanceId+model` when resolving reviewers. The provocator additionally
prefers a model distinct from the quaesitor's when one is available.

The workflow double-checks the payload and posts a warning comment if a
reviewer model is identical to the author's.

## Resolving

```bash
bun run tracker/src/cli.ts resolve-models
```

Outputs a JSON fragment to merge into the workflow payload:

```json
{
  "models": {
    "praefectus": { "instanceId": "antigravity", "model": "gemini-4-neon" },
    "quaesitor":  { "instanceId": "mistral-sub", "model": "deepseek-v4-1-flash" },
    "provocator": { "instanceId": "mistral-sub", "model": "glm-5-3-flash" }
  }
}
```

Warnings (unmatched preferences, independence fallbacks) go to stderr.
Roles that resolve to `null` are omitted — the workflow then uses the
T3 Code default for that role.

## Rotation rules

1. Refresh the capabilities snapshot when subscriptions change.
2. Match reasoning effort to task complexity via model `options` when the
   provider supports it.
3. Never rotate a model mid-task on a continuing thread — the runtime
   keeps how the thread started. Rotate at task boundaries only.
