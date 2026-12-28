import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare } from "miniflare";
import workerDefault from "./worker";

const TOKEN = "test-collector-token-0123456789abcdef-ghij";
const SALT = "test-rate-limit-salt-0123456789abcdef-klmn";
const WRONG_TOKEN = "wrong-collector-token-0123456789abcdef-xyz";
const DEVICE_A = "devA_0123456789abcdef0123456789abcdef";
const DEVICE_B = "devB_fedcba9876543210fedcba9876543210";

let mf: Miniflare;
let mfUnconfigured: Miniflare;
let baseUrl = "";
let unconfiguredUrl = "";
let persistDir = "";
let persistUnconfigured = "";

function splitSql(sql: string): string[] {
  return sql
    .split(";")
    .map((part) => part.replace(/^--.*$/gm, "").trim())
    .filter((part) => part.length > 0);
}

async function applySchema(instance: Miniflare, workerName: string): Promise<void> {
  const schema = readFileSync(join(import.meta.dir, "../schema.sql"), "utf8");
  const db = await instance.getD1Database("DB", workerName);
  for (const stmt of splitSql(schema)) {
    await db.prepare(stmt).run();
  }
}

async function buildWorkerScript(): Promise<string> {
  const bundle = await Bun.build({
    entrypoints: [join(import.meta.dir, "worker.ts")],
    target: "browser",
    format: "esm",
  });
  if (!bundle.success) {
    throw new Error(`Worker build failed: ${bundle.logs.join("\n")}`);
  }
  return await bundle.outputs[0]!.text();
}

beforeAll(async () => {
  const script = await buildWorkerScript();
  persistDir = mkdtempSync(join(tmpdir(), "cohors-inbox-test-"));
  persistUnconfigured = mkdtempSync(join(tmpdir(), "cohors-inbox-unconf-"));

  mf = new Miniflare({
    resourcePersistencePath: persistDir,
    workers: [
      {
        config: {
          name: "cohors-inbox-test",
          compatibilityDate: "2026-11-01",
          manifest: {
            mainModule: "worker.js",
            modules: { "worker.js": { type: "esm", contents: script } },
          },
          env: {
            DB: { type: "d1", id: "inbox-test" },
            COLLECTOR_TOKEN: { type: "text", value: TOKEN },
            RATE_LIMIT_SALT: { type: "text", value: SALT },
            RETENTION_DAYS: { type: "text", value: "90" },
            ANSWER_RETENTION_DAYS: { type: "text", value: "30" },
            ALLOWED_APPS: { type: "text", value: "app_a,app_b" },
            ALLOWED_ORIGINS: {
              type: "text",
              value: "https://app-a.example,https://app-b.example",
            },
          },
        },
      },
    ],
  });
  await applySchema(mf, "cohors-inbox-test");
  baseUrl = (await mf.ready).origin;

  mfUnconfigured = new Miniflare({
    resourcePersistencePath: persistUnconfigured,
    workers: [
      {
        config: {
          name: "cohors-inbox-unconf",
          compatibilityDate: "2026-11-01",
          manifest: {
            mainModule: "worker.js",
            modules: { "worker.js": { type: "esm", contents: script } },
          },
          env: {
            DB: { type: "d1", id: "inbox-unconf" },
            RETENTION_DAYS: { type: "text", value: "90" },
          },
        },
      },
    ],
  });
  await applySchema(mfUnconfigured, "cohors-inbox-unconf");
  unconfiguredUrl = (await mfUnconfigured.ready).origin;
});

afterAll(async () => {
  await mf?.dispose();
  await mfUnconfigured?.dispose();
  if (persistDir) rmSync(persistDir, { recursive: true, force: true });
  if (persistUnconfigured) rmSync(persistUnconfigured, { recursive: true, force: true });
});

function makeMessage(overrides: Record<string, unknown> = {}) {
  return {
    app: "app_a",
    text: "The button on the page does not respond.",
    page: "/section/item",
    app_version: "1.4.2",
    language: "en",
    reply_email: "reader@example.com",
    device_code: DEVICE_A,
    ...overrides,
  };
}

describe("cohors-inbox Worker + D1", () => {
  test("health returns ok without leaking details", async () => {
    const res = await fetch(`${baseUrl}/v1/health`);
    expect(res.status).toBe(200);
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual({ ok: true });
  });

  test("CORS allows configured origins, allows native no-Origin without ACAO, refuses others", async () => {
    const okPreflight = await fetch(`${baseUrl}/v1/messages`, {
      method: "OPTIONS",
      headers: { Origin: "https://app-a.example" },
    });
    expect(okPreflight.status).toBe(204);
    expect(okPreflight.headers.get("Access-Control-Allow-Origin")).toBe(
      "https://app-a.example",
    );
    expect(okPreflight.headers.get("Vary")).toBe("Origin");

    const badPreflight = await fetch(`${baseUrl}/v1/messages`, {
      method: "OPTIONS",
      headers: { Origin: "https://evil.example" },
    });
    expect(badPreflight.status).toBe(403);
    expect(badPreflight.headers.get("Access-Control-Allow-Origin")).toBeNull();

    const badPost = await fetch(`${baseUrl}/v1/messages`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://evil.example",
      },
      body: JSON.stringify(makeMessage()),
    });
    expect(badPost.status).toBe(403);

    const nativePost = await fetch(`${baseUrl}/v1/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(makeMessage({ app: "app_b", device_code: DEVICE_B })),
    });
    expect(nativePost.status).toBe(201);
    expect(nativePost.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  test("strict schema, configured ALLOWED_APPS, content-type, and body size enforcement", async () => {
    expect(
      (
        await fetch(`${baseUrl}/v1/messages`, {
          method: "POST",
          headers: { "Content-Type": "text/plain" },
          body: JSON.stringify(makeMessage()),
        })
      ).status,
    ).toBe(415);

    expect(
      (
        await fetch(`${baseUrl}/v1/messages`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(makeMessage({ role: "admin" })),
        })
      ).status,
    ).toBe(400);

    expect(
      (
        await fetch(`${baseUrl}/v1/messages`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(makeMessage({ app: "unconfigured_app" })),
        })
      ).status,
    ).toBe(400);

    expect(
      (
        await fetch(`${baseUrl}/v1/messages`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(makeMessage({ device_code: "short" })),
        })
      ).status,
    ).toBe(400);

    expect(
      (
        await fetch(`${baseUrl}/v1/messages`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(makeMessage({ text: "hello\u001b[31mworld" })),
        })
      ).status,
    ).toBe(400);

    expect(
      (
        await fetch(`${baseUrl}/v1/messages`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(makeMessage({ text: "a".repeat(20_000) })),
        })
      ).status,
    ).toBe(413);
  });

  test("missing token, salt, and allowed apps fail closed with 503", async () => {
    expect((await fetch(`${baseUrl}/v1/collector/messages`)).status).toBe(401);
    expect(
      (
        await fetch(`${baseUrl}/v1/collector/messages`, {
          headers: { Authorization: `Bearer ${WRONG_TOKEN}` },
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await fetch(`${unconfiguredUrl}/v1/collector/messages`, {
          headers: { Authorization: `Bearer ${TOKEN}` },
        })
      ).status,
    ).toBe(503);
    expect(
      (
        await fetch(`${unconfiguredUrl}/v1/messages`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(makeMessage()),
        })
      ).status,
    ).toBe(503);
    expect(
      (
        await fetch(`${unconfiguredUrl}/v1/messages`, {
          headers: { "X-Device-Code": DEVICE_A },
        })
      ).status,
    ).toBe(503);
  });

  test("device code isolates sender reads and rejects query string tokens", async () => {
    const dev1 = "dev1_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const dev2 = "dev2_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

    expect(
      (
        await fetch(`${baseUrl}/v1/messages`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(makeMessage({ device_code: dev1, text: "from dev1" })),
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await fetch(`${baseUrl}/v1/messages`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            makeMessage({ app: "app_b", device_code: dev2, text: "from dev2", reply_email: null }),
          ),
        })
      ).status,
    ).toBe(201);

    expect((await fetch(`${baseUrl}/v1/messages?device_code=${dev1}`)).status).toBe(400);
    expect((await fetch(`${baseUrl}/v1/messages`)).status).toBe(401);

    const list1 = await fetch(`${baseUrl}/v1/messages`, {
      headers: { "X-Device-Code": dev1 },
    });
    const body1 = (await list1.json()) as { messages: Record<string, unknown>[] };
    expect(body1.messages).toHaveLength(1);
    expect(body1.messages[0]?.text).toBe("from dev1");
    expect(body1.messages[0]?.reply_email).toBeUndefined();
    expect(body1.messages[0]?.device_code_hash).toBeUndefined();

    const list2 = await fetch(`${baseUrl}/v1/messages`, {
      headers: { Authorization: `Device ${dev2}` },
    });
    const body2 = (await list2.json()) as { messages: Record<string, unknown>[] };
    expect(body2.messages).toHaveLength(1);
    expect(body2.messages[0]?.text).toBe("from dev2");
  });

  test("answering extends retention to at least 30 days after the answer", async () => {
    const dev = "devRet_111111111111111111111111111111";
    const r = await fetch(`${baseUrl}/v1/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(makeMessage({ device_code: dev, text: "retention test" })),
    });
    const created = (await r.json()) as { id: string; expires_at: string };

    const early = await fetch(`${baseUrl}/v1/collector/messages/${created.id}/answer`, {
      method: "POST",
      headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Early answer." }),
    });
    expect(((await early.json()) as { expires_at: string }).expires_at).toBe(created.expires_at);

    const db = await mf.getD1Database("DB", "cohors-inbox-test");
    await db
      .prepare("UPDATE messages SET expires_at = ?1 WHERE id = ?2")
      .bind(new Date(Date.now() + 86_400_000).toISOString(), created.id)
      .run();

    const before = Date.now();
    const late = await fetch(`${baseUrl}/v1/collector/messages/${created.id}/answer`, {
      method: "POST",
      headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Day 89 answer." }),
    });
    const lateBody = (await late.json()) as { expires_at: string };
    expect(Date.parse(lateBody.expires_at)).toBeGreaterThanOrEqual(before + 30 * 86_400_000 - 2000);
  });

  test("scheduled() deletes expired messages and expired rate-limit buckets", async () => {
    const db = await mf.getD1Database("DB", "cohors-inbox-test");
    const expiredId = "msg_000000001_aaaaaaaaaaaaaaaaaaaa";
    const freshId = "msg_000000002_bbbbbbbbbbbbbbbbbbbb";
    await db
      .prepare(
        `INSERT INTO messages (id, app, device_code_hash, text, page, app_version, language, status, created_at, expires_at)
         VALUES (?1, 'app_a', 'h1', 'expired', '/', '1.0', 'en', 'new', '2020-01-01T00:00:00.000Z', '2020-04-01T00:00:00.000Z')`,
      )
      .bind(expiredId)
      .run();
    await db
      .prepare(
        `INSERT INTO messages (id, app, device_code_hash, text, page, app_version, language, status, created_at, expires_at)
         VALUES (?1, 'app_b', 'h2', 'fresh', '/', '1.0', 'en', 'new', '2026-12-28T00:00:00.000Z', '2099-01-01T00:00:00.000Z')`,
      )
      .bind(freshId)
      .run();
    await db
      .prepare("INSERT INTO rate_limits (bucket_key, count, expires_at) VALUES ('old_b', 5, 1)")
      .run();
    await db
      .prepare("INSERT INTO rate_limits (bucket_key, count, expires_at) VALUES ('new_b', 1, 9999999999)")
      .run();

    await workerDefault.scheduled({} as ScheduledEvent, { DB: db });

    expect(await db.prepare("SELECT id FROM messages WHERE id = ?1").bind(expiredId).first()).toBeNull();
    expect(await db.prepare("SELECT id FROM messages WHERE id = ?1").bind(freshId).first()).not.toBeNull();
    expect(await db.prepare("SELECT bucket_key FROM rate_limits WHERE bucket_key = 'old_b'").first()).toBeNull();
    expect(await db.prepare("SELECT bucket_key FROM rate_limits WHERE bucket_key = 'new_b'").first()).not.toBeNull();
    await db.prepare("DELETE FROM messages WHERE id = ?1").bind(freshId).run();
    await db.prepare("DELETE FROM rate_limits WHERE bucket_key = 'new_b'").run();
  });

  test("full collector lifecycle and NAT-safe rate limiting", async () => {
    const sharedIp = "203.0.113.42";
    const noisyDev = "devNoisy_2222222222222222222222222222";
    const otherDev = "devOther_3333333333333333333333333333";

    for (let i = 0; i < 5; i += 1) {
      expect(
        (
          await fetch(`${baseUrl}/v1/messages`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "CF-Connecting-IP": sharedIp },
            body: JSON.stringify(makeMessage({ device_code: noisyDev, text: `msg ${i}` })),
          })
        ).status,
      ).toBe(201);
    }

    expect(
      (
        await fetch(`${baseUrl}/v1/messages`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "CF-Connecting-IP": sharedIp },
          body: JSON.stringify(makeMessage({ device_code: noisyDev, text: "too many" })),
        })
      ).status,
    ).toBe(429);

    const other = await fetch(`${baseUrl}/v1/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": sharedIp },
      body: JSON.stringify(makeMessage({ device_code: otherDev, text: "neighbor" })),
    });
    expect(other.status).toBe(201);
    const { id } = (await other.json()) as { id: string };

    // Ack accepts any valid tracker key format (e.g. PRJA-12) and never regresses answered.
    const ack1 = await fetch(`${baseUrl}/v1/collector/messages/${id}/ack`, {
      method: "POST",
      headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ task_key: "PRJA-12" }),
    });
    expect(((await ack1.json()) as { status: string }).status).toBe("collected");

    const ans = await fetch(`${baseUrl}/v1/collector/messages/${id}/answer`, {
      method: "POST",
      headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Fixed in next release." }),
    });
    expect(((await ans.json()) as { status: string }).status).toBe("answered");

    const ack2 = await fetch(`${baseUrl}/v1/collector/messages/${id}/ack`, {
      method: "POST",
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
    expect(((await ack2.json()) as { status: string }).status).toBe("answered");

    const db = await mf.getD1Database("DB", "cohors-inbox-test");
    const leak = await db
      .prepare("SELECT bucket_key FROM rate_limits WHERE bucket_key LIKE ?1")
      .bind(`%${sharedIp}%`)
      .first();
    expect(leak).toBeNull();
  });
});
