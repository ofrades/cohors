// Local workerd + D1 integration suite for the Blood WASM Worker. Never deploys,
// never touches the live inbox: everything runs on a Miniflare instance in a
// temporary directory. Run: node scripts/test-local.mjs  (after scripts/build.sh)
import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare } from "miniflare";

const ROOT = new URL("..", import.meta.url).pathname;
const WASM = readFileSync(join(ROOT, "build/cohors_worker.wasm"));
const LOADER = readFileSync(join(ROOT, "js/worker-entry.mjs"), "utf8").replace('"../build/cohors_worker.wasm"', '"./cohors_worker.wasm"');
const SCHEMA = readFileSync(join(ROOT, "schema.sql"), "utf8");
const VECTORS = JSON.parse(readFileSync(join(ROOT, "wire-vectors.json"), "utf8"));

const hex = (bytes) => Buffer.from(bytes).toString("hex");
const ip = (n) => `203.0.113.${n}`;
const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const lp = (...parts) => Buffer.concat(parts.map((p) => {
  const b = Buffer.from(p, "utf8");
  const n = Buffer.alloc(4);
  n.writeUInt32BE(b.length);
  return Buffer.concat([n, b]);
}));
const REQUEST_KEY = Buffer.from(VECTORS.keys.k1, "hex");
const REQUEST_KEY_2 = Buffer.from(VECTORS.keys.k2, "hex");
const RESPONSE_KEY = Buffer.from(VECTORS.keys.response, "hex");

function signHeaders({ keyId, key, method, target, origin, time, nonce, operation, body }) {
  const base = lp("cohors-req-v1", keyId, origin, method.toUpperCase(), target, String(time), nonce, operation, sha256(body ?? ""));
  return {
    "X-Cohors-Key": keyId,
    "X-Cohors-Time": String(time),
    "X-Cohors-Nonce": nonce,
    "X-Cohors-Operation": operation,
    "X-Cohors-MAC": createHmac("sha256", key).update(base).digest("hex"),
  };
}
const macOf = (headers) => headers["X-Cohors-MAC"];
const expectedResponseMac = (requestMac, status, body) =>
  createHmac("sha256", RESPONSE_KEY).update(lp("cohors-res-v1", requestMac, String(status), sha256(body))).digest("hex");

function wasmImports(bytes) {
  let i = 8;
  const uleb = (at) => { let r = 0; let s = 0; for (;;) { const b = bytes[at++]; r |= (b & 0x7f) << s; s += 7; if (b < 0x80) return [r, at]; } };
  let imports = 0;
  const exports = [];
  while (i < bytes.length) {
    const id = bytes[i++];
    const [len, body] = uleb(i);
    if (id === 2) {
      const [count, j] = uleb(body);
      imports = count;
    }
    if (id === 7) {
      const [count, j0] = uleb(body);
      let j = j0;
      for (let c = 0; c < count; c++) {
        const [l, k] = uleb(j);
        exports.push(Buffer.from(bytes.subarray(k, k + l)).toString());
        const [, next] = uleb(k + l + 1);
        j = next;
      }
    }
    i = body + len;
  }
  return { imports, exports };
}

async function startInstance(name, env, persist) {
  const mf = new Miniflare({
    resourcePersistencePath: persist,
    workers: [{
      config: {
        name,
        compatibilityDate: "2026-11-01",
        manifest: {
          mainModule: "worker.js",
          modulesRoot: "/",
          modules: {
            "worker.js": { type: "esm", contents: LOADER },
            "cohors_worker.wasm": { type: "wasm", contents: WASM },
          },
        },
        env: {
          DB: { type: "d1", id: `${name}-db` },
          ...Object.fromEntries(Object.entries(env).map(([k, v]) => [k, { type: "text", value: v }])),
        },
      },
    }],
  });
  const db = await mf.getD1Database("DB", name);
  for (const stmt of SCHEMA.split(";").map((s) => s.replace(/^--.*$/gm, "").trim()).filter(Boolean)) {
    await db.prepare(stmt).run();
  }
  const origin = (await mf.ready).origin;
  return { mf, db, origin, name };
}

const results = [];
async function test(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`ok   ${name}`);
  } catch (e) {
    results.push({ name, ok: false, error: e });
    console.log(`FAIL ${name}\n     ${e?.stack ?? e}`);
  }
}

const SALT = "test-rate-limit-salt-0123456789abcdef-klmn";
const ENV = {
  COLLECTOR_KEYS: `k1:${hex(REQUEST_KEY)},k2:${hex(REQUEST_KEY_2)}`,
  COLLECTOR_RESPONSE_KEY: hex(RESPONSE_KEY),
  RATE_LIMIT_SALT: SALT,
  RETENTION_DAYS: "90",
  ANSWER_RETENTION_DAYS: "30",
  ALLOWED_APPS: "app_a,app_b",
  ALLOWED_ORIGINS: "https://app-a.example,https://app-b.example",
};
const message = (overrides = {}) => ({
  app: "app_a",
  text: "The button on the page does not respond.",
  page: "/section/item",
  app_version: "1.4.2",
  language: "en",
  reply_email: "reader@example.com",
  device_code: `dev${randomBytes(16).toString("hex")}_0123456789abcdef`,
  ...overrides,
});
const post = (origin, body, headers = {}) => fetch(`${origin}/v1/messages`, {
  method: "POST",
  headers: { "Content-Type": "application/json", ...headers },
  body: typeof body === "string" ? body : JSON.stringify(body),
});
let opCounter = 0;
let lastSign = {};
function signed(origin, method, path, { keyId = "k1", key = REQUEST_KEY, body = "", time = Math.floor(Date.now() / 1000), nonce = randomBytes(16).toString("hex"), operation = `op-${++opCounter}-${randomBytes(8).toString("hex")}`, headers = {} } = {}) {
  const target = path.startsWith("/") ? path : `/${path}`;
  lastSign = signHeaders({ keyId, key, method, target, origin, time, nonce, operation, body });
  return fetch(`${origin}${target}`, {
    method,
    headers: { ...lastSign, ...(body ? { "Content-Type": "application/json" } : {}), ...headers },
    body: body || undefined,
  });
}

const persist = mkdtempSync(join(tmpdir(), "cohors-worker-test-"));
const main = await startInstance("cohors-wasm-test", ENV, persist);
const bare = await startInstance("cohors-wasm-bare", { RETENTION_DAYS: "90" }, mkdtempSync(join(tmpdir(), "cohors-worker-bare-")));
const rotated = await startInstance("cohors-wasm-rotated", { ...ENV, COLLECTOR_KEYS: `k2:${hex(REQUEST_KEY_2)}` }, mkdtempSync(join(tmpdir(), "cohors-worker-rotated-")));
const priv = await startInstance("cohors-wasm-priv", ENV, mkdtempSync(join(tmpdir(), "cohors-worker-priv-")));
const { origin, db } = main;

try {
  await test("wasm module has zero imports, the expected exports and stays under 300 KiB", () => {
    const { imports, exports } = wasmImports(new Uint8Array(WASM));
    assert.equal(imports, 0);
    for (const name of ["cw_start", "cw_resume", "cw_close", "cw_scheduled", "cw_root", "memory", "blood_alloc", "blood_free"]) assert.ok(exports.includes(name), `missing export ${name}`);
    assert.ok(WASM.byteLength < 300 * 1024, `${WASM.byteLength} bytes`);
  });

  await test("GET /v1/health is public, exact and bypasses CORS", async () => {
    const res = await fetch(`${origin}/v1/health`, { headers: { Origin: "https://evil.example" } });
    assert.equal(res.status, 200);
    assert.equal(await res.text(), '{"ok":true}');
    assert.equal(res.headers.get("X-Content-Type-Options"), "nosniff");
    assert.equal(res.headers.get("Cache-Control"), "no-store");
    assert.equal(res.headers.get("Referrer-Policy"), "no-referrer");
    assert.equal(res.headers.get("Content-Security-Policy"), "default-src 'none'; frame-ancestors 'none'");
    assert.equal(res.headers.get("Content-Type"), "application/json; charset=utf-8");
    assert.equal(res.headers.get("Access-Control-Allow-Origin"), null);
  });

  await test("OPTIONS preflight for allowlisted origins, 403 for others, native callers pass", async () => {
    const ok = await fetch(`${origin}/v1/messages`, { method: "OPTIONS", headers: { Origin: "https://app-a.example" } });
    assert.equal(ok.status, 204);
    assert.equal(ok.headers.get("Access-Control-Allow-Origin"), "https://app-a.example");
    assert.equal(ok.headers.get("Vary"), "Origin");
    assert.equal(ok.headers.get("Access-Control-Allow-Methods"), "GET, POST, OPTIONS");
    assert.equal(ok.headers.get("Access-Control-Allow-Headers"), "Content-Type, Authorization, X-Device-Code");
    assert.equal(ok.headers.get("Access-Control-Max-Age"), "600");
    const bad = await fetch(`${origin}/v1/messages`, { method: "OPTIONS", headers: { Origin: "https://evil.example" } });
    assert.equal(bad.status, 403);
    assert.equal(bad.headers.get("Access-Control-Allow-Origin"), null);
    const badPost = await post(origin, message(), { Origin: "https://evil.example" });
    assert.equal(badPost.status, 403);
    const okPost = await post(origin, message({ app: "app_b" }), { Origin: "https://app-b.example" });
    assert.equal(okPost.status, 201);
    assert.equal(okPost.headers.get("Access-Control-Allow-Origin"), "https://app-b.example");
    const native = await post(origin, message());
    assert.equal(native.status, 201);
    assert.equal(native.headers.get("Access-Control-Allow-Origin"), null);
  });

  await test("POST /v1/messages validates strictly and returns the public 201 shape", async () => {
    assert.equal((await post(origin, message(), { "Content-Type": "text/plain" })).status, 415);
    assert.equal((await post(origin, message({ role: "admin" }))).status, 400);
    assert.equal((await post(origin, message({ app: "unconfigured_app" }))).status, 400);
    assert.equal((await post(origin, message({ device_code: "short" }))).status, 400);
    assert.equal((await post(origin, message({ text: "hello\u001b[31mworld" }))).status, 400);
    assert.equal((await post(origin, message({ language: "english-is-not-a-tag!" }))).status, 400);
    assert.equal((await post(origin, message({ reply_email: "not an email" }))).status, 400);
    assert.equal((await post(origin, message({ text: 42 }))).status, 400);
    assert.equal((await post(origin, [1, 2])).status, 400);
    assert.equal((await post(origin, "{not json")).status, 400);
    assert.equal((await post(origin, "")).status, 400);
    const big = await post(origin, message({ text: "a".repeat(20_000) }));
    assert.equal(big.status, 413);
    assert.equal(big.headers.get("Content-Type"), "application/json; charset=utf-8");
    const chunked = await fetch(`${origin}/v1/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: ReadableStream.from([JSON.stringify(message({ text: "b".repeat(20_000) }))]),
      duplex: "half",
    });
    assert.equal(chunked.status, 413);
    const badUtf8 = await fetch(`${origin}/v1/messages`, { method: "POST", headers: { "Content-Type": "application/json" }, body: new Uint8Array([0xff, 0xfe, 0x7b, 0x7d]) });
    assert.equal(badUtf8.status, 400);
    const ok = await post(origin, message({ text: "  Padded  ", reply_email: null }));
    assert.equal(ok.status, 201);
    const created = await ok.json();
    assert.match(created.id, /^msg_[a-z0-9]{9}_[0-9a-f]{20}$/);
    assert.equal(created.status, "new");
    assert.ok(Date.parse(created.created_at) > Date.now() - 60_000);
    assert.ok(Math.abs(Date.parse(created.expires_at) - Date.parse(created.created_at) - 90 * 86_400_000) < 2000);
    const row = await db.prepare("SELECT text, reply_email, device_code_hash FROM messages WHERE id = ?1").bind(created.id).first();
    assert.equal(row.text, "Padded");
    assert.equal(row.reply_email, null);
    assert.match(row.device_code_hash, /^[0-9a-f]{64}$/);
  });

  await test("missing keys, salt and apps fail closed with 503", async () => {
    assert.equal((await signed(bare.origin, "GET", "/v1/collector/messages")).status, 503);
    assert.equal((await post(bare.origin, message())).status, 503);
    assert.equal((await fetch(`${bare.origin}/v1/messages`, { headers: { "X-Device-Code": message().device_code } })).status, 503);
    assert.equal((await fetch(`${origin}/v1/nope`)).status, 404);
  });

  await test("device code isolates sender reads; query-string tokens are refused", async () => {
    const dev1 = `dev1_${randomBytes(14).toString("hex")}`;
    const dev2 = `dev2_${randomBytes(14).toString("hex")}`;
    assert.equal((await post(origin, message({ device_code: dev1, text: "from dev1" }))).status, 201);
    assert.equal((await post(origin, message({ app: "app_b", device_code: dev2, text: "from dev2", reply_email: null }))).status, 201);
    assert.equal((await fetch(`${origin}/v1/messages?device_code=${dev1}`)).status, 400);
    assert.equal((await fetch(`${origin}/v1/messages?code=${dev1}`)).status, 400);
    assert.equal((await fetch(`${origin}/v1/messages`)).status, 401);
    assert.equal((await fetch(`${origin}/v1/messages`, { headers: { "X-Device-Code": "short" } })).status, 400);
    const list1 = await (await fetch(`${origin}/v1/messages`, { headers: { "X-Device-Code": dev1 } })).json();
    assert.equal(list1.messages.length, 1);
    assert.equal(list1.messages[0].text, "from dev1");
    assert.equal(list1.messages[0].reply_email, undefined);
    assert.equal(list1.messages[0].device_code_hash, undefined);
    const list2 = await (await fetch(`${origin}/v1/messages`, { headers: { Authorization: `Device ${dev2}` } })).json();
    assert.equal(list2.messages.length, 1);
    assert.equal(list2.messages[0].text, "from dev2");
  });

  await test("all public rate-limit buckets enforce with 429 and Retry-After", async () => {
    const noisy = `noisy_${randomBytes(14).toString("hex")}`;
    for (let i = 0; i < 5; i++) assert.equal((await post(origin, message({ device_code: noisy, text: `m${i}` }), { "CF-Connecting-IP": ip(1) })).status, 201);
    const sixth = await post(origin, message({ device_code: noisy }), { "CF-Connecting-IP": ip(2) });
    assert.equal(sixth.status, 429);
    const retry = Number(sixth.headers.get("Retry-After"));
    assert.ok(retry >= 1 && retry <= 600, `Retry-After ${retry}`);
    assert.equal((await sixth.json()).error, "rate limit exceeded");
    // Another device behind the same address is not blocked by the device bucket.
    const fresh = `fresh_${randomBytes(14).toString("hex")}`;
    assert.equal((await post(origin, message({ device_code: fresh }), { "CF-Connecting-IP": ip(1) })).status, 201);
    // IP bucket: 60 per 10 minutes; the first address already used 5 + 1.
    let ipPosts = 0;
    while (ipPosts < 60) {
      const dev = `ipd_${randomBytes(14).toString("hex")}`;
      for (let i = 0; i < 5 && ipPosts < 60; i++) {
        assert.equal((await post(origin, message({ device_code: dev, text: "x" }), { "CF-Connecting-IP": ip(3) })).status, 201);
        ipPosts++;
      }
    }
    const blocked = await post(origin, message({ device_code: `ipnew_${randomBytes(14).toString("hex")}` }), { "CF-Connecting-IP": ip(3) });
    assert.equal(blocked.status, 429);
    const row = await db.prepare("SELECT bucket_key FROM rate_limits WHERE bucket_key LIKE 'post:ip10m:%'").first();
    assert.ok(row && !row.bucket_key.includes("203.0.113"), "raw IP leaked into a bucket key");
    // App bucket: 100 per 10 minutes across every device of one app.
    const used = async (app) => (await db.prepare("SELECT sum(count) AS c FROM rate_limits WHERE bucket_key LIKE ?1").bind(`post:app10m:${app}:%`).first()).c;
    const appBefore = await used("app_b");
    for (let i = appBefore; i < 100; i++) {
      const dev = `appd_${randomBytes(14).toString("hex")}`;
      assert.equal((await post(origin, message({ app: "app_b", device_code: dev, text: "x" }), { "CF-Connecting-IP": ip(200 + (i % 50)) })).status, 201);
    }
    assert.equal((await post(origin, message({ app: "app_b", device_code: `appnew_${randomBytes(14).toString("hex")}` }), { "CF-Connecting-IP": ip(99) })).status, 429);
    assert.equal(await used("app_b"), 101, "the refusing bucket still counts the attempt");
    assert.equal((await post(origin, message({ app: "app_a", device_code: `appa_${randomBytes(14).toString("hex")}` }), { "CF-Connecting-IP": ip(3) })).status, 429, "app_a is fine, the address is spent");
    assert.equal((await post(origin, message({ app: "app_a", device_code: `appa_${randomBytes(14).toString("hex")}` }), { "CF-Connecting-IP": ip(99) })).status, 201);
    // Reads: 60 per 10 minutes per device.
    const reader = `reader_${randomBytes(14).toString("hex")}`;
    for (let i = 0; i < 60; i++) assert.equal((await fetch(`${origin}/v1/messages`, { headers: { "X-Device-Code": reader } })).status, 200);
    const limited = await fetch(`${origin}/v1/messages`, { headers: { "X-Device-Code": reader } });
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get("Retry-After")) >= 1);
    // Reads per IP: 300 per 10 minutes.
    const otherReader = `reader_${randomBytes(14).toString("hex")}`;
    assert.equal((await fetch(`${origin}/v1/messages`, { headers: { "X-Device-Code": otherReader, "CF-Connecting-IP": ip(9) } })).status, 200);
  });

  const submitted = [];
  await test("private collector protocol: signed reads and writes, verified responses", async () => {
    for (let i = 0; i < 3; i++) {
      const dev = `col_${i}_${randomBytes(14).toString("hex")}`;
      const r = await post(priv.origin, message({ device_code: dev, text: `collector ${i}`, reply_email: i === 1 ? "a@b.co" : null }), { "CF-Connecting-IP": ip(220) });
      assert.equal(r.status, 201);
      submitted.push(await r.json());
    }
    const list = await signed(priv.origin, "GET", "/v1/collector/messages?limit=2");
    assert.equal(list.status, 200);
    const listBody = await list.text();
    assert.equal(list.headers.get("X-Cohors-MAC"), expectedResponseMac(lastSign["X-Cohors-MAC"], 200, listBody));
    const parsed = JSON.parse(listBody);
    assert.equal(parsed.messages.length, 2);
    assert.ok(parsed.messages[0].created_at <= parsed.messages[1].created_at, "oldest first");
    assert.deepEqual(Object.keys(parsed.messages[0]), ["id", "app", "text", "page", "app_version", "language", "reply_email", "created_at", "expires_at"]);
    assert.equal(parsed.messages[0].text, "collector 0");
    const all = await (await signed(priv.origin, "GET", "/v1/collector/messages?limit=500")).json();
    assert.ok(all.messages.length <= 100);
    assert.equal((await signed(priv.origin, "GET", "/v1/collector/messages?limit=0")).status, 400);
    assert.equal((await signed(priv.origin, "GET", "/v1/collector/messages?limit=abc")).status, 400);
    assert.equal((await signed(priv.origin, "GET", "/v1/collector/messages?limit=1.5")).status, 400);
    // ack: idempotent, never regresses answered, optional task key.
    const id = submitted[0].id;
    const op = `ack-${randomBytes(8).toString("hex")}`;
    const ack1 = await signed(priv.origin, "POST", `/v1/collector/messages/${id}/ack`, { operation: op, body: JSON.stringify({ task_key: "PRJA-12" }) });
    assert.equal(ack1.status, 200, await ack1.clone().text());
    const ackBody = await ack1.text();
    assert.deepEqual(JSON.parse(ackBody), { id, status: "collected", collected_at: JSON.parse(ackBody).collected_at, task_key: "PRJA-12" });
    assert.equal(ack1.headers.get("X-Cohors-MAC"), expectedResponseMac(lastSign["X-Cohors-MAC"], 200, ackBody));
    const ackAgain = await signed(priv.origin, "POST", `/v1/collector/messages/${id}/ack`, { operation: op, body: JSON.stringify({ task_key: "PRJA-99" }) });
    assert.equal(ackAgain.status, 409, "same operation, changed input");
    const ackNew = await signed(priv.origin, "POST", `/v1/collector/messages/${id}/ack`);
    assert.equal(ackNew.status, 200);
    assert.equal((await ackNew.json()).task_key, "PRJA-12", "COALESCE keeps the first key");
    const answer = await signed(priv.origin, "POST", `/v1/collector/messages/${id}/answer`, { body: JSON.stringify({ text: "Fixed in next release." }) });
    assert.equal(answer.status, 200);
    const answered = await answer.json();
    assert.equal(answered.status, "answered");
    assert.equal(answered.expires_at, submitted[0].expires_at);
    const ackAfter = await signed(priv.origin, "POST", `/v1/collector/messages/${id}/ack`, { body: JSON.stringify({ task_key: "PRJA-13" }) });
    assert.equal((await ackAfter.json()).status, "answered", "ack never regresses answered");
    assert.equal((await signed(priv.origin, "POST", `/v1/collector/messages/${id}/answer`, { body: JSON.stringify({ text: "" }) })).status, 400);
    assert.equal((await signed(priv.origin, "POST", `/v1/collector/messages/${id}/answer`, { body: JSON.stringify({ text: "x", extra: 1 }) })).status, 400);
    assert.equal((await signed(priv.origin, "POST", `/v1/collector/messages/${id}/ack`, { body: JSON.stringify({ task_key: "nope" }) })).status, 400);
    assert.equal((await signed(priv.origin, "POST", "/v1/collector/messages/not-an-id/ack")).status, 400);
    assert.equal((await signed(priv.origin, "POST", "/v1/collector/messages/msg_000000001_aaaaaaaaaaaaaaaaaaaa/ack")).status, 404);
    assert.equal((await signed(priv.origin, "GET", "/v1/collector/nope")).status, 404);
    // Answering extends retention to at least ANSWER_RETENTION_DAYS after answered_at.
    const id2 = submitted[1].id;
    await priv.db.prepare("UPDATE messages SET expires_at = ?1 WHERE id = ?2").bind(new Date(Date.now() + 86_400_000).toISOString(), id2).run();
    const before = Date.now();
    const late = await signed(priv.origin, "POST", `/v1/collector/messages/${id2}/answer`, { body: JSON.stringify({ text: "Day 89 answer." }) });
    const lateBody = await late.json();
    assert.ok(Date.parse(lateBody.expires_at) >= before + 30 * 86_400_000 - 2000);
    // Only required fields leave the Worker.
    assert.deepEqual(Object.keys(lateBody), ["id", "status", "answered_at", "expires_at"]);
  });

  await test("lost reply: a retry with a fresh nonce and the same operation returns the stored result", async () => {
    const id = submitted[2].id;
    const op = `lost-${randomBytes(8).toString("hex")}`;
    const first = await signed(priv.origin, "POST", `/v1/collector/messages/${id}/answer`, { operation: op, body: JSON.stringify({ text: "First answer." }) });
    assert.equal(first.status, 200);
    const firstBody = await first.text();
    const replay = await signed(priv.origin, "POST", `/v1/collector/messages/${id}/answer`, { operation: op, body: JSON.stringify({ text: "Different answer." }) });
    assert.equal(replay.status, 409);
    const retry = await signed(priv.origin, "POST", `/v1/collector/messages/${id}/answer`, { operation: op, body: JSON.stringify({ text: "First answer." }) });
    assert.equal(retry.status, 200);
    assert.equal(await retry.text(), firstBody);
    const row = await priv.db.prepare("SELECT answer_text FROM messages WHERE id = ?1").bind(id).first();
    assert.equal(row.answer_text, "First answer.");
    const receipts = await priv.db.prepare("SELECT count(*) AS n FROM collector_receipts WHERE operation_id = ?1").bind(op).first();
    assert.equal(receipts.n, 1);
    // Reusing an operation ID on another target is refused too.
    const elsewhere = await signed(priv.origin, "POST", `/v1/collector/messages/${submitted[1].id}/ack`, { operation: op });
    assert.equal(elsewhere.status, 409);
  });

  await test("absent, malformed, tampered, stale, replayed and bearer credentials are refused before SQL", async () => {
    const nonceCount = async () => (await db.prepare("SELECT count(*) AS n FROM collector_nonces").first()).n;
    const path = "/v1/collector/messages";
    assert.equal((await fetch(`${origin}${path}`)).status, 401);
    assert.equal((await fetch(`${origin}${path}`, { headers: { Authorization: "Bearer test-collector-token-0123456789abcdef-ghij" } })).status, 401);
    assert.equal((await signed(origin, "GET", path, { key: Buffer.from(VECTORS.keys.response, "hex") })).status, 401, "wrong key");
    assert.equal((await signed(origin, "GET", path, { keyId: "k9" })).status, 401, "unknown key id");
    assert.equal((await signed(origin, "GET", path, { time: Math.floor(Date.now() / 1000) - 120 })).status, 401, "stale");
    assert.equal((await signed(origin, "GET", path, { time: Math.floor(Date.now() / 1000) + 120 })).status, 401, "future");
    assert.equal((await signed(origin, "GET", path, { time: `0${Math.floor(Date.now() / 1000)}` })).status, 401, "ambiguous time");
    const tampered = await signed(origin, "GET", path, { headers: { "X-Cohors-MAC": "00".repeat(32) } });
    assert.equal(tampered.status, 401, "tampered MAC");
    const upper = await signed(origin, "GET", path, { headers: { "X-Cohors-Nonce": randomBytes(16).toString("hex").toUpperCase() } });
    assert.equal(upper.status, 401, "ambiguous nonce");
    const dup = new Headers(signHeaders({ keyId: "k1", key: REQUEST_KEY, method: "GET", target: path, origin, time: Math.floor(Date.now() / 1000), nonce: randomBytes(16).toString("hex"), operation: "dup-header-1", body: "" }));
    dup.append("X-Cohors-Key", "k2");
    const dupHeader = await fetch(`${origin}${path}`, { headers: dup });
    assert.equal(dupHeader.status, 401, "duplicate header");
    const signedBearer = await signed(origin, "GET", path, { headers: { Authorization: `Bearer ${hex(REQUEST_KEY)}` } });
    assert.equal(signedBearer.status, 401, "bearer refused even beside a valid signature");
    // Signed for one request but sent as another: method, target, body, nonce.
    const now = Math.floor(Date.now() / 1000);
    const nonce = randomBytes(16).toString("hex");
    const base = { keyId: "k1", key: REQUEST_KEY, method: "GET", target: path, origin, time: now, nonce, operation: "tamper-1", body: "" };
    const ok = await fetch(`${origin}${path}`, { headers: signHeaders(base) });
    assert.equal(ok.status, 200);
    const otherMethod = await fetch(`${origin}${path}`, { method: "POST", headers: signHeaders(base) });
    assert.equal(otherMethod.status, 401, "method tampered");
    const otherTarget = await fetch(`${origin}${path}?limit=1`, { headers: signHeaders({ ...base, nonce: randomBytes(16).toString("hex") }) });
    assert.equal(otherTarget.status, 401, "target tampered");
    const otherNonce = await fetch(`${priv.origin}${path}`, { headers: { ...signHeaders(base), "X-Cohors-Nonce": randomBytes(16).toString("hex") } });
    assert.equal(otherNonce.status, 401, "nonce not the signed one");
    const bodyTampered = await signed(origin, "POST", `/v1/collector/messages/${submitted[0].id}/ack`, { body: JSON.stringify({ task_key: "PRJA-12" }), headers: { "X-Cohors-MAC": signHeaders({ keyId: "k1", key: REQUEST_KEY, method: "POST", target: `/v1/collector/messages/${submitted[0].id}/ack`, origin, time: now, nonce: randomBytes(16).toString("hex"), operation: "tamper-2", body: "" })["X-Cohors-MAC"] } });
    assert.equal(bodyTampered.status, 401, "body tampered");
    const replay = await fetch(`${origin}${path}`, { headers: signHeaders(base) });
    assert.equal(replay.status, 401, "replay inside the window");
    const rows = await db.prepare("SELECT count(*) AS n FROM collector_nonces WHERE key_id = 'k1' AND nonce = ?1").bind(nonce).first();
    assert.equal(rows.n, 1, "one nonce row, one use");
  });

  await test("key rotation: the overlap accepts both keys, retirement refuses the old one", async () => {
    assert.equal((await signed(origin, "GET", "/v1/collector/messages", { keyId: "k2", key: REQUEST_KEY_2 })).status, 200);
    assert.equal((await signed(rotated.origin, "GET", "/v1/collector/messages", { keyId: "k2", key: REQUEST_KEY_2 })).status, 200);
    assert.equal((await signed(rotated.origin, "GET", "/v1/collector/messages", { keyId: "k1", key: REQUEST_KEY })).status, 401);
  });

  await test("nonce races admit exactly one; duplicate operations mutate once", async () => {
    const dev = `race_${randomBytes(14).toString("hex")}`;
    const created = await (await post(priv.origin, message({ device_code: dev, text: "race me" }), { "CF-Connecting-IP": ip(230) })).json();
    const shared = { time: Math.floor(Date.now() / 1000), nonce: randomBytes(16).toString("hex"), operation: "race-nonce-1", body: JSON.stringify({ task_key: "PRJA-21" }) };
    const target = `/v1/collector/messages/${created.id}/ack`;
    const pair = await Promise.all([1, 2].map(() => signed(priv.origin, "POST", target, shared)));
    assert.deepEqual(pair.map((r) => r.status).sort(), [200, 401]);
    const op = `race-op-${randomBytes(8).toString("hex")}`;
    const acks = await Promise.all([1, 2, 3].map(() => signed(priv.origin, "POST", target, { operation: op, body: JSON.stringify({ task_key: "PRJA-22" }) })));
    assert.deepEqual(acks.map((r) => r.status), [200, 200, 200]);
    const bodies = await Promise.all(acks.map((r) => r.text()));
    assert.equal(new Set(bodies).size, 1, "all callers read the one stored result");
    const receipts = await priv.db.prepare("SELECT count(*) AS n FROM collector_receipts WHERE operation_id = ?1").bind(op).first();
    assert.equal(receipts.n, 1);
    const answers = await Promise.all([1, 2, 3].map((i) => signed(priv.origin, "POST", `/v1/collector/messages/${created.id}/answer`, { operation: `${op}-ans`, body: JSON.stringify({ text: "same answer" }) })));
    assert.deepEqual(answers.map((r) => r.status), [200, 200, 200]);
    assert.equal(new Set(await Promise.all(answers.map((r) => r.text()))).size, 1);
    const stored = await priv.db.prepare("SELECT answer_text, answered_at FROM messages WHERE id = ?1").bind(created.id).first();
    assert.equal(stored.answer_text, "same answer");
  });

  await test("concurrent callers never share request state", async () => {
    const devices = Array.from({ length: 12 }, (_, i) => `conc_${i}_${randomBytes(14).toString("hex")}`);
    const texts = devices.map((_, i) => `concurrent message ${i}`);
    const posts = await Promise.all(devices.map((dev, i) => post(priv.origin, message({ device_code: dev, text: texts[i], app: i % 2 ? "app_a" : "app_b" }), { "CF-Connecting-IP": ip(240 + i) })));
    for (const r of posts) assert.equal(r.status, 201, await r.clone().text());
    const created = await Promise.all(posts.map((r) => r.json()));
    for (const c of created) {
      const row = await priv.db.prepare("SELECT text, app, device_code_hash FROM messages WHERE id = ?1").bind(c.id).first();
      assert.ok(texts.includes(row.text), `message ${c.id} carries another request's text`);
      assert.equal(row.app, texts.indexOf(row.text) % 2 ? "app_a" : "app_b");
    }
    const lists = await Promise.all(devices.map((dev) => fetch(`${priv.origin}/v1/messages`, { headers: { "X-Device-Code": dev, "CF-Connecting-IP": ip(250) } }).then((r) => r.json())));
    lists.forEach((list, i) => {
      assert.equal(list.messages.length, 1);
      assert.equal(list.messages[0].text, texts[i], `device ${i} saw another device's message`);
    });
    const mixed = await Promise.all([
      ...devices.slice(0, 6).map((dev) => fetch(`${priv.origin}/v1/messages`, { headers: { "X-Device-Code": dev, "CF-Connecting-IP": ip(251) } }).then((r) => r.json())),
      ...[0, 1, 2, 3, 4, 5].map(() => signed(priv.origin, "GET", "/v1/collector/messages").then((r) => r.json())),
      fetch(`${priv.origin}/v1/health`).then((r) => r.json()),
    ]);
    mixed.slice(0, 6).forEach((list, i) => assert.equal(list.messages[0].text, texts[i]));
    mixed.slice(6, 12).forEach((list) => assert.ok(Array.isArray(list.messages)));
    assert.deepEqual(mixed[12], { ok: true });
  });

  await test("purge: private route and scheduled() delete expired messages, buckets, nonces and receipts", async () => {
    const past = new Date(Date.now() - 86_400_000).toISOString();
    const future = new Date(Date.now() + 86_400_000 * 10).toISOString();
    await db.prepare("INSERT INTO messages (id, app, device_code_hash, text, page, app_version, language, status, created_at, expires_at) VALUES ('msg_000000001_aaaaaaaaaaaaaaaaaaaa', 'app_a', 'h1', 'expired', '/', '1.0', 'en', 'new', '2020-01-01T00:00:00.000Z', ?1)").bind(past).run();
    await db.prepare("INSERT INTO messages (id, app, device_code_hash, text, page, app_version, language, status, created_at, expires_at) VALUES ('msg_000000002_bbbbbbbbbbbbbbbbbbbb', 'app_b', 'h2', 'fresh', '/', '1.0', 'en', 'new', '2026-12-28T00:00:00.000Z', ?1)").bind(future).run();
    await db.prepare("INSERT INTO rate_limits (bucket_key, count, expires_at) VALUES ('old_b', 5, 1)").run();
    await db.prepare("INSERT INTO rate_limits (bucket_key, count, expires_at) VALUES ('new_b', 1, 9999999999)").run();
    await db.prepare("INSERT INTO collector_nonces (key_id, nonce, expires_at) VALUES ('k1', 'deadbeef', 1)").run();
    await db.prepare("INSERT INTO collector_nonces (key_id, nonce, expires_at) VALUES ('k1', 'livebeef', 9999999999)").run();
    await db.prepare("INSERT INTO collector_receipts (operation_id, request_digest, result_json, expires_at) VALUES ('old-op', 'd', '{}', ?1)").bind(past).run();
    await db.prepare("INSERT INTO collector_receipts (operation_id, request_digest, result_json, expires_at) VALUES ('new-op', 'd', '{}', ?1)").bind(future).run();
    const purge = await signed(origin, "POST", "/v1/collector/purge");
    assert.equal(purge.status, 200);
    const body = await purge.json();
    assert.equal(body.deleted_messages, 1);
    assert.equal(body.deleted_rate_limits, 1);
    assert.equal(purge.headers.get("X-Cohors-MAC"), expectedResponseMac(lastSign["X-Cohors-MAC"], 200, JSON.stringify(body)));
    assert.equal(await db.prepare("SELECT id FROM messages WHERE id = 'msg_000000001_aaaaaaaaaaaaaaaaaaaa'").first(), null);
    assert.ok(await db.prepare("SELECT id FROM messages WHERE id = 'msg_000000002_bbbbbbbbbbbbbbbbbbbb'").first());
    assert.equal(await db.prepare("SELECT bucket_key FROM rate_limits WHERE bucket_key = 'old_b'").first(), null);
    assert.ok(await db.prepare("SELECT bucket_key FROM rate_limits WHERE bucket_key = 'new_b'").first());
    assert.equal(await db.prepare("SELECT nonce FROM collector_nonces WHERE nonce = 'deadbeef'").first(), null);
    assert.ok(await db.prepare("SELECT nonce FROM collector_nonces WHERE nonce = 'livebeef'").first());
    assert.equal(await db.prepare("SELECT operation_id FROM collector_receipts WHERE operation_id = 'old-op'").first(), null);
    assert.ok(await db.prepare("SELECT operation_id FROM collector_receipts WHERE operation_id = 'new-op'").first());
    await db.prepare("INSERT INTO messages (id, app, device_code_hash, text, page, app_version, language, status, created_at, expires_at) VALUES ('msg_000000003_ccccccccccccccccccc', 'app_a', 'h3', 'expired', '/', '1.0', 'en', 'new', '2020-01-01T00:00:00.000Z', ?1)").bind(past).run();
    await (await main.mf.getWorker()).scheduled();
    assert.equal(await db.prepare("SELECT id FROM messages WHERE id = 'msg_000000003_ccccccccccccccccccc'").first(), null);
    assert.ok(await db.prepare("SELECT id FROM messages WHERE id = 'msg_000000002_bbbbbbbbbbbbbbbbbbbb'").first());
    assert.equal((await fetch(`${origin}/v1/collector/purge`, { method: "POST" })).status, 401, "purge needs authentication over HTTP");
  });

  await test("nothing sensitive reaches the logs", async () => {
    const secrets = [hex(REQUEST_KEY), hex(REQUEST_KEY_2), hex(RESPONSE_KEY), SALT, "concurrent message 3", submitted[0].id];
    const lines = [];
    const orig = { log: console.log, error: console.error, warn: console.warn };
    for (const k of Object.keys(orig)) console[k] = (...a) => lines.push(a.map(String).join(" "));
    try {
      await post(origin, message({ text: "log me not" }));
      await signed(origin, "GET", "/v1/collector/messages");
      await (await main.mf.getWorker()).scheduled();
    } finally {
      for (const k of Object.keys(orig)) console[k] = orig[k];
    }
    for (const line of lines) for (const s of secrets) assert.ok(!line.includes(s), `log leaked: ${line}`);
  });
} finally {
  await main.mf.dispose();
  await bare.mf.dispose();
  await rotated.mf.dispose();
  await priv.mf.dispose();
  rmSync(persist, { recursive: true, force: true });
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
