import {
  ackMessage,
  answerMessage,
  insertMessage,
  listMessagesForDevice,
  listUncollectedMessages,
  purgeExpired,
} from "./db";
import { checkGetRateLimit, checkPostRateLimit } from "./rate-limit";
import {
  answerRetentionDays,
  checkAllowedApps,
  checkCollectorBearer,
  checkRateLimitSalt,
  evaluateCors,
  generateMessageId,
  HttpError,
  jsonResponse,
  preflightResponse,
  readBoundedJson,
  retentionDays,
  sha256Hex,
} from "./security";
import type { Env } from "./types";
import {
  extractDeviceCode,
  validateAckBody,
  validateAnswerBody,
  validateMessageId,
  validateNewMessage,
} from "./validation";

const ACK_ROUTE = /^\/v1\/collector\/messages\/([^/]+)\/ack$/;
const ANSWER_ROUTE = /^\/v1\/collector\/messages\/([^/]+)\/answer$/;

function parseLimit(url: URL): number {
  const raw = url.searchParams.get("limit");
  if (!raw) return 50;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new HttpError(400, "limit must be a positive integer");
  }
  return Math.min(parsed, 100);
}

async function readOptionalBoundedJson(request: Request): Promise<unknown> {
  const contentLength = request.headers.get("Content-Length");
  const contentType = request.headers.get("Content-Type");
  if (contentLength === "0" || (!contentType && !contentLength)) {
    return null;
  }
  return await readBoundedJson(request);
}

async function handleRequest(
  request: Request,
  env: Env,
): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  if (path === "/v1/health" && method === "GET") {
    return jsonResponse({ ok: true }, 200, null);
  }

  const cors = evaluateCors(request, env);
  if (!cors.allowed) {
    return jsonResponse({ error: "origin not allowed" }, 403, null);
  }

  if (method === "OPTIONS") {
    if (cors.originHeader) {
      return preflightResponse(cors.originHeader);
    }
    return new Response(null, { status: 204 });
  }

  const originHeader = cors.originHeader;

  try {
    if (path === "/v1/messages" && method === "POST") {
      const saltCheck = checkRateLimitSalt(env);
      if (!saltCheck.ok) {
        return jsonResponse({ error: saltCheck.error }, saltCheck.status, originHeader);
      }
      const appsCheck = checkAllowedApps(env);
      if (!appsCheck.ok) {
        return jsonResponse({ error: appsCheck.error }, appsCheck.status, originHeader);
      }
      const body = await readBoundedJson(request);
      const input = validateNewMessage(body, appsCheck.apps);
      const deviceCodeHash = await sha256Hex(input.device_code);
      const nowMs = Date.now();
      const limit = await checkPostRateLimit(
        request,
        env,
        input.app,
        deviceCodeHash,
        nowMs,
      );
      if (!limit.allowed) {
        return jsonResponse(
          { error: "rate limit exceeded" },
          429,
          originHeader,
          { "Retry-After": String(limit.retryAfterSeconds ?? 60) },
        );
      }

      const id = generateMessageId(nowMs);
      const createdAt = new Date(nowMs).toISOString();
      const expiresAt = new Date(
        nowMs + retentionDays(env) * 86_400_000,
      ).toISOString();

      await insertMessage(env.DB, {
        id,
        app: input.app,
        deviceCodeHash,
        text: input.text,
        page: input.page,
        appVersion: input.app_version,
        language: input.language,
        replyEmail: input.reply_email,
        createdAt,
        expiresAt,
      });

      return jsonResponse(
        { id, status: "new", created_at: createdAt, expires_at: expiresAt },
        201,
        originHeader,
      );
    }

    if (path === "/v1/messages" && method === "GET") {
      const saltCheck = checkRateLimitSalt(env);
      if (!saltCheck.ok) {
        return jsonResponse({ error: saltCheck.error }, saltCheck.status, originHeader);
      }
      const deviceCode = extractDeviceCode(request, url);
      const deviceCodeHash = await sha256Hex(deviceCode);
      const nowMs = Date.now();
      const limit = await checkGetRateLimit(request, env, deviceCodeHash, nowMs);
      if (!limit.allowed) {
        return jsonResponse(
          { error: "rate limit exceeded" },
          429,
          originHeader,
          { "Retry-After": String(limit.retryAfterSeconds ?? 60) },
        );
      }
      const messages = await listMessagesForDevice(
        env.DB,
        deviceCodeHash,
        new Date(nowMs).toISOString(),
      );
      return jsonResponse({ messages }, 200, originHeader);
    }

    if (path.startsWith("/v1/collector/")) {
      const auth = await checkCollectorBearer(request, env);
      if (!auth.ok) {
        return jsonResponse({ error: auth.error }, auth.status, originHeader);
      }

      if (path === "/v1/collector/messages" && method === "GET") {
        const limit = parseLimit(url);
        const messages = await listUncollectedMessages(
          env.DB,
          limit,
          new Date().toISOString(),
        );
        return jsonResponse({ messages }, 200, originHeader);
      }

      const ackMatch = ACK_ROUTE.exec(path);
      if (ackMatch && ackMatch[1] && method === "POST") {
        const id = validateMessageId(ackMatch[1]);
        const parsed = await readOptionalBoundedJson(request);
        const { task_key } = validateAckBody(parsed);
        const row = await ackMessage(
          env.DB,
          id,
          task_key,
          new Date().toISOString(),
        );
        if (!row) {
          return jsonResponse({ error: "message not found" }, 404, originHeader);
        }
        return jsonResponse(row, 200, originHeader);
      }

      const answerMatch = ANSWER_ROUTE.exec(path);
      if (answerMatch && answerMatch[1] && method === "POST") {
        const id = validateMessageId(answerMatch[1]);
        const parsed = await readBoundedJson(request);
        const { text } = validateAnswerBody(parsed);
        const nowMs = Date.now();
        const nowIso = new Date(nowMs).toISOString();
        const minExpiresAt = new Date(
          nowMs + answerRetentionDays(env) * 86_400_000,
        ).toISOString();
        const row = await answerMessage(
          env.DB,
          id,
          text,
          nowIso,
          minExpiresAt,
        );
        if (!row) {
          return jsonResponse({ error: "message not found" }, 404, originHeader);
        }
        return jsonResponse(row, 200, originHeader);
      }

      if (path === "/v1/collector/purge" && method === "POST") {
        const result = await purgeExpired(env.DB, Date.now());
        return jsonResponse(result, 200, originHeader);
      }

      return jsonResponse({ error: "not found" }, 404, originHeader);
    }

    return jsonResponse({ error: "not found" }, 404, originHeader);
  } catch (error) {
    if (error instanceof HttpError) {
      return jsonResponse(
        { error: error.message },
        error.status,
        originHeader,
      );
    }
    return jsonResponse({ error: "internal error" }, 500, originHeader);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return await handleRequest(request, env);
  },

  async scheduled(_event: ScheduledEvent, env: Env): Promise<void> {
    await purgeExpired(env.DB, Date.now());
  },
};
