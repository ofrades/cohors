# 🦅 Cohors — Coordination System

How to run every repo as one campaign with one dux 🦅. Roman titles, artifact-driven coordination, workflow-enforced gates.

- `operating-model.md`: the parts and the flow. Start here.
- `roles/dux/SKILL.md`: the dux role, settings, and brief templates.
- `roles/praefectus/SKILL.md`: the per-repo praefectus 🛡️ role.
- `workflows/dux.ts`: the durable workflow enforcing the pipeline as code.
- `preferences.md`: rex-wide memory and working style (template — fork and customize).
- `routing/policy.md`: model routing bands and rotation guidelines.
- `templates/`: repo brief and spec templates.

## Hierarchy

| Role | Emoji | Latin | Commands |
|---|---|---|---|
| Rex | 👑 | King | The owner — you |
| Dux | 🦅 | Leader, general | One per campaign, routes across all repos |
| Praefectus | 🛡️ | Prefect | One per repo, reports to the dux |
| Miles | ⚔️ | Soldier | Does the work, via `delegate_task` |
| Quaesitor | ⚖️ | Examiner | Independent review, different model family |
| Provocator | 🥊 | Challenger | Adversarial pass on high-rigor tasks |
| Explorator | 🔭 | Scout | Read-only reconnaissance |
| Artifex | 🎨 | Craftsman | UI/creative work: design, polish, UX copy |

## Starting

Open the workspace in T3 Code. To coordinate, ask the session to act as dux: it reads `roles/dux/SKILL.md`. The dux delegates each keyed task to the repo's praefectus (`roles/praefectus/SKILL.md`); the praefectus fans out ⚔️ milites via `delegate_task`, and only a summary or a decision comes back up.

For enforced pipeline execution, use the durable workflow: `cos/workflows/dux.ts`.
