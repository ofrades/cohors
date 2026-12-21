import {
  OVERVIEW_GROUPS,
  OVERVIEW_LABELS,
  type Overview,
} from "./overview";
import {
  type ShowTask,
  type TaskStatus,
  type TaskSummary,
} from "./types";

const BOARD_ORDER: TaskStatus[] = [
  "backlog",
  "todo",
  "in_progress",
  "in_review",
  "done",
  "canceled",
];

function truncate(value: string, width: number): string {
  const oneLine = value.replace(/\s+/g, " ").trim();
  if (oneLine.length <= width) return oneLine;
  return `${oneLine.slice(0, Math.max(0, width - 1))}…`;
}

function table(rows: string[][], headers: string[]): string {
  const widths = headers.map((header, index) =>
    Math.max(
      header.length,
      ...rows.map((row) => String(row[index] ?? "").length),
    ),
  );
  const line = (cells: string[]) =>
    cells
      .map((cell, index) => String(cell).padEnd(widths[index]!))
      .join("  ")
      .trimEnd();
  return [line(headers), line(widths.map((width) => "─".repeat(width))), ...rows.map(line)].join(
    "\n",
  );
}

export function formatList(tasks: TaskSummary[]): string {
  if (tasks.length === 0) return "No tasks.";
  return table(
    tasks.map((task) => [
      task.key,
      task.status,
      task.priority,
      truncate(task.title, 56),
      task.labels.join(", ") || "-",
      String(task.comment_count),
      task.updated_at.slice(0, 10),
    ]),
    ["KEY", "STATUS", "PRIORITY", "TITLE", "LABELS", "COMMENTS", "UPDATED"],
  );
}

export function formatShow(task: ShowTask): string {
  const lines: string[] = [];
  lines.push(`${task.key}  ${task.title}`);
  lines.push(
    `Status: ${task.status}   Priority: ${task.priority}   Project: ${task.project_name} (${task.project})`,
  );
  if (task.labels.length > 0) lines.push(`Labels: ${task.labels.join(", ")}`);
  if (task.due_date) lines.push(`Due: ${task.due_date}`);
  lines.push(`Updated: ${task.updated_at}`);
  lines.push("");
  lines.push("Description:");
  lines.push(task.description.trim() === "" ? "(empty)" : task.description.trim());
  if (task.subtasks.length > 0) {
    lines.push("");
    lines.push("Subtasks:");
    for (const subtask of task.subtasks) {
      lines.push(`  ${subtask.key}  ${subtask.status.padEnd(12)} ${subtask.title}`);
    }
  }
  if (task.comments.length > 0) {
    lines.push("");
    lines.push("Comments:");
    for (const comment of task.comments) {
      lines.push(
        `  #${comment.seq} [${comment.created_at.slice(0, 16).replace("T", " ")}] ${comment.author_name} (${comment.kind})`,
      );
      for (const line of comment.body.trim().split("\n")) lines.push(`    ${line}`);
    }
  }
  if (task.attachments.length > 0) {
    lines.push("");
    lines.push("Attachments:");
    for (const attachment of task.attachments) {
      lines.push(
        `  ${attachment.file_name}  ${Math.round(attachment.size_bytes / 1024)} KB  ${attachment.blob_path}`,
      );
    }
  }
  return lines.join("\n");
}

export function formatBoard(
  tasks: TaskSummary[],
  project: string,
  includeDone = false,
): string {
  const order = includeDone
    ? BOARD_ORDER
    : (["backlog", "todo", "in_progress", "in_review"] as TaskStatus[]);
  const lines: string[] = [`Board: ${project}`];
  for (const status of order) {
    const group = tasks.filter((task) => task.status === status);
    lines.push("");
    lines.push(`${status} (${group.length})`);
    if (group.length === 0) {
      lines.push("  -");
      continue;
    }
    for (const task of group) {
      lines.push(
        `  ${task.key.padEnd(9)} ${task.priority.padEnd(7)} ${truncate(task.title, 72)}`,
      );
    }
  }
  return lines.join("\n");
}

export function formatCounts(counts: {
  projects: Record<string, Record<TaskStatus, number>>;
  total: Record<TaskStatus, number>;
}): string {
  const rows = Object.entries(counts.projects).map(([prefix, statuses]) => [
    prefix,
    String(statuses.todo),
    String(statuses.in_progress),
    String(statuses.in_review),
    String(statuses.backlog),
    String(statuses.done),
    String(statuses.canceled),
  ]);
  rows.push([
    "TOTAL",
    String(counts.total.todo),
    String(counts.total.in_progress),
    String(counts.total.in_review),
    String(counts.total.backlog),
    String(counts.total.done),
    String(counts.total.canceled),
  ]);
  return table(rows, [
    "PROJECT",
    "TODO",
    "IN PROGRESS",
    "IN REVIEW",
    "BACKLOG",
    "DONE",
    "CANCELED",
  ]);
}

export function formatProjects(
  projects: {
    prefix: string;
    name: string;
    next_task_number: number;
  }[],
): string {
  return table(
    projects.map((project) => [
      project.prefix,
      project.name,
      String(project.next_task_number),
    ]),
    ["PREFIX", "NAME", "NEXT"],
  );
}

export function formatLabels(
  labels: { project_id: string; name: string; color: string }[],
  projectNames: Record<string, string>,
): string {
  return table(
    labels.map((label) => [
      projectNames[label.project_id] ?? label.project_id,
      label.name,
      label.color,
    ]),
    ["PROJECT", "LABEL", "COLOR"],
  );
}

/** Attention-ordered text view. Backlog is summarised unless `all` is set. */
export function formatOverview(overview: Overview, all = false): string {
  const out: string[] = [];
  for (const group of OVERVIEW_GROUPS) {
    const items = overview.groups[group];
    if (items.length === 0) continue;
    if (group === "backlog" && !all) {
      out.push(`${OVERVIEW_LABELS[group]} (${items.length}) — pass --all to list`);
      continue;
    }
    out.push(`${OVERVIEW_LABELS[group]} (${items.length})`);
    for (const item of items) {
      const key = item.task?.key ?? item.threads[0]?.source ?? "";
      const title = item.task?.title ?? item.threads[0]?.title ?? "";
      out.push(`  ${key.padEnd(8)} ${truncate(title, 60).padEnd(60)}  ${item.reason}`);
      if (group === "awaiting_coordinator" && item.comment) {
        out.push(
          `  ${"".padEnd(8)} “${truncate(item.comment.body, 96)}” — ${item.comment.author_name}`,
        );
      }
      if (group === "awaiting_coordinator" && item.handoff) {
        out.push(
          `  ${"".padEnd(8)} ${truncate(item.handoff.event, 70)} — ${item.handoff.author_name}`,
        );
      }
      if (group !== "up_next") {
        const link = item.threads.find((thread) => thread.link)?.link;
        if (link) out.push(`  ${"".padEnd(8)} ${link}`);
      }
    }
    out.push("");
  }
  if (!overview.threads_available) {
    out.push(`No live thread data (${overview.thread_errors.join("; ") || "unknown"}).`);
  } else if (overview.thread_errors.length) {
    out.push(`Some thread sources failed: ${overview.thread_errors.join("; ")}`);
  }
  return out.join("\n").trimEnd() || "Nothing needs you.";
}
