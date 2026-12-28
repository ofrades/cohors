import type {
  AppId,
  CollectorMessageView,
  SenderMessageView,
  StoredMessageRow,
} from "./types";

export async function insertMessage(
  db: D1Database,
  input: {
    id: string;
    app: AppId;
    deviceCodeHash: string;
    text: string;
    page: string;
    appVersion: string;
    language: string;
    replyEmail: string | null;
    createdAt: string;
    expiresAt: string;
  },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO messages
         (id, app, device_code_hash, text, page, app_version, language,
          reply_email, status, created_at, expires_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'new', ?9, ?10)`,
    )
    .bind(
      input.id,
      input.app,
      input.deviceCodeHash,
      input.text,
      input.page,
      input.appVersion,
      input.language,
      input.replyEmail,
      input.createdAt,
      input.expiresAt,
    )
    .run();
}

export async function listMessagesForDevice(
  db: D1Database,
  deviceCodeHash: string,
  nowIso: string,
): Promise<SenderMessageView[]> {
  const result = await db
    .prepare(
      `SELECT id, app, text, page, app_version, language, status,
              created_at, answer_text, answered_at, expires_at
         FROM messages
        WHERE device_code_hash = ?1 AND expires_at > ?2
        ORDER BY created_at DESC, id DESC
        LIMIT 50`,
    )
    .bind(deviceCodeHash, nowIso)
    .all<SenderMessageView>();
  return result.results ?? [];
}

export async function listUncollectedMessages(
  db: D1Database,
  limit: number,
  nowIso: string,
): Promise<CollectorMessageView[]> {
  const clamped = Math.min(Math.max(limit, 1), 100);
  const result = await db
    .prepare(
      `SELECT id, app, text, page, app_version, language, reply_email,
              created_at, expires_at
         FROM messages
        WHERE status = 'new' AND expires_at > ?1
        ORDER BY created_at ASC, id ASC
        LIMIT ?2`,
    )
    .bind(nowIso, clamped)
    .all<CollectorMessageView>();
  return result.results ?? [];
}

export async function ackMessage(
  db: D1Database,
  id: string,
  taskKey: string | null,
  nowIso: string,
): Promise<Pick<StoredMessageRow, "id" | "status" | "collected_at" | "task_key"> | null> {
  await db
    .prepare(
      `UPDATE messages
          SET status = CASE WHEN status = 'new' THEN 'collected' ELSE status END,
              collected_at = COALESCE(collected_at, ?2),
              task_key = COALESCE(?3, task_key)
        WHERE id = ?1 AND expires_at > ?2`,
    )
    .bind(id, nowIso, taskKey)
    .run();

  return await db
    .prepare(
      `SELECT id, status, collected_at, task_key
         FROM messages
        WHERE id = ?1 AND expires_at > ?2`,
    )
    .bind(id, nowIso)
    .first<Pick<StoredMessageRow, "id" | "status" | "collected_at" | "task_key">>();
}

export async function answerMessage(
  db: D1Database,
  id: string,
  answerText: string,
  nowIso: string,
  minExpiresAt: string,
): Promise<Pick<StoredMessageRow, "id" | "status" | "answered_at" | "expires_at"> | null> {
  const updated = await db
    .prepare(
      `UPDATE messages
          SET status = 'answered',
              collected_at = COALESCE(collected_at, ?3),
              answer_text = ?2,
              answered_at = ?3,
              expires_at = CASE WHEN expires_at < ?4 THEN ?4 ELSE expires_at END
        WHERE id = ?1 AND expires_at > ?3
        RETURNING id, status, answered_at, expires_at`,
    )
    .bind(id, answerText, nowIso, minExpiresAt)
    .first<Pick<StoredMessageRow, "id" | "status" | "answered_at" | "expires_at">>();
  return updated ?? null;
}

export async function purgeExpired(
  db: D1Database,
  nowMs = Date.now(),
): Promise<{ deleted_messages: number; deleted_rate_limits: number }> {
  const nowIso = new Date(nowMs).toISOString();
  const nowSeconds = Math.floor(nowMs / 1000);
  const [messagesResult, limitsResult] = await Promise.all([
    db
      .prepare("DELETE FROM messages WHERE expires_at <= ?1")
      .bind(nowIso)
      .run(),
    db
      .prepare("DELETE FROM rate_limits WHERE expires_at <= ?1")
      .bind(nowSeconds)
      .run(),
  ]);
  return {
    deleted_messages: messagesResult.meta?.changes ?? 0,
    deleted_rate_limits: limitsResult.meta?.changes ?? 0,
  };
}
