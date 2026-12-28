import type { Env } from "./types";

export const MAX_BODY_BYTES = 16 * 1024;
export const MIN_COLLECTOR_TOKEN_LENGTH = 32;
export const MIN_RATE_LIMIT_SALT_LENGTH = 32;

const APP_ID_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/;
const encoder = new TextEncoder();

export async function sha256Bytes(value: string): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return new Uint8Array(digest);
}

export async function sha256Hex(value: string): Promise<string> {
  const bytes = await sha256Bytes(value);
  let out = "";
  for (const byte of bytes) {
    out += byte.toString(16).padStart(2, "0");
  }
  return out;
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  const subtle = crypto.subtle as SubtleCrypto & {
    timingSafeEqual?: (left: BufferSource, right: BufferSource) => boolean;
  };
  if (typeof subtle.timingSafeEqual === "function") {
    return subtle.timingSafeEqual(a, b);
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}

export type BearerCheck =
  | { ok: true }
  | { ok: false; status: 401 | 503; error: string };

/**
 * Constant-time bearer check. Both expected and presented tokens are hashed
 * to 32-byte SHA-256 digests first so even token length never leaks timing.
 * Fails closed when COLLECTOR_TOKEN is absent or shorter than 32 chars.
 */
export async function checkCollectorBearer(
  request: Request,
  env: Env,
): Promise<BearerCheck> {
  const configured = env.COLLECTOR_TOKEN?.trim() ?? "";
  if (configured.length < MIN_COLLECTOR_TOKEN_LENGTH) {
    return {
      ok: false,
      status: 503,
      error: "collector auth is not configured",
    };
  }
  const auth = request.headers.get("Authorization") ?? "";
  const match = /^Bearer (\S+)$/i.exec(auth.trim());
  if (!match || !match[1]) {
    return { ok: false, status: 401, error: "missing bearer token" };
  }
  const [expected, presented] = await Promise.all([
    sha256Bytes(configured),
    sha256Bytes(match[1]),
  ]);
  if (!constantTimeEqual(expected, presented)) {
    return { ok: false, status: 401, error: "invalid bearer token" };
  }
  return { ok: true };
}

export function checkRateLimitSalt(
  env: Env,
): { ok: true; salt: string } | { ok: false; status: 503; error: string } {
  const salt = env.RATE_LIMIT_SALT?.trim() ?? "";
  if (salt.length < MIN_RATE_LIMIT_SALT_LENGTH) {
    return {
      ok: false,
      status: 503,
      error: "rate limit salt is not configured",
    };
  }
  return { ok: true, salt };
}

/**
 * Parse ALLOWED_APPS (comma-separated lowercase ids). Fails closed with 503
 * if unset or empty so no deployment accepts arbitrary app names by accident.
 */
export function checkAllowedApps(
  env: Env,
): { ok: true; apps: Set<string> } | { ok: false; status: 503; error: string } {
  const raw = env.ALLOWED_APPS?.trim() ?? "";
  if (!raw) {
    return {
      ok: false,
      status: 503,
      error: "allowed apps are not configured",
    };
  }
  const apps = new Set<string>();
  for (const part of raw.split(",")) {
    const id = part.trim().toLowerCase();
    if (!id) continue;
    if (!APP_ID_PATTERN.test(id)) {
      return {
        ok: false,
        status: 503,
        error: "allowed apps configuration is invalid",
      };
    }
    apps.add(id);
  }
  if (apps.size === 0) {
    return {
      ok: false,
      status: 503,
      error: "allowed apps are not configured",
    };
  }
  return { ok: true, apps };
}

/**
 * Exact browser origin allowlist from ALLOWED_ORIGINS. Wildcards are ignored.
 * If unset or empty, all browser requests carrying an Origin header are
 * refused (403); native apps and CLI callers without Origin still pass.
 */
export function allowedOrigins(env: Env): Set<string> {
  const raw = env.ALLOWED_ORIGINS?.trim();
  if (!raw) return new Set();
  const origins = raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0 && entry !== "*");
  return new Set(origins);
}

export type CorsDecision =
  | { allowed: true; originHeader: string | null }
  | { allowed: false };

/**
 * CORS rules:
 * - No Origin header (native iOS/Android app, CLI collector): allowed without
 *   any Access-Control-Allow-Origin header. CORS is a browser policy, not auth.
 * - Origin present and in ALLOWED_ORIGINS: allowed, echo that exact origin.
 * - Origin present and NOT in ALLOWED_ORIGINS: refused with 403.
 */
export function evaluateCors(request: Request, env: Env): CorsDecision {
  const origin = request.headers.get("Origin");
  if (!origin) return { allowed: true, originHeader: null };
  if (allowedOrigins(env).has(origin)) {
    return { allowed: true, originHeader: origin };
  }
  return { allowed: false };
}

export function applyResponseHeaders(
  headers: Headers,
  corsOrigin: string | null,
): void {
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Cache-Control", "no-store");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set(
    "Content-Security-Policy",
    "default-src 'none'; frame-ancestors 'none'",
  );
  if (corsOrigin) {
    headers.set("Access-Control-Allow-Origin", corsOrigin);
    headers.set("Vary", "Origin");
  }
}

export function jsonResponse(
  body: unknown,
  status: number,
  corsOrigin: string | null,
  extraHeaders?: Record<string, string>,
): Response {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    ...extraHeaders,
  });
  applyResponseHeaders(headers, corsOrigin);
  return new Response(JSON.stringify(body), { status, headers });
}

export function preflightResponse(corsOrigin: string): Response {
  const headers = new Headers({
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Device-Code",
    "Access-Control-Max-Age": "600",
  });
  applyResponseHeaders(headers, corsOrigin);
  return new Response(null, { status: 204, headers });
}

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Read a JSON request body enforcing Content-Type and a strict streaming byte
 * cap so chunked bodies without Content-Length cannot exhaust memory.
 */
export async function readBoundedJson(
  request: Request,
  maxBytes = MAX_BODY_BYTES,
): Promise<unknown> {
  const contentType = (request.headers.get("Content-Type") ?? "")
    .split(";")[0]
    ?.trim()
    .toLowerCase();
  if (contentType !== "application/json") {
    throw new HttpError(415, "content-type must be application/json");
  }
  const declared = request.headers.get("Content-Length");
  if (declared !== null) {
    const length = Number(declared);
    if (Number.isFinite(length) && length > maxBytes) {
      throw new HttpError(413, `request body exceeds ${maxBytes} bytes`);
    }
  }
  if (!request.body) {
    throw new HttpError(400, "request body is required");
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new HttpError(413, `request body exceeds ${maxBytes} bytes`);
    }
    chunks.push(value);
  }
  if (total === 0) {
    throw new HttpError(400, "request body is empty");
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(merged);
  } catch {
    throw new HttpError(400, "invalid UTF-8");
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new HttpError(400, "invalid JSON");
  }
}

export function generateMessageId(nowMs = Date.now()): string {
  const timePart = nowMs.toString(36).padStart(9, "0");
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  let rand = "";
  for (const byte of bytes) {
    rand += byte.toString(16).padStart(2, "0");
  }
  return `msg_${timePart}_${rand}`;
}

export function retentionDays(env: Env): number {
  const raw = env.RETENTION_DAYS?.trim();
  if (!raw) return 90;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 365) return 90;
  return parsed;
}

export function answerRetentionDays(env: Env): number {
  const raw = env.ANSWER_RETENTION_DAYS?.trim();
  if (!raw) return 30;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 365) return 30;
  return parsed;
}
