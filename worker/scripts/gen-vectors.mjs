// Regenerates wire-vectors.json: the synthetic cross-implementation fixtures of the
// private collector protocol (PLAN §6) shared with Package 06. Node computes every
// tag with its own HMAC; worker_tests.blood proves Blood reproduces them byte-exact.
import { createHash, createHmac } from "node:crypto";
import { writeFileSync } from "node:fs";

const lp = (...parts) => Buffer.concat(parts.map((p) => {
  const b = Buffer.from(p, "utf8");
  return Buffer.concat([Buffer.from([b.length >>> 24, (b.length >>> 16) & 255, (b.length >>> 8) & 255, b.length & 255]), b]);
}));
const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const hmac = (key, parts) => createHmac("sha256", Buffer.from(key, "hex")).update(lp(...parts)).digest("hex");

export const keys = {
  k1: "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f",
  k2: "202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f",
  response: "404142434445464748494a4b4c4d4e4f505152535455565758595a5b5c5d5e5f",
};
const base = {
  key_id: "k1",
  origin: "https://inbox.example",
  method: "POST",
  target: "/v1/collector/messages/msg_000000001_aaaaaaaaaaaaaaaaaaaa/ack",
  time: "1766900000",
  nonce: "00112233445566778899aabbccddeeff",
  operation: "op-0123456789abcdef",
  body: JSON.stringify({ task_key: "PRJA-12" }),
};
const bodySha = sha256(base.body);
const tag = hmac(keys.k1, ["cohors-req-v1", base.key_id, base.origin, base.method, base.target, base.time, base.nonce, base.operation, bodySha]);
const responseBody = '{"id":"msg_000000001_aaaaaaaaaaaaaaaaaaaa","status":"collected","collected_at":"2025-12-28T10:00:00.000Z","task_key":"PRJA-12"}';
const out = {
  note: "Synthetic keys and messages only. Signing base: 4-byte big-endian length + UTF-8 per field, in the listed order. Request key HMAC-SHA-256 signs cohors-req-v1; the response key signs cohors-res-v1.",
  keys,
  request: { ...base, body_sha256: bodySha, mac: tag },
  request_k2: { ...base, key_id: "k2", mac: hmac(keys.k2, ["cohors-req-v1", "k2", base.origin, base.method, base.target, base.time, base.nonce, base.operation, bodySha]) },
  read_request: { key_id: "k1", origin: base.origin, method: "GET", target: "/v1/collector/messages?limit=50", time: base.time, nonce: "ffeeddccbbaa99887766554433221100", operation: "op-fedcba9876543210", body: "", body_sha256: sha256(""), mac: hmac(keys.k1, ["cohors-req-v1", "k1", base.origin, "GET", "/v1/collector/messages?limit=50", base.time, "ffeeddccbbaa99887766554433221100", "op-fedcba9876543210", sha256("")]) },
  response: { request_mac: tag, status: 200, body: responseBody, body_sha256: sha256(responseBody), mac: hmac(keys.response, ["cohors-res-v1", tag, "200", sha256(responseBody)]) },
  operation_digest: { method: base.method, target: base.target, body_sha256: bodySha, digest: sha256(lp("cohors-op-v1", base.method, base.target, bodySha)) },
};
writeFileSync(new URL("../wire-vectors.json", import.meta.url), JSON.stringify(out, null, 2) + "\n");
console.log("wrote wire-vectors.json");
