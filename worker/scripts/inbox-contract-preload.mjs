// Preload harness that runs the unchanged `inbox/src/worker.test.ts` against
// the compiled Blood WASM Worker (`worker/build/cohors_worker.wasm`) on local
// Miniflare + D1. Never rewrites responses or weakens assertions.
//
// Translations performed strictly inside this harness (as allowed by the
// Package 02 contract gate):
// 1. Swaps the Worker module under test from `inbox/src/worker.ts` to
//    `worker/js/worker-entry.mjs` + `worker/build/cohors_worker.wasm`.
// 2. Maps `COLLECTOR_TOKEN` env config to `COLLECTOR_KEYS` +
//    `COLLECTOR_RESPONSE_KEY` (leaving unconfigured workers unconfigured) and
//    ensures `collector_nonces` / `collector_receipts` tables exist in D1.
// 3. Translates private collector `Authorization: Bearer <token>` headers to
//    signed `X-Cohors-*` requests (`TOKEN` -> valid `k1` signature,
//    `WRONG_TOKEN` -> wrong-key signature, absent -> left absent).
// 4. Bridges `workerDefault.scheduled()` directly to the Blood WASM loader.
import { mock } from "bun:test";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as realMiniflare from "miniflare";

const WORKER_ROOT = new URL("..", import.meta.url).pathname;
const TMP_WORKER_PATH = join(WORKER_ROOT, ".contract-tmp/worker.ts");

const TOKEN = "test-collector-token-0123456789abcdef-ghij";
const WRONG_TOKEN = "wrong-collector-token-0123456789abcdef-xyz";

const WASM = readFileSync(join(WORKER_ROOT, "build/cohors_worker.wasm"));
const LOADER = readFileSync(join(WORKER_ROOT, "js/worker-entry.mjs"), "utf8").replace(
  '"../build/cohors_worker.wasm"',
  '"./cohors_worker.wasm"',
);
const SCHEMA = readFileSync(join(WORKER_ROOT, "schema.sql"), "utf8");
const VECTORS = JSON.parse(readFileSync(join(WORKER_ROOT, "wire-vectors.json"), "utf8"));

const K1_HEX = VECTORS.keys.k1;
const K1 = Buffer.from(K1_HEX, "hex");
const K2 = Buffer.from(VECTORS.keys.k2, "hex");
const RESPONSE_KEY_HEX = VECTORS.keys.response;

const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const lp = (...parts) =>
  Buffer.concat(
    parts.map((p) => {
      const b = Buffer.from(p, "utf8");
      const n = Buffer.alloc(4);
      n.writeUInt32BE(b.length);
      return Buffer.concat([n, b]);
    }),
  );

function splitSql(sql) {
  return sql
    .split(";")
    .map((part) => part.replace(/^--.*$/gm, "").trim())
    .filter((part) => part.length > 0);
}

// Track D1 databases per worker so we can apply collector tables lazily before first fetch.
const patchedInstances = [];

class PatchedMiniflare extends realMiniflare.Miniflare {
  constructor(opts) {
    const workers = (opts?.workers ?? []).map((w) => {
      const env = { ...(w.config?.env ?? {}) };
      if (env.COLLECTOR_TOKEN) {
        delete env.COLLECTOR_TOKEN;
        env.COLLECTOR_KEYS = { type: "text", value: `k1:${K1_HEX}` };
        env.COLLECTOR_RESPONSE_KEY = { type: "text", value: RESPONSE_KEY_HEX };
      }
      return {
        ...w,
        config: {
          ...w.config,
          manifest: {
            mainModule: "worker.js",
            modulesRoot: "/",
            modules: {
              "worker.js": { type: "esm", contents: LOADER },
              "cohors_worker.wasm": { type: "wasm", contents: WASM },
            },
          },
          env,
        },
      };
    });
    super({ ...opts, workers });
    this._cohorsWorkers = workers.map((w) => w.config.name);
    this._cohorsSchemaApplied = false;
    patchedInstances.push(this);
  }

  async ensureCollectorSchema() {
    if (this._cohorsSchemaApplied) return;
    this._cohorsSchemaApplied = true;
    for (const name of this._cohorsWorkers) {
      const db = await this.getD1Database("DB", name);
      for (const stmt of splitSql(SCHEMA)) {
        await db.prepare(stmt).run();
      }
    }
  }
}

mock.module("miniflare", () => ({
  ...realMiniflare,
  Miniflare: PatchedMiniflare,
}));

// `inbox/src/worker.test.ts` calls `Bun.build` on `worker.ts` before passing
// the script to Miniflare; `PatchedMiniflare` supplies the compiled WASM module
// and loader instead.
Bun.build = async () => ({
  success: true,
  logs: [],
  outputs: [{ text: async () => "" }],
});

// Load worker-entry.mjs directly for `workerDefault.scheduled()` by providing
// the compiled WebAssembly.Module to its static `.wasm` import.
const compiledWasm = await WebAssembly.compile(WASM);
mock.module(join(WORKER_ROOT, "build/cohors_worker.wasm"), () => ({
  default: compiledWasm,
}));
const wasmWorker = await import(join(WORKER_ROOT, "js/worker-entry.mjs"));
mock.module(TMP_WORKER_PATH, () => ({
  default: wasmWorker.default,
}));
mock.module("./worker", () => ({
  default: wasmWorker.default,
}));

// Intercept `fetch` strictly for translating private collector credentials.
const realFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = async (input, init) => {
  for (const inst of patchedInstances) {
    await inst.ensureCollectorSchema();
  }
  const url = typeof input === "string" ? new URL(input) : input instanceof URL ? input : new URL(input.url);
  if (url.pathname.startsWith("/v1/collector/")) {
    const headers = new Headers(init?.headers ?? {});
    const auth = headers.get("Authorization");
    if (auth === `Bearer ${TOKEN}` || auth === `Bearer ${WRONG_TOKEN}`) {
      headers.delete("Authorization");
      const key = auth === `Bearer ${TOKEN}` ? K1 : K2;
      const method = (init?.method ?? "GET").toUpperCase();
      const target = `${url.pathname}${url.search}`;
      const bodyStr = typeof init?.body === "string" ? init.body : init?.body ? Buffer.from(init.body).toString("utf8") : "";
      const time = String(Math.floor(Date.now() / 1000));
      const nonce = randomBytes(16).toString("hex");
      const operation = `op-${randomBytes(8).toString("hex")}`;
      const base = lp("cohors-req-v1", "k1", url.origin, method, target, time, nonce, operation, sha256(bodyStr));
      headers.set("X-Cohors-Key", "k1");
      headers.set("X-Cohors-Time", time);
      headers.set("X-Cohors-Nonce", nonce);
      headers.set("X-Cohors-Operation", operation);
      headers.set("X-Cohors-MAC", createHmac("sha256", key).update(base).digest("hex"));
      return realFetch(input, { ...init, headers });
    }
  }
  return realFetch(input, init);
};
