-- v1. Legacy projections adapted from tracker/src/schema.ts (get-bb/bb plugins/tasks, MIT).
-- Stable IDs survive import. Use lifecycle tombstones instead of physical deletes.
CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY);

CREATE TABLE IF NOT EXISTS folders (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  parent_folder_id TEXT REFERENCES folders(id),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  prefix TEXT NOT NULL COLLATE NOCASE,
  next_task_number INTEGER NOT NULL DEFAULT 1 CHECK (next_task_number >= 1),
  color TEXT NOT NULL,
  folder_id TEXT REFERENCES folders(id),
  linked_bb_project_id TEXT,
  created_at TEXT NOT NULL,
  CHECK (prefix = upper(prefix)),
  CHECK (linked_bb_project_id IS NULL OR linked_bb_project_id GLOB 'proj_*')
);

CREATE TABLE IF NOT EXISTS workspaces(
  id TEXT PRIMARY KEY NOT NULL, host_id TEXT NOT NULL, repo_id TEXT, path TEXT,
  t3_project_id TEXT, environment_id TEXT
);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id),
  home_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  number INTEGER NOT NULL CHECK (number >= 1),
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('backlog', 'todo', 'in_progress', 'in_review', 'done', 'canceled')),
  priority TEXT NOT NULL CHECK (priority IN ('urgent', 'high', 'medium', 'low', 'none')),
  due_date TEXT,
  parent_task_id TEXT REFERENCES tasks(id),
  position REAL NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (parent_task_id IS NULL OR parent_task_id <> id),
  CHECK (due_date IS NULL OR due_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]')
);

CREATE TABLE IF NOT EXISTS labels (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id),
  name TEXT NOT NULL COLLATE NOCASE,
  color TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS task_labels (
  task_id TEXT NOT NULL REFERENCES tasks(id),
  label_id TEXT NOT NULL REFERENCES labels(id),
  PRIMARY KEY (task_id, label_id)
);

CREATE TABLE IF NOT EXISTS comments (
  id TEXT PRIMARY KEY NOT NULL,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  kind TEXT NOT NULL CHECK (kind IN ('user', 'agent', 'system')),
  author_name TEXT NOT NULL,
  preset_name TEXT,
  thread_host TEXT,
  thread_id TEXT,
  body TEXT NOT NULL,
  notified_count INTEGER NOT NULL DEFAULT 0 CHECK (notified_count >= 0),
  created_at TEXT NOT NULL,
  delivered_at TEXT,
  delivered_to TEXT,
  delivery_note TEXT,
  seq INTEGER,
  CHECK (thread_id IS NULL OR thread_id GLOB 'thr_*')
);

CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY NOT NULL,
  task_id TEXT REFERENCES tasks(id),
  comment_id TEXT REFERENCES comments(id),
  file_name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
  digest TEXT NOT NULL,
  blob_path TEXT NOT NULL,
  is_image INTEGER NOT NULL CHECK (is_image IN (0, 1)),
  created_at TEXT NOT NULL,
  CHECK ((task_id IS NOT NULL AND comment_id IS NULL) OR (task_id IS NULL AND comment_id IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS task_threads (
  id TEXT PRIMARY KEY NOT NULL,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  host_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  thread_id TEXT NOT NULL,
  preset_name TEXT NOT NULL,
  title TEXT NOT NULL,
  live_status TEXT NOT NULL CHECK (live_status IN ('starting', 'working', 'idle', 'completed', 'failed')),
  attached_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (task_id, host_id, thread_id),
  CHECK (thread_id GLOB 'thr_*')
);

CREATE TABLE IF NOT EXISTS handoff_notices (
  id TEXT PRIMARY KEY NOT NULL,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  event TEXT NOT NULL,
  author_name TEXT NOT NULL,
  message TEXT NOT NULL,
  created_at TEXT NOT NULL,
  delivered_at TEXT,
  delivered_to TEXT,
  delivery_note TEXT
);

CREATE TABLE IF NOT EXISTS presets (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL COLLATE NOCASE,
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  reasoning_level TEXT NOT NULL,
  permission_mode TEXT NOT NULL,
  instructions TEXT NOT NULL,
  builtin INTEGER NOT NULL DEFAULT 0 CHECK (builtin IN (0, 1)),
  created_at TEXT NOT NULL,
  environment_kind TEXT NOT NULL DEFAULT 'project-default'
    CHECK (environment_kind IN ('project-default', 'new-worktree')),
  base_branch TEXT,
  machine_id TEXT,
  service_tier TEXT
);

CREATE INDEX IF NOT EXISTS idx_projects_folder ON projects(folder_id);
CREATE INDEX IF NOT EXISTS idx_tasks_board ON tasks(project_id, status, position);
CREATE INDEX IF NOT EXISTS idx_tasks_parent ON tasks(parent_task_id, position);
CREATE INDEX IF NOT EXISTS idx_tasks_priority ON tasks(priority);
CREATE INDEX IF NOT EXISTS idx_task_labels_label ON task_labels(label_id, task_id);
CREATE INDEX IF NOT EXISTS idx_comments_task_order ON comments(task_id, created_at, id);
CREATE INDEX IF NOT EXISTS idx_comments_task_seq
  ON comments(task_id, seq) WHERE seq IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_attachments_task ON attachments(task_id);
CREATE INDEX IF NOT EXISTS idx_attachments_comment ON attachments(comment_id);
CREATE INDEX IF NOT EXISTS idx_task_threads_task_status ON task_threads(task_id, live_status);
CREATE INDEX IF NOT EXISTS idx_task_threads_thread ON task_threads(thread_id);
CREATE INDEX IF NOT EXISTS idx_handoff_notices_pending
  ON handoff_notices(delivered_at, created_at);
CREATE INDEX IF NOT EXISTS idx_number ON tasks(project_id,number);
CREATE INDEX IF NOT EXISTS idx_prefix ON projects(prefix);
CREATE INDEX IF NOT EXISTS idx_label_name ON labels(project_id,name);
CREATE INDEX IF NOT EXISTS idx_preset_name ON presets(name);

CREATE TABLE IF NOT EXISTS comment_refs(
  comment_id TEXT NOT NULL REFERENCES comments(id), offset_utf16 INTEGER NOT NULL,
  cited_id TEXT NOT NULL REFERENCES comments(id), PRIMARY KEY(comment_id,offset_utf16)
);
CREATE TABLE IF NOT EXISTS read_comments(
  comment_id TEXT PRIMARY KEY NOT NULL REFERENCES comments(id)
);
-- v2. Only the item owner emits terminal states.
CREATE TABLE IF NOT EXISTS inbox_items(
  id TEXT PRIMARY KEY NOT NULL, kind TEXT NOT NULL, state TEXT NOT NULL,
  owner_id TEXT NOT NULL, task_id TEXT REFERENCES tasks(id), task_key TEXT,
  run_id TEXT, ask_name TEXT, generation INTEGER NOT NULL,
  reply_host TEXT, reply_thread_id TEXT, expected_head_sha TEXT,
  title TEXT NOT NULL, summary TEXT NOT NULL, payload_json TEXT, choices_json TEXT,
  resolution_choice TEXT, resolution_note TEXT, resolved_by TEXT, resolved_at TEXT,
  signal_delivered_at TEXT, signal_error TEXT, expires_at TEXT, created_at TEXT NOT NULL,
  UNIQUE(run_id,ask_name,generation),
  CHECK (kind <> 'merge_approval' OR (task_id IS NOT NULL AND run_id IS NOT NULL
    AND ask_name IS NOT NULL AND expected_head_sha IS NOT NULL
    AND length(expected_head_sha) IN (40,64))),
  CHECK (reply_thread_id IS NULL OR reply_host IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_queue ON inbox_items(owner_id,state,expires_at);
CREATE TABLE IF NOT EXISTS answers(
  request_id TEXT PRIMARY KEY NOT NULL, item_id TEXT NOT NULL REFERENCES inbox_items(id),
  submitter_id TEXT NOT NULL, actor_node TEXT NOT NULL, generation INTEGER NOT NULL,
  task_id TEXT, run_id TEXT, expected_head_sha TEXT, choice TEXT NOT NULL, note TEXT,
  state TEXT NOT NULL CHECK(state IN ('pending','accepted','refused')),
  receipt_id TEXT UNIQUE, reason TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS one_winner ON answers(item_id) WHERE state='accepted';

-- v3. Assignment epochs change only through fenced administrative transfers.
CREATE TABLE IF NOT EXISTS assignments(
  scope TEXT PRIMARY KEY NOT NULL, owner_id TEXT NOT NULL, epoch INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS workflow_runs(
  run_id TEXT PRIMARY KEY NOT NULL, request_id TEXT NOT NULL UNIQUE,
  host_id TEXT NOT NULL, epoch INTEGER NOT NULL, repo_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id), project_path TEXT NOT NULL,
  task_id TEXT NOT NULL REFERENCES tasks(id), task_key TEXT, base_ref TEXT NOT NULL,
  branch TEXT NOT NULL, head_sha TEXT, phase TEXT NOT NULL, generation INTEGER NOT NULL,
  active_thread_id TEXT, deadline_at TEXT, payload_json TEXT, result_json TEXT,
  error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_runs ON workflow_runs(host_id,phase);
CREATE TABLE IF NOT EXISTS workflow_steps(
  run_id TEXT NOT NULL REFERENCES workflow_runs(run_id), ordinal INTEGER NOT NULL,
  host_id TEXT NOT NULL, workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  phase TEXT NOT NULL, thread_id TEXT, head_sha TEXT, deadline_at TEXT,
  payload_json TEXT, result_json TEXT, error TEXT, created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL, PRIMARY KEY(run_id,ordinal)
);
CREATE TABLE IF NOT EXISTS requests(
  id TEXT PRIMARY KEY NOT NULL, owner_id TEXT NOT NULL, epoch INTEGER NOT NULL,
  kind TEXT NOT NULL, payload_json TEXT NOT NULL, state TEXT NOT NULL, receipt_id TEXT
);
CREATE TABLE IF NOT EXISTS feedback_messages(
  message_id TEXT PRIMARY KEY NOT NULL, task_id TEXT NOT NULL UNIQUE REFERENCES tasks(id),
  item_id TEXT NOT NULL UNIQUE REFERENCES inbox_items(id), expires_at TEXT NOT NULL
);

-- v4. Public membership records and immutable, signed change streams.
CREATE TABLE IF NOT EXISTS membership_log(
  revision INTEGER PRIMARY KEY, document BLOB NOT NULL, signature BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS members(
  node_id TEXT PRIMARY KEY NOT NULL, user_id TEXT NOT NULL, role TEXT NOT NULL,
  origin TEXT UNIQUE, public_key BLOB, joined INTEGER NOT NULL, revoked INTEGER,
  CHECK(role IN ('replica','web')), CHECK(role='web' OR (origin IS NOT NULL AND public_key IS NOT NULL))
);
CREATE TABLE IF NOT EXISTS change_log(
  origin TEXT NOT NULL, seq INTEGER NOT NULL CHECK(seq>0), version INTEGER NOT NULL,
  revision INTEGER NOT NULL, deps_json TEXT NOT NULL, depth INTEGER NOT NULL,
  kind TEXT NOT NULL, entity_id TEXT NOT NULL, payload BLOB NOT NULL, signature BLOB NOT NULL,
  PRIMARY KEY(origin,seq)
);
CREATE INDEX IF NOT EXISTS idx_history ON change_log(entity_id,depth,origin,seq);
CREATE TABLE IF NOT EXISTS field_heads(
  entity_id TEXT NOT NULL, field TEXT NOT NULL, origin TEXT NOT NULL, seq INTEGER NOT NULL,
  value_json TEXT NOT NULL, PRIMARY KEY(entity_id,field,origin,seq),
  FOREIGN KEY(origin,seq) REFERENCES change_log(origin,seq)
);
CREATE TABLE IF NOT EXISTS config_values(
  key TEXT PRIMARY KEY NOT NULL, value_json TEXT NOT NULL
);

-- Local only. Never copy these rows from a peer.
CREATE TABLE IF NOT EXISTS kv_meta(
  key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS frontier(
  origin TEXT PRIMARY KEY NOT NULL, applied INTEGER NOT NULL CHECK(applied>=0)
);
CREATE TABLE IF NOT EXISTS peer_progress(
  peer_id TEXT NOT NULL, origin TEXT NOT NULL, confirmed INTEGER NOT NULL,
  last_seen TEXT, error TEXT, PRIMARY KEY(peer_id,origin)
);
CREATE TABLE IF NOT EXISTS held_changes(
  origin TEXT NOT NULL, seq INTEGER NOT NULL, digest TEXT NOT NULL,
  envelope BLOB NOT NULL, reason TEXT NOT NULL, PRIMARY KEY(origin,seq,digest)
);
CREATE TABLE IF NOT EXISTS blobs(
  digest TEXT PRIMARY KEY NOT NULL, size_bytes INTEGER NOT NULL, bytes_received INTEGER NOT NULL,
  state TEXT NOT NULL, error TEXT
);
CREATE TABLE IF NOT EXISTS effects(
  effect_id TEXT PRIMARY KEY NOT NULL, owner_id TEXT NOT NULL, epoch INTEGER NOT NULL,
  kind TEXT NOT NULL, target_id TEXT NOT NULL, state TEXT NOT NULL,
  payload_json TEXT, external_id TEXT, error TEXT
);
CREATE INDEX IF NOT EXISTS idx_retry ON effects(owner_id,state);
