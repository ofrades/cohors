export type TaskStatus =
  | "backlog"
  | "todo"
  | "in_progress"
  | "in_review"
  | "done"
  | "canceled";

export type TaskPriority = "urgent" | "high" | "medium" | "low" | "none";

export type CommentKind = "user" | "agent" | "system";

export interface FolderRow {
  id: string;
  name: string;
  parent_folder_id: string | null;
  created_at: string;
}

export interface ProjectRow {
  id: string;
  name: string;
  prefix: string;
  next_task_number: number;
  color: string;
  folder_id: string | null;
  linked_bb_project_id: string | null;
  created_at: string;
}

export interface TaskRow {
  id: string;
  project_id: string;
  number: number;
  title: string;
  description: string;
  status: TaskStatus;
  priority: TaskPriority;
  due_date: string | null;
  parent_task_id: string | null;
  position: number;
  created_at: string;
  updated_at: string;
}

export interface LabelRow {
  id: string;
  project_id: string;
  name: string;
  color: string;
}

export interface TaskLabelRow {
  task_id: string;
  label_id: string;
}

export interface CommentRow {
  id: string;
  task_id: string;
  kind: CommentKind;
  author_name: string;
  preset_name: string | null;
  thread_id: string | null;
  body: string;
  notified_count: number;
  created_at: string;
  /** When the live coordinator accepted this comment, if it did. */
  delivered_at: string | null;
  /** Coordinator thread the comment was delivered to. */
  delivered_to: string | null;
  /** Why a user comment is still with the tracker, e.g. "no coordinator handle". */
  delivery_note: string | null;
  /** Stable per-task sequence; null only on legacy rows awaiting backfill. */
  seq?: number | null;
}

export interface CommentCitation {
  /** UTF-16 offsets into the source body, for safe projection into a view. */
  start: number;
  end: number;
  seq: number;
}

/** A comment with a resolved sequence and derived citation fields. */
export interface TaskComment extends CommentRow {
  seq: number;
  citations: CommentCitation[];
}

/** An owner comment that the live coordinator has not received yet. */
export interface PendingComment {
  id: string;
  task_key: string;
  task_title: string;
  project: string;
  author_name: string;
  body: string;
  created_at: string;
  delivery_note: string | null;
}

/**
 * A hand-off notice the tracker could not send, kept until `coordinator
 * catch-up` delivers it. One row per failed notice; delivered at most once.
 */
export interface HandoffNoticeRow {
  id: string;
  task_id: string;
  /** What happened, e.g. `moved to in_review` or `reported "Outcome: blocked"`. */
  event: string;
  author_name: string;
  /** The exact message that was meant for the coordinator. */
  message: string;
  created_at: string;
  delivered_at: string | null;
  delivered_to: string | null;
  /** Why the notice is still with the tracker, e.g. "send failed: ...". */
  delivery_note: string | null;
}

/** A hand-off notice the coordinator has not received yet. */
export interface PendingHandoff {
  id: string;
  task_key: string;
  task_title: string;
  project: string;
  event: string;
  author_name: string;
  message: string;
  created_at: string;
  delivery_note: string | null;
}

export interface AttachmentRow {
  id: string;
  task_id: string | null;
  comment_id: string | null;
  file_name: string;
  mime: string;
  size_bytes: number;
  blob_path: string;
  is_image: 0 | 1;
  created_at: string;
}

export interface PresetRow {
  id: string;
  name: string;
  provider_id: string;
  model_id: string;
  reasoning_level: string;
  permission_mode: string;
  instructions: string;
  builtin: 0 | 1;
  created_at: string;
  environment_kind: string;
  base_branch: string | null;
  machine_id: string | null;
  service_tier: string | null;
}

export interface TaskThreadRow {
  id: string;
  task_id: string;
  thread_id: string;
  preset_name: string;
  title: string;
  live_status: string;
  attached_at: string;
  updated_at: string;
}

export interface TaskSummary {
  key: string;
  id: string;
  project: string;
  project_name: string;
  number: number;
  title: string;
  description: string;
  status: TaskStatus;
  priority: TaskPriority;
  due_date: string | null;
  parent_task_id: string | null;
  labels: string[];
  comment_count: number;
  attachment_count: number;
  rigor: "low" | "medium" | "high" | null;
  created_at: string;
  updated_at: string;
}

export interface ShowTask extends TaskSummary {
  comments: TaskComment[];
  attachments: AttachmentRow[];
  subtasks: TaskSummary[];
}

export interface ListFilters {
  project?: string;
  statuses?: TaskStatus[];
  priority?: TaskPriority;
  label?: string;
  search?: string;
  limit?: number;
  /** Ignore `limit` and return every match. */
  all?: boolean;
}

export const TASK_STATUSES: TaskStatus[] = [
  "backlog",
  "todo",
  "in_progress",
  "in_review",
  "done",
  "canceled",
];

export const TASK_PRIORITIES: TaskPriority[] = [
  "urgent",
  "high",
  "medium",
  "low",
  "none",
];

export const ACTIVE_STATUSES: TaskStatus[] = [
  "todo",
  "in_progress",
  "in_review",
];

export function isTaskStatus(value: string): value is TaskStatus {
  return (TASK_STATUSES as string[]).includes(value);
}

export function isTaskPriority(value: string): value is TaskPriority {
  return (TASK_PRIORITIES as string[]).includes(value);
}
