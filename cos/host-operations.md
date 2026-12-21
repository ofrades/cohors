# Host operations — quick reference

The dux 🦅 and praefecti 🛡️ run in **T3 Code**. For full details see [T3 Code docs](https://t3.codes/docs).

| Operation | How |
|---|---|
| Find live praefectus | `t3_thread_list` with `titleContains: "<PREFIX> praefectus"`, settled off |
| Launch praefectus | `t3_thread_launch` in repo's T3 project, own worktree |
| Send task to praefectus | `t3_thread_send`; `freshContext: true` at task boundary, `mode: "queue"` mid-task |
| Delegate ⚔️ miles | `delegate_task` with brief template from `roles/dux/SKILL.md` |
| Read ⚔️ miles result | `task_status(taskId)` after completion wake; never poll |
| Answer ⚔️ miles question | `task_status` shows `hasPendingQuestion`; answer via `t3_pending_request` |
| Rotate context | `t3_thread_send` with `freshContext: true` after boundary is on the task |
| Register dux | Tracker coordinator login, then catch-up |
| Settle thread | `t3_thread_organize(action: "settle")` when replaced or done |
| Prune worktree | `git -C <repo> worktree remove <path>` after merge |
| Cancel work | `task_cancel` for delegates; `t3_thread_interrupt` for praefectus threads |

## Boundaries

| Acts | 🦅 Dux | 🛡️ Praefectus | ⚔️ Miles |
|---|---|---|---|
| Creates tasks, sets `in_progress` | yes | own task | no |
| Merges, deploys, sets `done` | yes | no | no |
| Sets `in_review`, writes report | no | yes | no |
| Reads tracker, `kind=agent` comments | yes | yes | yes |
| Spawns ⚔️ milites | no | yes | no |
| Talks to the rex 👑 | yes | no | no |

## Fallbacks

- If `t3_thread_launch` is unavailable, do an authorized bounded unit in the current session and note it on the task; independent review still requires a separate session.
- If delegates are unavailable, the praefectus does the unit itself with shell and bounded reads, and says so in the report.
- If a provider rate-limits, shift to the next provider in the same band. Never silently downgrade a specialist task to a weak model without telling the rex.
