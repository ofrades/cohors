#!/usr/bin/env bun
// Local-only runner for cohors-inbox Worker + D1 using Miniflare/workerd.
// Never touches Cloudflare. Uses a temporary SQLite directory by default.

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare } from "miniflare";

const port = Number(process.env.INBOX_PORT ?? "8787");
const token = process.env.INBOX_COLLECTOR_TOKEN ?? "";
if (token.length < 32) {
  console.error(
    "error: set INBOX_COLLECTOR_TOKEN to a random string of at least 32 characters",
  );
  process.exit(1);
}

const rateLimitSalt =
  process.env.INBOX_RATE_LIMIT_SALT?.trim() ||
  Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("base64url");
if (rateLimitSalt.length < 32) {
  console.error(
    "error: INBOX_RATE_LIMIT_SALT must be at least 32 characters (or omit for an ephemeral local salt)",
  );
  process.exit(1);
}

const inboxRoot = join(import.meta.dir, "..");
const persistDir = process.env.INBOX_PERSIST_DIR;
const d1Persist = persistDir ?? mkdtempSync(join(tmpdir(), "cohors-inbox-d1-"));
const cleanupDir = !persistDir;

const workerBundle = await Bun.build({
  entrypoints: [join(inboxRoot, "src/worker.ts")],
  target: "browser",
  format: "esm",
});
if (!workerBundle.success) {
  console.error("Failed to build worker:", workerBundle.logs);
  process.exit(1);
}
const script = await workerBundle.outputs[0]!.text();

const schema = readFileSync(join(inboxRoot, "schema.sql"), "utf8");
const mf = new Miniflare({
  host: "127.0.0.1",
  port,
  resourcePersistencePath: d1Persist,
  workers: [
    {
      config: {
        name: "cohors-inbox",
        compatibilityDate: "2026-11-01",
        manifest: {
          mainModule: "worker.js",
          modules: {
            "worker.js": { type: "esm", contents: script },
          },
        },
        env: {
          DB: { type: "d1", id: "cohors-inbox-local" },
          COLLECTOR_TOKEN: { type: "text", value: token },
          RATE_LIMIT_SALT: { type: "text", value: rateLimitSalt },
          RETENTION_DAYS: { type: "text", value: process.env.INBOX_RETENTION_DAYS ?? "90" },
          ANSWER_RETENTION_DAYS: {
            type: "text",
            value: process.env.INBOX_ANSWER_RETENTION_DAYS ?? "30",
          },
          ALLOWED_APPS: { type: "text", value: process.env.INBOX_ALLOWED_APPS ?? "app_a,app_b" },
          ALLOWED_ORIGINS: {
            type: "text",
            value:
              process.env.INBOX_ALLOWED_ORIGINS ??
              "https://app-a.example,https://app-b.example",
          },
        },
      },
    },
  ],
});

const db = await mf.getD1Database("DB", "cohors-inbox");
const statements = schema
  .split(";")
  .map((part) => part.replace(/^--.*$/gm, "").trim())
  .filter((part) => part.length > 0);
for (const statement of statements) {
  await db.prepare(statement).run();
}

const url = await mf.ready;
console.log(`cohors-inbox listening locally at ${url.origin} (D1: ${d1Persist})`);

const shutdown = async () => {
  await mf.dispose();
  if (cleanupDir) rmSync(d1Persist, { recursive: true, force: true });
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
