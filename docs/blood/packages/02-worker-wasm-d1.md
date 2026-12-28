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

## Safety Rules (Strict)

- **DO NOT DEPLOY** (`wrangler deploy` forbidden). Test strictly on local Miniflare/`workerd` + local D1 in `/tmp`!
- Zero TypeScript, zero Bun app logic. Only `worker/js/worker-entry.mjs` (thin ESM loader bridging `SQL`/`REPLY` actions to Cloudflare's async `env.DB` + `scheduled()` daily purge) may be JS.
- Never touch live `inbox/` or `~/.config/home-tasks/inbox-wrangler.toml`.
- Touch **only** `worker/`.

## Files You May Create / Change

- `worker/package.blood` (`name: "cohors_worker"`, `toolchain: "0.0.25"`, `caps: []`, `ffi: Ffi { symbols: ["cw_*"] }`)
- `worker/validation.blood` (strict key-set check rejecting unknown keys, field lengths, BCP-47 language, device_code `[A-Za-z0-9_-]{32,128}`, optional `reply_email <= 254`)
- `worker/security.blood` (constant-time SHA-256 `std.crypto.Sha256` + `std.crypto.ct_eq`, fail-closed `503` env checks, strict `ALLOWED_ORIGINS` CORS gate with no wildcards, security headers, 16 KiB body cap)
- `worker/rate_limit.blood` (all 5 D1 rate-limit buckets: POST `5/10m` & `20/24h` per device hash, `100/10m` & `500/24h` per app, `60/10m` per daily-salted IP hash; GET `60/10m` per device hash, `300/10m` per IP hash; `429` + `Retry-After`)
- `worker/worker.blood` (full step machine: `GET /v1/health`, `OPTIONS *`, `POST /v1/messages`, `GET /v1/messages`, `GET /v1/collector/messages?limit=`, `POST /v1/collector/messages/:id/ack`, `POST /v1/collector/messages/:id/answer`, `POST /v1/collector/purge`, plus `cw_scheduled` daily purge)
- `worker/worker_tests.blood` (pure Blood unit tests for every validator, CORS, CT auth, and state step)
- `worker/js/worker-entry.mjs` (~70-line Cloudflare Worker ESM wrapper for `fetch` + `scheduled` + 16 KiB streaming body cap)
- `worker/schema.sql` (exact D1 schema matching `inbox/schema.sql`)
- `worker/wrangler.toml.example` (template pointing at `js/worker-entry.mjs` + compiled `.wasm` + cron `0 3 * * *`)
- `worker/scripts/test-local.mjs` (local Miniflare/`workerd` + D1 integration suite testing every route & edge case from `inbox/src/worker.test.ts`!)

## Exact Interface to Neighbours

**Exact Public HTTP Contract (must match `inbox/src/worker.ts` 1:1):**
- `GET /v1/health` -> `200 {"ok":true}` (bypasses CORS)
- `OPTIONS *` -> `204` CORS preflight for exact `ALLOWED_ORIGINS`, `403` for disallowed browser `Origin`
- `POST /v1/messages` -> `201 {"id","status":"new","created_at","expires_at"}` (unknown JSON keys -> `400`; > 16 KiB -> `413`; rate exceeded -> `429` + `Retry-After`)
- `GET /v1/messages` -> `X-Device-Code` or `Authorization: Device <code>` (query param -> `400`), returns non-expired messages + answers (`LIMIT 50`)
- `GET /v1/collector/messages?limit=50` -> `Authorization: Bearer <COLLECTOR_TOKEN>` (CT SHA-256, fails closed `503` if `< 32` chars), returns oldest-first `status='new'` (`limit` clamped `1..100`)
- `POST /v1/collector/messages/:id/ack` -> Bearer, idempotent, optional `{ task_key }`, never regresses `answered`
- `POST /v1/collector/messages/:id/answer` -> Bearer, `{ text }` (`1..4000` chars), extends `expires_at >= answered_at + ANSWER_RETENTION_DAYS`
- `POST /v1/collector/purge` & `scheduled()` -> deletes expired `messages` and `rate_limits`

## Contract gate

The existing suite `inbox/src/worker.test.ts` talks to the Worker over HTTP. Before the old Worker is removed, run a temporary copy of that suite against the new `.wasm` Worker, changing only what starts the Worker, never an expected value. Every test must pass. Also run many requests at the same time: the loader shares one WebAssembly instance, so two people's messages must never mix.

## Tests to Write

- `worker_tests.blood`: strict validation (unknown keys rejected, lengths, BCP-47, device_code), CORS allowlist, CT token check, `SQL`/`REPLY` state machine steps.
- `worker/scripts/test-local.mjs`: full Miniflare/`workerd` + D1 suite verifying 0 WASM imports, `< 300 KiB` `.wasm`, all 8 routes, CORS allow/deny, 16 KiB limit, all rate-limit buckets, idempotent ack, answer expiry extension, and purge!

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
