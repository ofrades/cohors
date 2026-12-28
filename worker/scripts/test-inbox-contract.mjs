// Runs the unchanged `inbox/src/worker.test.ts` suite against the compiled
// Blood WASM Worker on local Miniflare + D1 using `inbox-contract-preload.mjs`.
// Copies the test file byte-for-byte into a temporary subdirectory under
// `worker/` solely so Bun resolves `miniflare` from `worker/node_modules`
// without touching `inbox/`.
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const WORKER_ROOT = new URL("..", import.meta.url).pathname;
const PRELOAD = join(WORKER_ROOT, "scripts/inbox-contract-preload.mjs");
const SRC_TEST_FILE = join(WORKER_ROOT, "../inbox/src/worker.test.ts");
const TMP_DIR = join(WORKER_ROOT, ".contract-tmp");
const TMP_TEST_FILE = join(TMP_DIR, "worker.test.ts");

rmSync(TMP_DIR, { recursive: true, force: true });
mkdirSync(TMP_DIR, { recursive: true });
cpSync(SRC_TEST_FILE, TMP_TEST_FILE);
writeFileSync(join(TMP_DIR, "worker.ts"), 'export { default } from "../js/worker-entry.mjs";\n');

try {
  const result = spawnSync("bun", ["test", "--preload", PRELOAD, TMP_TEST_FILE], {
    cwd: WORKER_ROOT,
    stdio: "inherit",
  });
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(TMP_DIR, { recursive: true, force: true });
}
