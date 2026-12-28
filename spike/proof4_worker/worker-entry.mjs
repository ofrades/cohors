// Thin Cloudflare Worker host adapter (~65 lines) for Blood wasm32-unknown-unknown + D1.
// Bridges the zero-import Blood WASM module's line-framed SQL/REPLY protocol to Cloudflare D1.
import wasmModule from "./proof4_worker.wasm";

const te = new TextEncoder();
const td = new TextDecoder("utf-8");
const MAX_STEPS = 16;

let cachedInstance = null;
async function getWasm() {
  if (!cachedInstance) {
    cachedInstance = await WebAssembly.instantiate(wasmModule, {});
    if (typeof cachedInstance.exports.__wasm_call_ctors === "function") {
      cachedInstance.exports.__wasm_call_ctors();
    }
  }
  return cachedInstance.exports;
}

function writeUtf8(exp, str) {
  const bytes = te.encode(str);
  const ptr = exp.blood_alloc(bytes.length || 1, 16) >>> 0;
  new Uint8Array(exp.memory.buffer, ptr, bytes.length).set(bytes);
  return { ptr, len: bytes.length };
}

function callStep(exp, fnName, handle, payload) {
  const inp = writeUtf8(exp, payload);
  let cap = 16384;
  let outPtr = exp.blood_alloc(cap, 16) >>> 0;
  try {
    let n = fnName === "cw_start"
      ? exp.cw_start(inp.ptr, inp.len, outPtr, cap) >>> 0
      : exp.cw_resume(handle, inp.ptr, inp.len, outPtr, cap) >>> 0;
    const text = td.decode(new Uint8Array(exp.memory.buffer, outPtr, n));
    return text;
  } finally {
    exp.blood_free(inp.ptr, inp.len || 1);
    exp.blood_free(outPtr, cap);
  }
}

export default {
  async fetch(request, env) {
    const exp = await getWasm();
    const u = new URL(request.url);
    const bodyText = request.method === "GET" || request.method === "HEAD" ? "" : await request.text();
    const hdrs = [];
    request.headers.forEach((v, k) => hdrs.push(`${k.toLowerCase()}: ${v}`));
    const nowMs = Date.now();
    const reqFrame = JSON.stringify({
      method: request.method.toUpperCase(),
      path: u.pathname,
      query: u.search.replace(/^\?/, ""),
      headers: hdrs,
      body: bodyText,
      now_ms: nowMs,
      env: {
        collector_token: env.COLLECTOR_TOKEN || "",
        rate_limit_salt: env.RATE_LIMIT_SALT || "",
        allowed_apps: env.ALLOWED_APPS || "",
        allowed_origins: env.ALLOWED_ORIGINS || "",
        retention_days: Number(env.RETENTION_DAYS || "90"),
        answer_retention_days: Number(env.ANSWER_RETENTION_DAYS || "30"),
      },
    });

    let stepOut = callStep(exp, "cw_start", 0n, reqFrame);
    let handle = 0n;
    try {
      for (let i = 0; i < MAX_STEPS; i++) {
        const action = JSON.parse(stepOut);
        if (action.handle) handle = BigInt(action.handle);
        if (action.kind === "REPLY") {
          return new Response(action.body ?? "", {
            status: action.status || 200,
            headers: action.headers || { "content-type": "application/json; charset=utf-8" },
          });
        }
        if (action.kind === "SQL") {
          const stmt = env.DB.prepare(action.sql).bind(...(action.params || []));
          const res = action.mode === "run" ? await stmt.run() : await stmt.all();
          const sqlReply = JSON.stringify({
            ok: true,
            changes: res.meta?.changes ?? 0,
            rows: res.results ?? [],
          });
          stepOut = callStep(exp, "cw_resume", handle, sqlReply);
          continue;
        }
        return new Response(JSON.stringify({ error: "unknown_action" }), { status: 500 });
      }
      return new Response(JSON.stringify({ error: "max_steps" }), { status: 500 });
    } finally {
      if (handle !== 0n && typeof exp.cw_close === "function") {
        exp.cw_close(handle);
      }
    }
  },
};
