import { HttpError } from "./security";
import type { NewMessageInput } from "./types";

const ALLOWED_MESSAGE_KEYS = new Set([
  "app",
  "text",
  "page",
  "app_version",
  "language",
  "reply_email",
  "device_code",
]);
const ALLOWED_ACK_KEYS = new Set(["task_key"]);
const ALLOWED_ANSWER_KEYS = new Set(["text"]);

const DEVICE_CODE_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;
const LANGUAGE_PATTERN = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;
const TASK_KEY_PATTERN = /^[A-Z][A-Z0-9]{0,9}-[1-9]\d{0,5}$/;
const EMAIL_PATTERN = /^[^\s@<>(),;:"'[\]\\]+@[^\s@<>(),;:"'[\]\\]+\.[^\s@<>(),;:"'[\]\\]{2,}$/;
const MESSAGE_ID_PATTERN = /^msg_[a-z0-9]{9}_[0-9a-f]{20}$/;

const ANY_CONTROL_PATTERN = /[\u0000-\u001f\u007f-\u009f]/;
const TEXT_CONTROL_PATTERN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/;

export const MAX_TEXT_LENGTH = 4000;
export const MAX_PAGE_LENGTH = 200;
export const MAX_VERSION_LENGTH = 64;
export const MAX_LANGUAGE_LENGTH = 32;
export const MAX_EMAIL_LENGTH = 254;
export const MAX_ANSWER_LENGTH = 4000;

function requirePlainObject(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new HttpError(400, "expected a JSON object");
  }
  return value as Record<string, unknown>;
}

function rejectUnknownKeys(
  obj: Record<string, unknown>,
  allowed: Set<string>,
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new HttpError(400, `unknown field: ${key}`);
    }
  }
}

export function validateDeviceCode(value: unknown): string {
  if (typeof value !== "string" || !DEVICE_CODE_PATTERN.test(value)) {
    throw new HttpError(
      400,
      "device_code must be 32-128 URL-safe characters [A-Za-z0-9_-]",
    );
  }
  return value;
}

export function validateMessageId(value: string): string {
  if (!MESSAGE_ID_PATTERN.test(value)) {
    throw new HttpError(400, "invalid message id");
  }
  return value;
}

export function validateNewMessage(
  body: unknown,
  allowedApps: ReadonlySet<string>,
): NewMessageInput {
  const obj = requirePlainObject(body);
  rejectUnknownKeys(obj, ALLOWED_MESSAGE_KEYS);

  const app = obj.app;
  if (typeof app !== "string" || !allowedApps.has(app)) {
    throw new HttpError(400, "app is not allowed");
  }

  const rawText = obj.text;
  if (typeof rawText !== "string") {
    throw new HttpError(400, "text must be a string");
  }
  if (TEXT_CONTROL_PATTERN.test(rawText)) {
    throw new HttpError(400, "text contains disallowed control characters");
  }
  const text = rawText.replace(/\r\n/g, "\n").trim();
  if (text.length < 1 || text.length > MAX_TEXT_LENGTH) {
    throw new HttpError(400, `text must be 1-${MAX_TEXT_LENGTH} characters`);
  }

  const rawPage = obj.page;
  if (typeof rawPage !== "string") {
    throw new HttpError(400, "page must be a string");
  }
  const page = rawPage.trim();
  if (
    page.length < 1 ||
    page.length > MAX_PAGE_LENGTH ||
    ANY_CONTROL_PATTERN.test(page)
  ) {
    throw new HttpError(400, `page must be 1-${MAX_PAGE_LENGTH} printable characters`);
  }

  const rawVersion = obj.app_version;
  if (typeof rawVersion !== "string") {
    throw new HttpError(400, "app_version must be a string");
  }
  const app_version = rawVersion.trim();
  if (
    app_version.length < 1 ||
    app_version.length > MAX_VERSION_LENGTH ||
    ANY_CONTROL_PATTERN.test(app_version)
  ) {
    throw new HttpError(
      400,
      `app_version must be 1-${MAX_VERSION_LENGTH} printable characters`,
    );
  }

  const rawLanguage = obj.language;
  if (typeof rawLanguage !== "string") {
    throw new HttpError(400, "language must be a string");
  }
  const language = rawLanguage.trim();
  if (
    language.length < 2 ||
    language.length > MAX_LANGUAGE_LENGTH ||
    !LANGUAGE_PATTERN.test(language)
  ) {
    throw new HttpError(400, "language must be a valid BCP-47 tag");
  }

  let reply_email: string | null = null;
  if (obj.reply_email !== undefined && obj.reply_email !== null) {
    if (typeof obj.reply_email !== "string") {
      throw new HttpError(400, "reply_email must be a string or null");
    }
    const email = obj.reply_email.trim();
    if (email.length > 0) {
      if (
        email.length > MAX_EMAIL_LENGTH ||
        ANY_CONTROL_PATTERN.test(email) ||
        !EMAIL_PATTERN.test(email)
      ) {
        throw new HttpError(400, "reply_email is invalid");
      }
      reply_email = email;
    }
  }

  const device_code = validateDeviceCode(obj.device_code);

  return {
    app,
    text,
    page,
    app_version,
    language,
    reply_email,
    device_code,
  };
}

export function validateAckBody(body: unknown): { task_key: string | null } {
  if (body === undefined || body === null) return { task_key: null };
  const obj = requirePlainObject(body);
  rejectUnknownKeys(obj, ALLOWED_ACK_KEYS);
  if (obj.task_key === undefined || obj.task_key === null) {
    return { task_key: null };
  }
  if (typeof obj.task_key !== "string" || !TASK_KEY_PATTERN.test(obj.task_key)) {
    throw new HttpError(400, "task_key must match <PROJECT>-<number>");
  }
  return { task_key: obj.task_key };
}

export function validateAnswerBody(body: unknown): { text: string } {
  const obj = requirePlainObject(body);
  rejectUnknownKeys(obj, ALLOWED_ANSWER_KEYS);
  if (typeof obj.text !== "string") {
    throw new HttpError(400, "text must be a string");
  }
  if (TEXT_CONTROL_PATTERN.test(obj.text)) {
    throw new HttpError(400, "text contains disallowed control characters");
  }
  const text = obj.text.replace(/\r\n/g, "\n").trim();
  if (text.length < 1 || text.length > MAX_ANSWER_LENGTH) {
    throw new HttpError(400, `text must be 1-${MAX_ANSWER_LENGTH} characters`);
  }
  return { text };
}

/**
 * Extract the sender's device code from headers (Authorization: Device <code>
 * or X-Device-Code: <code>). Query strings are refused because URLs leak into
 * access logs and Referer headers.
 */
export function extractDeviceCode(request: Request, url: URL): string {
  if (url.searchParams.has("device_code") || url.searchParams.has("code")) {
    throw new HttpError(
      400,
      "send device_code in the X-Device-Code or Authorization: Device header, not the query string",
    );
  }
  const headerCode = request.headers.get("X-Device-Code");
  if (headerCode !== null) {
    return validateDeviceCode(headerCode.trim());
  }
  const auth = request.headers.get("Authorization") ?? "";
  const match = /^Device (\S+)$/i.exec(auth.trim());
  if (match && match[1]) {
    return validateDeviceCode(match[1]);
  }
  throw new HttpError(401, "missing device code header");
}
