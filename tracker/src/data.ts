import { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, extname, join } from "node:path";

import { SCHEMA } from "./schema";
import { projectComments } from "./task-feed";
import {
  ACTIVE_STATUSES,
  isTaskPriority,
  isTaskStatus,
  TASK_PRIORITIES,
  TASK_STATUSES,
  type AttachmentRow,
  type CommentKind,
  type CommentRow,
  type HandoffNoticeRow,
  type LabelRow,
  type ListFilters,
  type PendingComment,
  type PendingHandoff,
  type ProjectRow,
  type ShowTask,
  type TaskPriority,
  type TaskRow,
  type TaskStatus,
  type TaskSummary,
} from "./types";

const TABLES = [
  ["folder", "folders"],
  ["project", "projects"],
  ["task", "tasks"],
  ["label", "labels"],
  ["task_label", "task_labels"],
  ["comment", "comments"],
  ["attachment", "attachments"],
  ["preset", "presets"],
  ["task_thread", "task_threads"],
  ["handoff_notice", "handoff_notices"],
] as const;

const DEFAULT_DATA_DIR = join(import.meta.dir, "..", "data");
const TASK_KEY = /^([A-Za-z][A-Za-z0-9]{0,9})-(\d+)$/;
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
// Optional columns are omitted while null so existing rows keep their
// committed shape; tracker.jsonl has over a thousand comment rows.
const OPTIONAL_DELIVERY_COLUMNS = ["delivered_at", "delivered_to", "delivery_note"];
const OPTIONAL_COMMENT_COLUMNS = [...OPTIONAL_DELIVERY_COLUMNS, "seq"];

export function getDataDir(): string {
  return process.env.HOME_TASKS_DATA ?? DEFAULT_DATA_DIR;
}

export function trackerFile(dir = getDataDir()): string {
  return join(dir, "tracker.jsonl");
}

export function blobsDir(dir = getDataDir()): string {
  return join(dir, "blobs");
}

export function ulid(): string {
  let time = Date.now();
  let encoded = "";
  for (let i = 0; i < 10; i += 1) {
    encoded = CROCKFORD[time % 32] + encoded;
    time = Math.floor(time / 32);
  }
  const bytes = randomBytes(16);
  let random = "";
  for (let i = 0; i < 16; i += 1) random += CROCKFORD[bytes[i]! % 32];
  return encoded + random;
}

export function nowIso(): string {
  return new Date().toISOString();
}

function readJsonl(dir: string): Record<string, unknown>[] {
  const file = trackerFile(dir);
  if (!existsSync(file)) return [];
  const rows: Record<string, unknown>[] = [];
  const lines = readFileSync(file, "utf8").split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!.trim();
    if (line === "") continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (error) {
      throw new Error(
        `tracker.jsonl:${i + 1}: invalid JSON (${(error as Error).message})`,
      );
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(`tracker.jsonl:${i + 1}: expected an object`);
    }
    const row = parsed as Record<string, unknown>;
    if (typeof row.type !== "string") {
      throw new Error(`tracker.jsonl:${i + 1}: missing record type`);
    }
    rows.push(row);
  }
  return rows;
}

function insertRows(db: Database, rows: Record<string, unknown>[]): void {
  for (const [type, table] of TABLES) {
    const group = rows.filter((row) => row.type === type);
    if (group.length === 0) continue;
    const columns = (
      db.query(`PRAGMA table_info(${table})`).all() as { name: string }[]
    ).map((column) => column.name);
    const statement = db.prepare(
      `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns
        .map(() => "?")
        .join(", ")})`,
    );
    for (const row of group) {
      statement.run(...columns.map((column) => (row[column] ?? null) as never));
    }
  }
}

function compareRows(table: string, a: any, b: any): number {
  const text = (left: unknown, right: unknown) =>
    String(left ?? "").localeCompare(String(right ?? ""));
  switch (table) {
    case "tasks":
      return text(a.project_id, b.project_id) || Number(a.number) - Number(b.number);
    case "comments":
      return (
        text(a.task_id, b.task_id) ||
        text(a.created_at, b.created_at) ||
        text(a.id, b.id)
      );
    case "task_labels":
      return text(a.task_id, b.task_id) || text(a.label_id, b.label_id);
    case "labels":
      return text(a.project_id, b.project_id) || text(a.name, b.name);
    case "projects":
      return text(a.prefix, b.prefix);
    case "presets":
      return text(a.name, b.name);
    case "task_threads":
      return text(a.task_id, b.task_id) || text(a.thread_id, b.thread_id);
    case "handoff_notices":
      return (
        text(a.task_id, b.task_id) ||
        text(a.created_at, b.created_at) ||
        text(a.id, b.id)
      );
    default:
      return text(a.id, b.id);
  }
}

function saveRows(db: Database, dir: string): void {
  mkdirSync(dir, { recursive: true });
  const lines: string[] = [];
  for (const [type, table] of TABLES) {
    const rows = db.query(`SELECT * FROM ${table}`).all() as any[];
    rows.sort((a, b) => compareRows(table, a, b));
    for (const row of rows) {
      const stored = { ...row };
      const optional =
        table === "comments"
          ? OPTIONAL_COMMENT_COLUMNS
          : table === "handoff_notices"
            ? OPTIONAL_DELIVERY_COLUMNS
            : null;
      for (const column of optional ?? []) {
        if (stored[column] === null) delete stored[column];
      }
      lines.push(JSON.stringify({ type, ...stored }));
    }
  }
  const file = trackerFile(dir);
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, `${lines.join("\n")}\n`);
  renameSync(temporary, file);
}

export function withWriteLock<T>(dir: string, callback: () => T): T {
  mkdirSync(dir, { recursive: true });
  const lock = join(dir, ".lock");
  const started = Date.now();
  for (;;) {
    try {
      const fd = openSync(lock, "wx");
      writeFileSync(fd, String(process.pid));
      closeSync(fd);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      try {
        if (Date.now() - statSync(lock).mtimeMs > 30_000) {
          unlinkSync(lock);
          continue;
        }
      } catch {
        // The lock disappeared between the open and the stat.
      }
      if (Date.now() - started > 10_000) {
        throw new Error(`tracker is locked by another process (${lock})`);
      }
      Bun.sleepSync(50);
    }
  }
  try {
    return callback();
  } finally {
    try {
      unlinkSync(lock);
    } catch {
      // already gone
    }
  }
}

function guessMime(file: string): string {
  switch (extname(file).toLowerCase()) {
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".gif":
      return "image/gif";
    case ".webp":
      return "image/webp";
    case ".svg":
      return "image/svg+xml";
    case ".pdf":
      return "application/pdf";
    case ".json":
      return "application/json";
    case ".md":
    case ".txt":
      return "text/plain";
    default:
      return "application/octet-stream";
  }
}

function isImageMime(mime: string): boolean {
  return mime.startsWith("image/");
}

export interface CreateTaskInput {
  project: string;
  title: string;
  description?: string;
  status?: TaskStatus;
  priority?: TaskPriority;
  dueDate?: string | null;
  parent?: string | null;
  labels?: string[];
}

export interface UpdateTaskInput {
  status?: TaskStatus;
  priority?: TaskPriority;
  title?: string;
  description?: string;
  dueDate?: string | null;
  parent?: string | null;
  addLabels?: string[];
  removeLabels?: string[];
}

export class Store {
  constructor(
    public readonly db: Database,
    public readonly dir: string,
  ) {}

  static load(dir = getDataDir()): Store {
    const db = new Database(":memory:");
    db.exec("PRAGMA foreign_keys = OFF");
    db.exec(SCHEMA);
    insertRows(db, readJsonl(dir));
    return new Store(db, dir);
  }

  save(): void {
    saveRows(this.db, this.dir);
  }

  projects(): ProjectRow[] {
    return this.db
      .query("SELECT * FROM projects ORDER BY prefix")
      .all() as ProjectRow[];
  }

  projectByPrefix(prefix: string): ProjectRow | null {
    return (this.db
      .query("SELECT * FROM projects WHERE upper(prefix) = upper(?)")
      .get(prefix) as ProjectRow | null) ?? null;
  }

  labels(projectId?: string): LabelRow[] {
    if (projectId) {
      return this.db
        .query("SELECT * FROM labels WHERE project_id = ? ORDER BY name")
        .all(projectId) as LabelRow[];
    }
    return this.db.query("SELECT * FROM labels ORDER BY name").all() as LabelRow[];
  }

  taskByKey(key: string): (TaskRow & { prefix: string; project_name: string }) | null {
    const match = TASK_KEY.exec(key.trim());
    if (!match) return null;
    return (
      (this.db
        .query(
          `SELECT t.*, p.prefix, p.name AS project_name
             FROM tasks t
             JOIN projects p ON p.id = t.project_id
            WHERE upper(p.prefix) = upper(?) AND t.number = ?`,
        )
        .get(match[1]!, Number(match[2])) as
        | (TaskRow & { prefix: string; project_name: string })
        | null) ?? null
    );
  }

  taskSummary(row: any): TaskSummary {
    const labels = (
      this.db
        .query(
          `SELECT l.name
             FROM task_labels tl
             JOIN labels l ON l.id = tl.label_id
            WHERE tl.task_id = ?
            ORDER BY l.name`,
        )
        .all(row.id) as { name: string }[]
    ).map((label) => label.name);
    const comments = this.db
      .query("SELECT count(*) AS n FROM comments WHERE task_id = ?")
      .get(row.id) as { n: number } | null;
    const attachments = this.db
      .query("SELECT count(*) AS n FROM attachments WHERE task_id = ?")
      .get(row.id) as { n: number } | null;
    // Extract rigor from the most recent Spec: or Contract: comment.
    // Order by seq (per-task monotonic sequence) for deterministic results
    // even when comments share the same created_at timestamp.
    // SQLite sorts NULLs last in DESC order, so legacy rows without seq
    // are correctly deprioritized.
    const rigorRow = this.db
      .query(
        `SELECT body FROM comments
          WHERE task_id = ? AND (body LIKE '%Spec:%' OR body LIKE '%Contract:%')
          ORDER BY seq DESC, created_at DESC LIMIT 1`,
      )
      .get(row.id) as { body: string } | null;
    const rigorMatch = rigorRow
      ? /\brigor[:\s]+(low|medium|high)\b/i.exec(rigorRow.body)
      : null;
    const rigor = rigorMatch
      ? (rigorMatch[1].toLowerCase() as "low" | "medium" | "high")
      : null;
    return {
      key: `${row.prefix}-${row.number}`,
      id: row.id,
      project: row.prefix,
      project_name: row.project_name,
      number: row.number,
      title: row.title,
      description: row.description,
      status: row.status,
      priority: row.priority,
      due_date: row.due_date,
      parent_task_id: row.parent_task_id,
      labels,
      comment_count: comments?.n ?? 0,
      attachment_count: attachments?.n ?? 0,
      rigor,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }

  listTasks(filters: ListFilters = {}): TaskSummary[] {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (filters.project) {
      where.push("upper(p.prefix) = upper(?)");
      params.push(filters.project);
    }
    if (filters.statuses && filters.statuses.length > 0) {
      where.push(`t.status IN (${filters.statuses.map(() => "?").join(", ")})`);
      params.push(...filters.statuses);
    }
    if (filters.priority) {
      where.push("t.priority = ?");
      params.push(filters.priority);
    }
    if (filters.label) {
      where.push(
        `EXISTS (
           SELECT 1 FROM task_labels tl
             JOIN labels l ON l.id = tl.label_id
            WHERE tl.task_id = t.id AND lower(l.name) = lower(?)
         )`,
      );
      params.push(filters.label);
    }
    if (filters.search) {
      where.push("(t.title LIKE ? OR t.description LIKE ?)");
      params.push(`%${filters.search}%`, `%${filters.search}%`);
    }
    const limit = filters.all
      ? -1
      : Math.min(Math.max(filters.limit ?? 100, 1), 500);
    const sql = `SELECT t.*, p.prefix, p.name AS project_name
                   FROM tasks t
                   JOIN projects p ON p.id = t.project_id
                  ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
                  ORDER BY p.prefix,
                           CASE t.status
                             WHEN 'in_progress' THEN 0
                             WHEN 'in_review' THEN 1
                             WHEN 'todo' THEN 2
                             WHEN 'backlog' THEN 3
                             WHEN 'done' THEN 4
                             ELSE 5
                           END,
                           t.position,
                           t.number
                  LIMIT ?`;
    params.push(limit);
    const rows = this.db.query(sql).all(...params) as any[];
    return rows.map((row) => this.taskSummary(row));
  }

  showTask(key: string): ShowTask {
    const row = this.taskByKey(key);
    if (!row) throw new Error(`Unknown task key: ${key}`);
    const summary = this.taskSummary(row);
    const comments = projectComments(
      this.db
        .query("SELECT * FROM comments WHERE task_id = ? ORDER BY created_at, id")
        .all(row.id) as CommentRow[],
    );
    const attachments = this.db
      .query("SELECT * FROM attachments WHERE task_id = ? ORDER BY created_at")
      .all(row.id) as AttachmentRow[];
    const subtasks = (
      this.db
        .query(
          `SELECT t.*, p.prefix, p.name AS project_name
             FROM tasks t
             JOIN projects p ON p.id = t.project_id
            WHERE t.parent_task_id = ?
            ORDER BY t.number`,
        )
        .all(row.id) as any[]
    ).map((subtask) => this.taskSummary(subtask));
    return { ...summary, comments, attachments, subtasks };
  }

  counts(): {
    projects: Record<string, Record<TaskStatus, number>>;
    total: Record<TaskStatus, number>;
  } {
    const projects: Record<string, Record<TaskStatus, number>> = {};
    for (const project of this.projects()) {
      projects[project.prefix] = Object.fromEntries(
        TASK_STATUSES.map((status) => [status, 0]),
      ) as Record<TaskStatus, number>;
    }
    const total = Object.fromEntries(
      TASK_STATUSES.map((status) => [status, 0]),
    ) as Record<TaskStatus, number>;
    const rows = this.db
      .query(
        `SELECT p.prefix, t.status, count(*) AS n
           FROM tasks t
           JOIN projects p ON p.id = t.project_id
          GROUP BY p.prefix, t.status`,
      )
      .all() as { prefix: string; status: TaskStatus; n: number }[];
    for (const row of rows) {
      if (!projects[row.prefix]) {
        projects[row.prefix] = Object.fromEntries(
          TASK_STATUSES.map((status) => [status, 0]),
        ) as Record<TaskStatus, number>;
      }
      projects[row.prefix]![row.status] = row.n;
      total[row.status] += row.n;
    }
    return { projects, total };
  }

  activeCounts(): Record<TaskStatus, number> {
    const counts = Object.fromEntries(
      TASK_STATUSES.map((status) => [status, 0]),
    ) as Record<TaskStatus, number>;
    for (const status of ACTIVE_STATUSES) counts[status] = this.counts().total[status];
    return counts;
  }

  createProject(input: { name: string; prefix: string; color?: string }): ProjectRow {
    const prefix = input.prefix.trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9]{0,9}$/.test(prefix)) {
      throw new Error("Project prefix must match ^[A-Z][A-Z0-9]{0,9}$");
    }
    if (this.projectByPrefix(prefix)) {
      throw new Error(`Project ${prefix} already exists`);
    }
    const project: ProjectRow = {
      id: ulid(),
      name: input.name.trim(),
      prefix,
      next_task_number: 1,
      color: input.color ?? "blue",
      folder_id: null,
      linked_bb_project_id: null,
      created_at: nowIso(),
    };
    this.db
      .prepare(
        `INSERT INTO projects
           (id, name, prefix, next_task_number, color, folder_id, linked_bb_project_id, created_at)
         VALUES (?, ?, ?, ?, ?, NULL, NULL, ?)`,
      )
      .run(
        project.id,
        project.name,
        project.prefix,
        project.next_task_number,
        project.color,
        project.created_at,
      );
    return project;
  }

  deleteProject(prefix: string): {
    prefix: string;
    tasks: number;
    attachments: number;
  } {
    const project = this.projectByPrefix(prefix);
    if (!project) throw new Error(`Unknown project: ${prefix}`);
    const taskIds = (
      this.db
        .query("SELECT id FROM tasks WHERE project_id = ?")
        .all(project.id) as { id: string }[]
    ).map((row) => row.id);
    const placeholders = taskIds.map(() => "?").join(", ");
    const attachmentRows =
      taskIds.length === 0
        ? []
        : (this.db
            .query(
              `SELECT blob_path FROM attachments
                WHERE task_id IN (${placeholders})
                   OR comment_id IN (SELECT id FROM comments
                                      WHERE task_id IN (${placeholders}))`,
            )
            .all(...taskIds, ...taskIds) as { blob_path: string }[]);
    this.db.transaction(() => {
      if (taskIds.length > 0) {
        this.db
          .prepare(
            `DELETE FROM attachments
              WHERE task_id IN (${placeholders})
                 OR comment_id IN (SELECT id FROM comments
                                    WHERE task_id IN (${placeholders}))`,
          )
          .run(...taskIds, ...taskIds);
        this.db
          .prepare(`DELETE FROM task_labels WHERE task_id IN (${placeholders})`)
          .run(...taskIds);
        this.db
          .prepare(`DELETE FROM comments WHERE task_id IN (${placeholders})`)
          .run(...taskIds);
        this.db
          .prepare(`DELETE FROM task_threads WHERE task_id IN (${placeholders})`)
          .run(...taskIds);
        this.db
          .prepare(`DELETE FROM handoff_notices WHERE task_id IN (${placeholders})`)
          .run(...taskIds);
        this.db
          .prepare("DELETE FROM tasks WHERE project_id = ?")
          .run(project.id);
      }
      this.db.prepare("DELETE FROM labels WHERE project_id = ?").run(project.id);
      this.db.prepare("DELETE FROM projects WHERE id = ?").run(project.id);
    })();
    for (const row of attachmentRows) {
      const file = join(this.dir, row.blob_path);
      try {
        rmSync(file, { force: true });
      } catch {
        // The blob may already be gone.
      }
      try {
        rmdirSync(dirname(file));
      } catch {
        // The directory may still hold another file.
      }
    }
    return {
      prefix: project.prefix,
      tasks: taskIds.length,
      attachments: attachmentRows.length,
    };
  }

  createLabel(input: {
    project: string;
    name: string;
    color?: string;
  }): LabelRow {
    const project = this.projectByPrefix(input.project);
    if (!project) throw new Error(`Unknown project: ${input.project}`);
    const existing = this.db
      .query("SELECT * FROM labels WHERE project_id = ? AND lower(name) = lower(?)")
      .get(project.id, input.name) as LabelRow | null;
    if (existing) return existing;
    const label: LabelRow = {
      id: ulid(),
      project_id: project.id,
      name: input.name.trim(),
      color: input.color ?? "gray",
    };
    this.db
      .prepare("INSERT INTO labels (id, project_id, name, color) VALUES (?, ?, ?, ?)")
      .run(label.id, label.project_id, label.name, label.color);
    return label;
  }

  private ensureLabel(projectId: string, name: string): string {
    const existing = this.db
      .query("SELECT id FROM labels WHERE project_id = ? AND lower(name) = lower(?)")
      .get(projectId, name) as { id: string } | null;
    if (existing) return existing.id;
    const id = ulid();
    this.db
      .prepare("INSERT INTO labels (id, project_id, name, color) VALUES (?, ?, ?, ?)")
      .run(id, projectId, name.trim(), "gray");
    return id;
  }

  createTask(input: CreateTaskInput): ShowTask {
    const project = this.projectByPrefix(input.project);
    if (!project) throw new Error(`Unknown project: ${input.project}`);
    if (!input.title.trim()) throw new Error("Task title is required");
    if (input.status && !isTaskStatus(input.status)) {
      throw new Error(`Unknown status: ${input.status}`);
    }
    if (input.priority && !isTaskPriority(input.priority)) {
      throw new Error(`Unknown priority: ${input.priority}`);
    }
    const parent = input.parent ? this.taskByKey(input.parent) : null;
    if (input.parent && !parent) throw new Error(`Unknown parent task: ${input.parent}`);
    const id = ulid();
    const number = project.next_task_number;
    const createdAt = nowIso();
    const positionRow = this.db
      .query("SELECT COALESCE(MAX(position), 0) + 1 AS p FROM tasks WHERE project_id = ?")
      .get(project.id) as { p: number };
    this.db.transaction(() => {
      this.db
        .prepare("UPDATE projects SET next_task_number = ? WHERE id = ?")
        .run(number + 1, project.id);
      this.db
        .prepare(
          `INSERT INTO tasks
             (id, project_id, number, title, description, status, priority, due_date,
              parent_task_id, position, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          project.id,
          number,
          input.title.trim(),
          input.description ?? "",
          input.status ?? "backlog",
          input.priority ?? "none",
          input.dueDate ?? null,
          parent?.id ?? null,
          positionRow.p,
          createdAt,
          createdAt,
        );
      for (const label of input.labels ?? []) {
        const labelId = this.ensureLabel(project.id, label);
        this.db
          .prepare("INSERT OR IGNORE INTO task_labels (task_id, label_id) VALUES (?, ?)")
          .run(id, labelId);
      }
    })();
    return this.showTask(`${project.prefix}-${number}`);
  }

  updateTask(key: string, input: UpdateTaskInput): ShowTask {
    const row = this.taskByKey(key);
    if (!row) throw new Error(`Unknown task key: ${key}`);
    if (input.status && !isTaskStatus(input.status)) {
      throw new Error(`Unknown status: ${input.status}`);
    }
    if (input.priority && !isTaskPriority(input.priority)) {
      throw new Error(`Unknown priority: ${input.priority}`);
    }
    if (input.parent) {
      const parent = this.taskByKey(input.parent);
      if (!parent) throw new Error(`Unknown parent task: ${input.parent}`);
      if (parent.id === row.id) throw new Error("A task cannot be its own parent");
    }
    const sets: string[] = [];
    const params: (string | number | null)[] = [];
    if (input.status !== undefined) {
      sets.push("status = ?");
      params.push(input.status);
    }
    if (input.priority !== undefined) {
      sets.push("priority = ?");
      params.push(input.priority);
    }
    if (input.title !== undefined) {
      if (!input.title.trim()) throw new Error("Task title cannot be empty");
      sets.push("title = ?");
      params.push(input.title.trim());
    }
    if (input.description !== undefined) {
      sets.push("description = ?");
      params.push(input.description);
    }
    if (input.dueDate !== undefined) {
      if (input.dueDate !== null && !/^\d{4}-\d{2}-\d{2}$/.test(input.dueDate)) {
        throw new Error("Due date must be YYYY-MM-DD or empty");
      }
      sets.push("due_date = ?");
      params.push(input.dueDate);
    }
    if (input.parent !== undefined) {
      const parent = input.parent ? this.taskByKey(input.parent) : null;
      sets.push("parent_task_id = ?");
      params.push(parent?.id ?? null);
    }
    sets.push("updated_at = ?");
    params.push(nowIso());
    this.db.transaction(() => {
      this.db
        .prepare(`UPDATE tasks SET ${sets.join(", ")} WHERE id = ?`)
        .run(...params, row.id);
      for (const label of input.addLabels ?? []) {
        const labelId = this.ensureLabel(row.project_id, label);
        this.db
          .prepare("INSERT OR IGNORE INTO task_labels (task_id, label_id) VALUES (?, ?)")
          .run(row.id, labelId);
      }
      for (const label of input.removeLabels ?? []) {
        this.db
          .prepare(
            `DELETE FROM task_labels
              WHERE task_id = ?
                AND label_id IN (SELECT id FROM labels
                                  WHERE project_id = ? AND lower(name) = lower(?))`,
          )
          .run(row.id, row.project_id, label);
      }
    })();
    return this.showTask(key);
  }

  /** Persist provisional sequences for one task, then return its next sequence. */
  private backfillCommentSequences(taskId: string): number {
    const rows = this.db
      .query("SELECT * FROM comments WHERE task_id = ? ORDER BY created_at, id")
      .all(taskId) as CommentRow[];
    const projected = projectComments(rows);
    const stored = new Map(rows.map((row) => [row.id, row.seq]));
    const update = this.db.prepare("UPDATE comments SET seq = ? WHERE id = ?");
    for (const comment of projected) {
      if (stored.get(comment.id) !== comment.seq) {
        update.run(comment.seq, comment.id);
      }
    }
    return projected.reduce((max, comment) => Math.max(max, comment.seq), 0) + 1;
  }

  addComment(
    key: string,
    input: { body: string; author?: string; kind?: CommentKind },
  ): CommentRow {
    const row = this.taskByKey(key);
    if (!row) throw new Error(`Unknown task key: ${key}`);
    if (!input.body.trim()) throw new Error("Comment body is required");
    const kind = input.kind ?? "user";
    const comment: CommentRow = {
      id: ulid(),
      task_id: row.id,
      kind,
      author_name: input.author ?? process.env.USER ?? "owner",
      preset_name: null,
      thread_id: null,
      body: input.body,
      notified_count: 0,
      created_at: nowIso(),
      delivered_at: null,
      delivered_to: null,
      // Marked as soon as the row exists, so a crash before delivery still
      // leaves the comment visible on the overview instead of silently lost.
      delivery_note: kind === "user" ? "pending" : null,
      seq: null,
    };
    this.db.transaction(() => {
      const seq = this.backfillCommentSequences(row.id);
      comment.seq = seq;
      this.db
        .prepare(
          `INSERT INTO comments
             (id, task_id, kind, author_name, preset_name, thread_id, body,
              notified_count, created_at, delivered_at, delivered_to, delivery_note, seq)
           VALUES (?, ?, ?, ?, NULL, NULL, ?, 0, ?, NULL, NULL, ?, ?)`,
        )
        .run(
          comment.id,
          comment.task_id,
          comment.kind,
          comment.author_name,
          comment.body,
          comment.created_at,
          comment.delivery_note,
          seq,
        );
    })();
    return comment;
  }

  /** One comment with its permanent task key, for envelopes and status. */
  commentById(id: string): (CommentRow & { task_key: string }) | null {
    return (
      (this.db
        .query(
          `SELECT c.*, p.prefix || '-' || t.number AS task_key
             FROM comments c
             JOIN tasks t ON t.id = c.task_id
             JOIN projects p ON p.id = t.project_id
            WHERE c.id = ?`,
        )
        .get(id) as (CommentRow & { task_key: string }) | null) ?? null
    );
  }

  /** The same resolved sequence shown by showTask, without requiring a task read. */
  commentSequence(id: string): number | null {
    const comment = this.commentById(id);
    if (!comment) return null;
    const comments = this.db
      .query("SELECT * FROM comments WHERE task_id = ? ORDER BY created_at, id")
      .all(comment.task_id) as CommentRow[];
    return projectComments(comments).find((item) => item.id === id)?.seq ?? null;
  }

  recordCommentDelivery(
    id: string,
    delivery: { deliveredAt: string; deliveredTo: string } | { note: string },
  ): void {
    if ("note" in delivery) {
      this.db
        .prepare(
          `UPDATE comments
              SET delivery_note = ?
            WHERE id = ? AND delivered_at IS NULL`,
        )
        .run(delivery.note, id);
      return;
    }
    this.db
      .prepare(
        `UPDATE comments
            SET delivered_at = ?, delivered_to = ?, delivery_note = NULL
          WHERE id = ?`,
      )
      .run(delivery.deliveredAt, delivery.deliveredTo, id);
  }

  /** Owner comments the coordinator has not received yet. */
  pendingOwnerComments(): PendingComment[] {
    return this.db
      .query(
        `SELECT c.id, c.author_name, c.body, c.created_at, c.delivery_note,
                p.prefix || '-' || t.number AS task_key,
                t.title AS task_title,
                p.prefix AS project
           FROM comments c
           JOIN tasks t ON t.id = c.task_id
           JOIN projects p ON p.id = t.project_id
          WHERE c.kind = 'user'
            AND c.delivered_at IS NULL
            AND c.delivery_note IS NOT NULL
          ORDER BY c.created_at DESC, c.id DESC`,
      )
      .all() as PendingComment[];
  }

  /** Keep a hand-off notice that could not be sent, for coordinator catch-up. */
  addHandoffNotice(
    key: string,
    input: { event: string; author: string; message: string; note: string },
  ): HandoffNoticeRow {
    const row = this.taskByKey(key);
    if (!row) throw new Error(`Unknown task key: ${key}`);
    const notice: HandoffNoticeRow = {
      id: ulid(),
      task_id: row.id,
      event: input.event,
      author_name: input.author,
      message: input.message,
      created_at: nowIso(),
      delivered_at: null,
      delivered_to: null,
      delivery_note: input.note,
    };
    this.db
      .prepare(
        `INSERT INTO handoff_notices
           (id, task_id, event, author_name, message, created_at,
            delivered_at, delivered_to, delivery_note)
         VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?)`,
      )
      .run(
        notice.id,
        notice.task_id,
        notice.event,
        notice.author_name,
        notice.message,
        notice.created_at,
        notice.delivery_note,
      );
    return notice;
  }

  /** One hand-off notice with its permanent task key. */
  handoffById(id: string): (HandoffNoticeRow & { task_key: string }) | null {
    return (
      (this.db
        .query(
          `SELECT h.*, p.prefix || '-' || t.number AS task_key
             FROM handoff_notices h
             JOIN tasks t ON t.id = h.task_id
             JOIN projects p ON p.id = t.project_id
            WHERE h.id = ?`,
        )
        .get(id) as (HandoffNoticeRow & { task_key: string }) | null) ?? null
    );
  }

  recordHandoffDelivery(
    id: string,
    delivery: { deliveredAt: string; deliveredTo: string } | { note: string },
  ): void {
    if ("note" in delivery) {
      this.db
        .prepare(
          `UPDATE handoff_notices
              SET delivery_note = ?
            WHERE id = ? AND delivered_at IS NULL`,
        )
        .run(delivery.note, id);
      return;
    }
    this.db
      .prepare(
        `UPDATE handoff_notices
            SET delivered_at = ?, delivered_to = ?, delivery_note = NULL
          WHERE id = ? AND delivered_at IS NULL`,
      )
      .run(delivery.deliveredAt, delivery.deliveredTo, id);
  }

  /** Hand-off notices the coordinator has not received yet. */
  pendingHandoffNotices(): PendingHandoff[] {
    return this.db
      .query(
        `SELECT h.id, h.event, h.author_name, h.message, h.created_at,
                h.delivery_note,
                p.prefix || '-' || t.number AS task_key,
                t.title AS task_title,
                p.prefix AS project
           FROM handoff_notices h
           JOIN tasks t ON t.id = h.task_id
           JOIN projects p ON p.id = t.project_id
          WHERE h.delivered_at IS NULL
          ORDER BY h.created_at DESC, h.id DESC`,
      )
      .all() as PendingHandoff[];
  }

  addAttachment(key: string, file: string): AttachmentRow {
    const row = this.taskByKey(key);
    if (!row) throw new Error(`Unknown task key: ${key}`);
    if (!existsSync(file)) throw new Error(`File not found: ${file}`);
    const id = ulid();
    const fileName = basename(file);
    const safeName = fileName.replace(/[^A-Za-z0-9._-]+/g, "-");
    const blobPath = join("blobs", id, safeName);
    const destination = join(this.dir, blobPath);
    mkdirSync(dirname(destination), { recursive: true });
    copyFileSync(file, destination);
    const mime = guessMime(fileName);
    const attachment: AttachmentRow = {
      id,
      task_id: row.id,
      comment_id: null,
      file_name: fileName,
      mime,
      size_bytes: statSync(file).size,
      blob_path: blobPath,
      is_image: isImageMime(mime) ? 1 : 0,
      created_at: nowIso(),
    };
    this.db
      .prepare(
        `INSERT INTO attachments
           (id, task_id, comment_id, file_name, mime, size_bytes, blob_path, is_image, created_at)
         VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        attachment.id,
        attachment.task_id,
        attachment.file_name,
        attachment.mime,
        attachment.size_bytes,
        attachment.blob_path,
        attachment.is_image,
        attachment.created_at,
      );
    return attachment;
  }
}

export function parseStatuses(value: string): TaskStatus[] {
  const statuses = value.split(",").map((status) => status.trim()).filter(Boolean);
  for (const status of statuses) {
    if (!isTaskStatus(status)) throw new Error(`Unknown status: ${status}`);
  }
  return statuses as TaskStatus[];
}

export function parsePriority(value: string): TaskPriority {
  if (!isTaskPriority(value)) throw new Error(`Unknown priority: ${value}`);
  return value;
}

export function parseLabels(value: string | undefined): string[] {
  if (!value) return [];
  return value.split(",").map((label) => label.trim()).filter(Boolean);
}

export { TASK_PRIORITIES, TASK_STATUSES };
