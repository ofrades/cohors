# Preferences

Durable working style and rules. Keep this concise and current — update superseded rules in place instead of stacking contradictions.

This file is a template. Fork it and add your own preferences.

## Template entries

- **Existing tools first:** Map proposals onto what already exists before adding tools; prefer manual, inspectable structure over turnkey plugins unless the plugin clearly wins.
- **Single source of truth:** The tracker is the task tracker; this file is the single home for durable preferences.
- **Headless E2E always:** Browser E2E suites must default to `headless: true` so browser windows never pop open on the desktop (use `--headed` only when explicitly requested).
- **Lean context between agents:** Messages between roles carry only what the receiver needs to act: the task id, the decision or ask, and pointers (branch, commit, log path) instead of pasted reports or history.
- **Verify visually before every release:** Before any deploy, see screenshots of every UI change and approve. No deploy without that approval.
- **Roman titles:** Roles use Roman military hierarchy: rex 👑 (owner), dux 🦅 (coordinator), praefectus 🛡️ (orchestrator), ⚔️ miles (worker), ⚖️ quaesitor (reviewer), 🥊 provocator (challenger), 🔭 explorator (scout). Contract requires a falsifiable **done predicate** and a **rigor** level (`low | medium | high`) before work starts.
- **Spec artifact + decomposition + final verification:** The dux writes a **spec** as the first task comment before delegating. Large or ambiguous work is split into smaller keyed tasks. For `high` rigor tasks, the dux runs the done predicate itself against the real artifact before merging.
- **Explorator, file ownership, self-succession, structured artifacts:** File ownership: each miles has exclusive write access to assigned files. Self-succession: praefectus hands off to fresh successor at milestone boundaries via `State of play` comments. Structured artifacts: Spec (request), Contract+Plan (plan), State of play (progress) — all as durable task comments.
