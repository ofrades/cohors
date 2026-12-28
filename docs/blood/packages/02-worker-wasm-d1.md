# Package 02: Full Blood→WASM Cloudflare Worker + D1 (`worker/`)

- **Wave:** 1 (Riskiest external public contract — runs in parallel with Package `01`)
- **Depends on:** None (uses pinned Blood `0.0.25` via `.toolchain/blood-0.0.25/blood`)
- **Can run in parallel with:** Packages `01`, `03`, `04`, `05` — zero file overlap
- **Time limit:** 90 minutes

## Goal

Port the entire `inbox/` Cloudflare Worker + D1 feedback receiver into pure Blood (`caps: []`) compiled to zero-import `wasm32-unknown-unknown --emit cdylib` under `worker/`, paired with only the minimal (~65-line) Cloudflare JS ESM D1 loader required by `workerd`. Must preserve the **exact public HTTP contract** used by live Tesouro and Mohshoo apps — zero breaking changes to endpoints, payload shapes, status codes, headers, rate limits, or retention.

## Mandatory Pre-Reading (Read First!)

1. `~/.cache/checkouts-cohors/blood/skills/blood/SKILL.md` and `docs/guide/ffi.md` (WebAssembly section)
2. `spike/proof4_worker/worker.blood` and `spike/proof4_worker/worker-entry.mjs` (already proven on real local `workerd`+D1!)
3. Current Worker reference (read-only): `inbox/src/{worker,db,rate-limit,security,validation,types}.ts`, `inbox/schema.sql`, `inbox/src/worker.test.ts`
4. [PLAN §6](../PLAN.md#6-private-collector-protocol) and Package 06. Agree on shared synthetic wire vectors before coding.

## Safety Rules (Strict)

- **DO NOT DEPLOY** (`wrangler deploy` forbidden). Test strictly on local Miniflare/`workerd` + local D1 in `/tmp`!
- Zero TypeScript, zero Bun app logic. Only `worker/js/worker-entry.mjs` (thin ESM loader bridging `SQL`/`REPLY` actions to Cloudflare's async `env.DB` + `scheduled()` daily purge) may be JS.
- Never touch live `inbox/` or `~/.config/home-tasks/inbox-wrangler.toml`.
- Touch **only** `worker/`.

## Files You May Create / Change

- `worker/package.blood` (`name: "cohors_worker"`, `toolchain: "0.0.25"`, `caps: []`, `ffi: Ffi { symbols: ["cw_*"] }`)
- `worker/validation.blood` (strict key-set check rejecting unknown keys, field lengths, BCP-47 language, device_code `[A-Za-z0-9_-]{32,128}`, optional `reply_email <= 254`)
- `worker/security.blood` (`std.crypto.hmac_sha256_verify` on dated collector requests, signed responses, fail-closed `503` env checks, strict `ALLOWED_ORIGINS` CORS gate with no wildcards, security headers, 16 KiB body cap)
- `worker/rate_limit.blood` (all 5 D1 rate-limit buckets: POST `5/10m` & `20/24h` per device hash, `100/10m` & `500/24h` per app, `60/10m` per daily-salted IP hash; GET `60/10m` per device hash, `300/10m` per IP hash; `429` + `Retry-After`)
- `worker/worker.blood` (full step machine: `GET /v1/health`, `OPTIONS *`, `POST /v1/messages`, `GET /v1/messages`, `GET /v1/collector/messages?limit=`, `POST /v1/collector/messages/:id/ack`, `POST /v1/collector/messages/:id/answer`, `POST /v1/collector/purge`, plus `cw_scheduled` daily purge)
- `worker/worker_tests.blood` (pure Blood unit tests for every validator, CORS, CT auth, and state step)
- `worker/js/worker-entry.mjs` (~70-line Cloudflare Worker ESM wrapper for `fetch` + `scheduled` + 16 KiB streaming body cap)
- `worker/schema.sql` (preserve existing public tables, add collector-only tables via additive migration)
- `worker/wrangler.toml.example` (template pointing at `js/worker-entry.mjs` + compiled `.wasm` + cron `0 3 * * *`)
- `worker/scripts/test-local.mjs` (local Miniflare/`workerd` + D1 integration suite testing every route & edge case from `inbox/src/worker.test.ts`!)

## Exact Interface to Neighbours

**Exact Public HTTP Contract (must match `inbox/src/worker.ts` 1:1):**
- `GET /v1/health` -> `200 {"ok":true}` (bypasses CORS)
- `OPTIONS *` -> `204` CORS preflight for exact `ALLOWED_ORIGINS`, `403` for disallowed browser `Origin`
- `POST /v1/messages` -> `201 {"id","status":"new","created_at","expires_at"}` (unknown JSON keys -> `400`; > 16 KiB -> `413`; rate exceeded -> `429` + `Retry-After`)
- `GET /v1/messages` -> `X-Device-Code` or `Authorization: Device <code>` (query param -> `400`), returns non-expired messages + answers (`LIMIT 50`)

**Private collector contract** follows PLAN §6 on every route. No bearer fallback. Missing config returns `503`, absent, wrong, stale or replayed authorization returns `401`. Use a new WASM instance per concurrent request or serialize the complete exchange across awaits.

- `GET /v1/collector/messages?limit=50` returns oldest-first `status='new'` (`limit` clamped `1..100`)
- `POST /v1/collector/messages/:id/ack` -> idempotent, optional `{ task_key }`, never regresses `answered`
- `POST /v1/collector/messages/:id/answer` -> `{ text }` (`1..4000` chars), extends `expires_at >= answered_at + ANSWER_RETENTION_DAYS`
- `POST /v1/collector/purge` & `scheduled()` -> deletes expired `messages` and `rate_limits`

Add `collector_nonces(key_id, nonce, expires_at, PRIMARY KEY(key_id,nonce))` and `collector_receipts(operation_id PRIMARY KEY, request_digest, result_json, expires_at)`. Use bound D1 batches for replay protection and idempotent writes. On a new nonce condition mutations on no prior receipt for that logical operation, then insert or read its receipt atomically. Check digest before returning any result. Reject missing or expired message targets. Purge nonce/receipt rows separately without altering public retention. Only the internal cron bypasses HTTP auth.

## Contract gate

Run the existing `inbox/src/worker.test.ts` against local WASM and D1. Change startup only for public calls. Preserve all request fixtures and expected values. In the test harness alone translate private collector credentials to signed requests, including missing and wrong-key cases. Never rewrite a response or weaken an assertion. Separately prove the raw legacy bearer is refused. Race concurrent callers and prove no cross-request state leaks.

## Tests to Write

- `worker_tests.blood`: strict validation (unknown keys rejected, lengths, BCP-47, device_code), CORS allowlist, constant-time MAC check, `SQL`/`REPLY` state machine steps.
- `worker/scripts/test-local.mjs`: full Miniflare/`workerd` + D1 suite verifying 0 WASM imports, `< 300 KiB` `.wasm`, all 8 routes, CORS allow/deny, 16 KiB limit, all rate-limit buckets, idempotent ack, answer expiry extension, and purge!

- Publish synthetic wire vectors for 06 for byte-exact signing and response verification, tampered method, query, target, time, body, nonce, key rotation, replay inside and outside the window, nonce races, operation ID reuse and lost reply. Verify one mutation for concurrent duplicate operations and no sensitive logs.

## Proof Command

```bash
cd worker && \
  ../scripts/blood.sh check && \
  ../scripts/blood.sh lint && \
  ../scripts/blood.sh test && \
  ../scripts/blood.sh build cohors_worker.cw_root --target wasm32-unknown-unknown --emit cdylib -o build/cohors_worker.wasm && \
  node scripts/test-local.mjs
```
Done when Blood check/lint/test pass, `cohors_worker.wasm` has `0` imports, and every local `workerd`+D1 integration test passes.
