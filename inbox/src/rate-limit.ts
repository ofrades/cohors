import { checkRateLimitSalt, sha256Hex } from "./security";
import type { AppId, Env } from "./types";

interface LimitRule {
  key: string;
  windowSeconds: number;
  max: number;
}

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds?: number;
}

async function ipBucketId(
  request: Request,
  env: Env,
  nowSeconds: number,
): Promise<string | null> {
  const ip = request.headers.get("CF-Connecting-IP")?.trim();
  if (!ip) return null;
  const saltCheck = checkRateLimitSalt(env);
  if (!saltCheck.ok) {
    throw new Error(saltCheck.error);
  }
  const day = new Date(nowSeconds * 1000).toISOString().slice(0, 10);
  const digest = await sha256Hex(`${saltCheck.salt}:${day}:${ip}`);
  return digest.slice(0, 24);
}

async function consumeBucket(
  db: D1Database,
  rule: LimitRule,
  nowSeconds: number,
): Promise<RateLimitResult> {
  const windowIndex = Math.floor(nowSeconds / rule.windowSeconds);
  const bucketKey = `${rule.key}:${windowIndex}`;
  const expiresAt = (windowIndex + 1) * rule.windowSeconds;

  const row = await db
    .prepare(
      `INSERT INTO rate_limits (bucket_key, count, expires_at)
       VALUES (?1, 1, ?2)
       ON CONFLICT (bucket_key) DO UPDATE SET count = count + 1
       RETURNING count`,
    )
    .bind(bucketKey, expiresAt)
    .first<{ count: number }>();

  const count = row?.count ?? 1;
  if (count > rule.max) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, expiresAt - nowSeconds),
    };
  }
  return { allowed: true };
}

/**
 * Rate limiting tuned for shared carrier NAT:
 * - Primary limit: per unguessable device code hash (5 / 10 min, 20 / day).
 * - Secondary limit: per app global burst cap (100 / 10 min, 500 / day).
 * - Tertiary limit: generous per-hashed-IP cap (60 / 10 min) so readers behind
 *   one NAT address do not block each other, while one host minting random
 *   device codes still hits a ceiling.
 */
export async function checkPostRateLimit(
  request: Request,
  env: Env,
  app: AppId,
  deviceCodeHash: string,
  nowMs = Date.now(),
): Promise<RateLimitResult> {
  const nowSeconds = Math.floor(nowMs / 1000);
  const devShort = deviceCodeHash.slice(0, 24);
  const rules: LimitRule[] = [
    { key: `post:dev10m:${devShort}`, windowSeconds: 600, max: 5 },
    { key: `post:dev24h:${devShort}`, windowSeconds: 86_400, max: 20 },
    { key: `post:app10m:${app}`, windowSeconds: 600, max: 100 },
    { key: `post:app24h:${app}`, windowSeconds: 86_400, max: 500 },
  ];
  const ipHash = await ipBucketId(request, env, nowSeconds);
  if (ipHash) {
    rules.push({ key: `post:ip10m:${ipHash}`, windowSeconds: 600, max: 60 });
  }
  for (const rule of rules) {
    const result = await consumeBucket(env.DB, rule, nowSeconds);
    if (!result.allowed) return result;
  }
  return { allowed: true };
}

export async function checkGetRateLimit(
  request: Request,
  env: Env,
  deviceCodeHash: string,
  nowMs = Date.now(),
): Promise<RateLimitResult> {
  const nowSeconds = Math.floor(nowMs / 1000);
  const devShort = deviceCodeHash.slice(0, 24);
  const rules: LimitRule[] = [
    { key: `get:dev10m:${devShort}`, windowSeconds: 600, max: 60 },
  ];
  const ipHash = await ipBucketId(request, env, nowSeconds);
  if (ipHash) {
    rules.push({ key: `get:ip10m:${ipHash}`, windowSeconds: 600, max: 300 });
  }
  for (const rule of rules) {
    const result = await consumeBucket(env.DB, rule, nowSeconds);
    if (!result.allowed) return result;
  }
  return { allowed: true };
}
