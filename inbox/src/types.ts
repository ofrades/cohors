export type AppId = string;

export type MessageStatus = "new" | "collected" | "answered";

export interface Env {
  DB: D1Database;
  COLLECTOR_TOKEN?: string;
  RATE_LIMIT_SALT?: string;
  RETENTION_DAYS?: string;
  ANSWER_RETENTION_DAYS?: string;
  ALLOWED_APPS?: string;
  ALLOWED_ORIGINS?: string;
}

export interface StoredMessageRow {
  id: string;
  app: AppId;
  device_code_hash: string;
  text: string;
  page: string;
  app_version: string;
  language: string;
  reply_email: string | null;
  status: MessageStatus;
  created_at: string;
  collected_at: string | null;
  task_key: string | null;
  answer_text: string | null;
  answered_at: string | null;
  expires_at: string;
}

export interface SenderMessageView {
  id: string;
  app: AppId;
  text: string;
  page: string;
  app_version: string;
  language: string;
  status: MessageStatus;
  created_at: string;
  answer_text: string | null;
  answered_at: string | null;
  expires_at: string;
}

export interface CollectorMessageView {
  id: string;
  app: AppId;
  text: string;
  page: string;
  app_version: string;
  language: string;
  reply_email: string | null;
  created_at: string;
  expires_at: string;
}

export interface NewMessageInput {
  app: AppId;
  text: string;
  page: string;
  app_version: string;
  language: string;
  reply_email: string | null;
  device_code: string;
}
