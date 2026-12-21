# Schedules

Reusable recurring checks for the dux 🦅. These are prompt templates — configure the actual schedules in your automation tool.

## Morning brief

Weekdays. Run the tracker overview and reply with at most 12 lines:

1. What finished or changed since the last brief.
2. What is waiting on the rex 👑 today, with links.
3. What is stalled or blocked, and on whom.
4. One environment improvement worth making.

## Dux sweep

Every 2 hours during working hours. Wake the dux only when the tracker overview lists a thread under *Waiting on you* or *Ready for review* and the dux is idle. The dux handles those items per *When a praefectus reports* in `../roles/dux/SKILL.md`.

## Weekly review

End of week. One pass over:

- *Stalled* items and tasks in `in_review` older than a week
- Stale branches and open worktrees
- Praefectus and dux context rotation: settle old threads, launch fresh ones
- Pending hand-off notices
- Repeated blockers that belong in a lint rule, standard, test or memory line

Return one rex decision per item, not a status dump.
