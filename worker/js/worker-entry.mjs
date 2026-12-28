// Thin Cloudflare Worker host adapter for the Blood wasm32-unknown-unknown cdylib
// (`cohors_worker.wasm`, zero imports). It frames each request for `cw_start`,
// runs the `SQL` steps as D1 batches until a `REPLY` comes back, and reads the
// body with a strict 16 KiB streaming cap. No application logic lives here.
import wasmModule from "../build/cohors_worker.wasm";

const MAX_BODY = 16 * 1024;
const MAX_STEPS = 24;
const te = new TextEncoder();
const td = new TextDecoder("utf-8", { fatal: true });

async function readCapped(request) {
  const declared = request.headers.get("Content-Length");
  if (declared !== null && Number.isFinite(Number(declared)) && Number(declared) > MAX_BODY) {
    return { body: new Uint8Array(0), hasBody: request.body !== null, truncated: true, failed: false };
  }
  if (!request.body) return { body: new Uint8Array(0), hasBody: false, truncated: false, failed: false };
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  let truncated = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BODY) {
        truncated = true;
        await reader.cancel();
        break;
      }
      chunks.push(value);
    }
  } catch {
    return { body: new Uint8Array(0), hasBody: true, truncated: false, failed: true };
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) { body.set(c, offset); offset += c.byteLength; }
  return { body, hasBody: true, truncated, failed: false };
}

// Writes each input into WASM memory, calls `name` with (ptr, len) pairs plus an
// output buffer, and retries with a larger buffer when the high bit is set.
function call(exp, name, inputs, cap = 65536, lead = []) {
  const writes = inputs.map((bytes) => {
    const ptr = exp.blood_alloc(Math.max(bytes.length, 1), 16) >>> 0;
    new Uint8Array(exp.memory.buffer, ptr, bytes.length).set(bytes);
    return { ptr, len: bytes.length };
  });
  let outPtr = exp.blood_alloc(cap, 16) >>> 0;
  try {
    for (;;) {
      const args = [...lead, ...writes.flatMap((w) => [w.ptr, w.len])];
      const n = exp[name](...args, outPtr, cap) >>> 0;
      if (n & 0x80000000) {
        exp.blood_free(outPtr, cap);
        cap = n & 0x7fffffff;
        outPtr = exp.blood_alloc(cap, 16) >>> 0;
        continue;
      }
      return td.decode(new Uint8Array(exp.memory.buffer, outPtr, n));
    }
  } finally {
    for (const w of writes) exp.blood_free(w.ptr, Math.max(w.len, 1));
    exp.blood_free(outPtr, cap);
  }
}

// A new instance per exchange: no memory, box or step is ever shared between requests.
async function freshExports() {
  const { exports } = await WebAssembly.instantiate(wasmModule, {});
  if (typeof exports.__wasm_call_ctors === "function") exports.__wasm_call_ctors();
  return exports;
}

function frame(request, env, body, nowMs) {
  const u = new URL(request.url);
  const headers = [];
  request.headers.forEach((v, k) => headers.push(`${k}: ${v}`));
  return te.encode(JSON.stringify({
    method: request.method.toUpperCase(),
    path: u.pathname,
    query: u.search.replace(/^\?/, ""),
    origin: u.origin,
    headers,
    now_ms: nowMs,
    has_body: body.hasBody,
    body_truncated: body.truncated,
    body_stream_error: body.failed,
    random_hex: [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join(""),
    env: {
      collector_keys: env.COLLECTOR_KEYS || "",
      collector_response_key: env.COLLECTOR_RESPONSE_KEY || "",
      rate_limit_salt: env.RATE_LIMIT_SALT || "",
      allowed_apps: env.ALLOWED_APPS || "",
      allowed_origins: env.ALLOWED_ORIGINS || "",
      retention_days: env.RETENTION_DAYS || "",
      answer_retention_days: env.ANSWER_RETENTION_DAYS || "",
    },
  }));
}

async function runBatch(db, action) {
  try {
    const results = await db.batch(action.statements.map((s) => db.prepare(s.sql).bind(...(s.params || []))));
    return results.map((r) => ({ ok: true, changes: r.meta?.changes ?? 0, rows: r.results ?? [] }));
  } catch (e) {
    return [{ ok: false, error: String(e?.message ?? e) }];
  }
}

async function drive(exp, db, step) {
  let handle = 0n;
  try {
    for (let i = 0; i < MAX_STEPS; i++) {
      const action = JSON.parse(step);
      if (action.handle) handle = BigInt(action.handle);
      if (action.kind === "REPLY") {
        return new Response(action.status === 204 ? null : action.body, { status: action.status, headers: new Headers(action.headers) });
      }
      if (action.kind !== "SQL") throw new Error("unknown_action");
      const results = te.encode(JSON.stringify(await runBatch(db, action)));
      step = call(exp, "cw_resume", [results], 65536, [handle]);
    }
    throw new Error("max_steps");
  } finally {
    if (handle !== 0n) exp.cw_close(handle);
  }
}

export default {
  async fetch(request, env) {
    const exp = await freshExports();
    const body = await readCapped(request);
    return drive(exp, env.DB, call(exp, "cw_start", [frame(request, env, body, Date.now()), body.body]));
  },
  async scheduled(_event, env) {
    const exp = await freshExports();
    await drive(exp, env.DB, call(exp, "cw_scheduled", [te.encode(JSON.stringify({ now_ms: Date.now() }))]));
  },
};
