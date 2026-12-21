# Model routing policy

Rotate work across available providers within each band instead of draining one provider until it hits a rate limit.

## Live discovery

At session start, call `orchestrator_capabilities` once. Use the live `providerInstanceId`, `model`, and options — never hardcode adapter IDs.

## Role bands

| Band | Emoji | Used for | Model guidance |
|---|---|---|---|
| **Miles** | ⚔️ | General work executor | Fast, cheap models suffice |
| **Explorator** | 🔭 | Read-only reconnaissance, codebase survey | Same as miles |
| **Quaesitor** | ⚖️ | Independent read-only review | Different model family from author |
| **Provocator** | 🥊 | Adversarial stress-testing (high rigor) | Different family from author and quaesitor |
| **Dux / Praefectus** | 🦅 🛡️ | Coordination and orchestration | Frontier models for complex reasoning |

**Reasoning effort:** medium-high for most work; low/none for simple clear-scope tasks; higher for complex/critical tasks.

## Rotation rules

1. Before launching a thread or review, pick the **least-recently-used** usable provider in the target band.
2. Match reasoning effort to task complexity, not max by default.
3. Rotate at the task boundary. Never rotate mid-task without a *State of play* comment first.
4. Reviews must use a **different model family** from the author.

## Fallback quaesitor

When both routine quaesitor model families are ruled out (one authored the work, the other is unavailable), the praefectus model reviews.
