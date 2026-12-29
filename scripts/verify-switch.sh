#!/usr/bin/env bash
# Automated 8-stage sandbox switchover & soak verification for Cohors (Package 10).
# Runs strictly in a temporary sandbox on port 4681 with fresh HOME, runtime, config,
# and data directories. NEVER touches live port 4680, live systemd units, live
# tracker/data, ~/.config/home-tasks, or D-Bus/DND.
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
COPY_REAL=""
SOAK_PORT=4681

usage() {
    cat <<'EOF'
Usage: scripts/verify-switch.sh [--copy-real <legacy_data_dir>]
  --copy-real DIR   Additionally test cohors-import-legacy on a /tmp copy of DIR
                    (deleted on exit; never prints real task text).
EOF
}

while [ $# -gt 0 ]; do
    case "$1" in
        --copy-real)
            [ $# -ge 2 ] || { echo "verify-switch.sh: --copy-real requires a directory" >&2; exit 1; }
            COPY_REAL="$2"; shift 2 ;;
        -h|--help)
            usage; exit 0 ;;
        *)
            echo "verify-switch.sh: unknown argument: $1" >&2
            usage >&2
            exit 1 ;;
    esac
done

# Fail closed if test port 4681 is already in use.
if python3 -c "import socket, sys; s = socket.socket(); s.settimeout(0.3); sys.exit(0 if s.connect_ex(('127.0.0.1', ${SOAK_PORT})) == 0 else 1)" 2>/dev/null; then
    echo "verify-switch.sh: aborting — test port ${SOAK_PORT} is already in use!" >&2
    exit 1
fi

TMP=$(mktemp -d /tmp/cohors-verify-switch-XXXXXX)
DAEMON_PID=""
SSE_PID=""

cleanup() {
    set +e
    if [ -n "$SSE_PID" ]; then
        kill "$SSE_PID" 2>/dev/null || true
        wait "$SSE_PID" 2>/dev/null || true
    fi
    if [ -n "$DAEMON_PID" ] && kill -0 "$DAEMON_PID" 2>/dev/null; then
        kill -TERM "$DAEMON_PID" 2>/dev/null || true
        wait "$DAEMON_PID" 2>/dev/null || true
    fi
    rm -rf "$TMP"
}
trap cleanup EXIT

SANDBOX_HOME="$TMP/home"
SANDBOX_CFG="$TMP/cfg"
SANDBOX_RUN="$TMP/run"
mkdir -p -m 0700 "$SANDBOX_HOME" "$SANDBOX_CFG" "$SANDBOX_RUN"

stage() {
    printf '\n==> [Stage %s] %s\n' "$1" "$2"
}

# ---------------------------------------------------------------------------
# Stage 1: Full Blood workspace gate + release builds + ldd check
# ---------------------------------------------------------------------------
stage 1 "Blood workspace check, lint, test, release builds & ldd audit"
(
    cd "$ROOT/cohors"
    "$ROOT/scripts/blood.sh" check
    "$ROOT/scripts/blood.sh" lint
    "$ROOT/scripts/blood.sh" test
    mkdir -p build
    "$ROOT/scripts/blood.sh" build cohors.main -o build/cohors
    "$ROOT/scripts/blood.sh" build import_legacy.main -o build/cohors-import-legacy
)

COHORS_BIN="$ROOT/cohors/build/cohors"
IMPORTER_BIN="$ROOT/cohors/build/cohors-import-legacy"

LDD_OUT=$(ldd "$COHORS_BIN")
echo "$LDD_OUT"
if echo "$LDD_OUT" | grep -qiE 'libsqlite3|libsystemd|libdbus|libssl|libcrypto'; then
    echo "Stage 1 FAILED: forbidden shared library linked in $COHORS_BIN" >&2
    exit 1
fi
BAD_LIBS=$(echo "$LDD_OUT" | awk '{print $1}' | grep -vE '^(linux-vdso\.so|libc\.so|libm\.so|libgcc_s\.so|/lib64/ld-linux|/lib/ld-linux|ld-linux)' || true)
if [ -n "$BAD_LIBS" ]; then
    echo "Stage 1 FAILED: unexpected shared libraries in $COHORS_BIN: $BAD_LIBS" >&2
    exit 1
fi
echo "Stage 1 OK: cohors links only libc/libm/libgcc_s (zero libsqlite3, zero libsystemd)."

# ---------------------------------------------------------------------------
# Stage 2: Worker WASM build (0 imports) + local workerd/D1 test suite
# ---------------------------------------------------------------------------
stage 2 "Worker zero-import WASM build + local workerd/D1 suite"
bash "$ROOT/worker/scripts/build.sh"
node -e "
const fs = require('fs');
const bytes = fs.readFileSync(process.argv[1]);
const mod = new WebAssembly.Module(bytes);
const imports = WebAssembly.Module.imports(mod);
if (imports.length !== 0) {
  console.error('Expected 0 WASM imports, got:', imports);
  process.exit(1);
}
console.log('WASM verified: 0 imports,', bytes.length, 'bytes');
" "$ROOT/worker/build/cohors_worker.wasm"
(
    cd "$ROOT/worker"
    node scripts/test-local.mjs
)
echo "Stage 2 OK: zero-import WASM Worker + D1 tests passed."

# ---------------------------------------------------------------------------
# Stage 3: Legacy importer on synthetic dir (and optional --copy-real)
# ---------------------------------------------------------------------------
stage 3 "Legacy importer verification (synthetic + optional /tmp real copy)"
SYNTH_LEGACY="$TMP/legacy-synth"
SYNTH_OUT="$TMP/imported-synth"
mkdir -p "$SYNTH_LEGACY/blobs" "$SYNTH_LEGACY/inbox"
BLOB_CONTENT="synthetic attachment bytes for stage 3"
printf '%s' "$BLOB_CONTENT" > "$SYNTH_LEGACY/blobs/att1.txt"
cat > "$SYNTH_LEGACY/config.json" <<'EOF'
{"baseRef":"main","roles":{}}
EOF
cat > "$SYNTH_LEGACY/tracker.jsonl" <<EOF
{"type":"folder","id":"fld_syn_1","name":"Root","parent_folder_id":null,"created_at":"2026-01-01T00:00:00Z"}
{"type":"project","id":"proj_syn_1","name":"Synth","prefix":"SYN","next_task_number":2,"color":"#3b82f6","folder_id":"fld_syn_1","created_at":"2026-01-01T00:00:00Z"}
{"type":"task","id":"task_syn_1","project_id":"proj_syn_1","number":1,"title":"Verify importer","description":"Synthetic task","status":"todo","priority":"medium","due_date":null,"parent_task_id":null,"position":1.0,"created_at":"2026-01-01T00:01:00Z","updated_at":"2026-01-01T00:01:00Z"}
{"type":"comment","id":"com_syn_1","task_id":"task_syn_1","kind":"user","author_name":"rex","preset_name":null,"thread_id":null,"body":"Spec: verify lossless import","notified_count":0,"created_at":"2026-01-01T00:02:00Z","delivered_at":null,"delivered_to":null,"delivery_note":null,"seq":1}
{"type":"attachment","id":"att_syn_1","task_id":"task_syn_1","comment_id":null,"file_name":"att1.txt","mime":"text/plain","size_bytes":${#BLOB_CONTENT},"blob_path":"blobs/att1.txt","is_image":0,"created_at":"2026-01-01T00:03:00Z"}
EOF

IMP_LOG="$TMP/import-synth.log"
if ! HOME="$SANDBOX_HOME" COHORS_NO_DBUS=1 COHORS_NO_AUTOSTART=1 \
    "$IMPORTER_BIN" --from "$SYNTH_LEGACY" --to "$SYNTH_OUT" --cohors-bin "$COHORS_BIN" >"$IMP_LOG" 2>&1; then
    echo "Stage 3 FAILED: cohors-import-legacy exited non-zero:" >&2
    cat "$IMP_LOG" >&2
    exit 1
fi
grep -q "IMPORT_VERIFIED" "$IMP_LOG" || { cat "$IMP_LOG" >&2; exit 1; }
echo "Stage 3 synthetic import OK: IMPORT_VERIFIED"

if [ -n "$COPY_REAL" ]; then
    REAL_COPY="$TMP/legacy-real-copy"
    REAL_OUT="$TMP/imported-real"
    cp -a "$COPY_REAL" "$REAL_COPY"
    REAL_LOG="$TMP/import-real.log"
    HOME="$SANDBOX_HOME" COHORS_NO_DBUS=1 COHORS_NO_AUTOSTART=1 \
        "$IMPORTER_BIN" --from "$REAL_COPY" --to "$REAL_OUT" --cohors-bin "$COHORS_BIN" >"$REAL_LOG" 2>&1
    if ! grep -q "IMPORT_VERIFIED" "$REAL_LOG"; then
        echo "Stage 3 FAILED: --copy-real import did not report IMPORT_VERIFIED" >&2
        exit 1
    fi
    echo "Stage 3 --copy-real import OK: IMPORT_VERIFIED (real task text redacted; /tmp copy deleted on exit)"
fi

# ---------------------------------------------------------------------------
# Stage 4 & 5: Isolated port-4681 daemon soak, SSR, SSE BWOP, 409 inbox, RSS, backup, SIGTERM
# ---------------------------------------------------------------------------
stage 4 "Isolated port-${SOAK_PORT} daemon soak (SSR, live SSE BWOP, inbox 409, RSS < 32 MiB)"
SOAK_DATA="$TMP/soak-data"
SOAK_RUN="$TMP/soak-run"
mkdir -p -m 0700 "$SOAK_DATA" "$SOAK_RUN"

HOME="$SANDBOX_HOME" \
XDG_CONFIG_HOME="$SANDBOX_CFG" \
XDG_RUNTIME_DIR="$SOAK_RUN" \
COHORS_RUNTIME_DIR="$SOAK_RUN" \
COHORS_NO_DBUS=1 \
COHORS_NO_AUTOSTART=1 \
    "$COHORS_BIN" serve \
        --local-only \
        --port "$SOAK_PORT" \
        --peer-port 0 \
        --data-dir "$SOAK_DATA" \
        --runtime-dir "$SOAK_RUN" \
        --assets-dir "$ROOT/cohors/libs/board_web/assets" \
        >"$TMP/daemon.log" 2>&1 &
DAEMON_PID=$!

# Wait for daemon readiness.
READY=0
for _ in $(seq 1 80); do
    if [ -f "$SOAK_RUN/service.json" ] && curl -sf "http://127.0.0.1:${SOAK_PORT}/api/health" >/dev/null 2>&1; then
        READY=1
        break
    fi
    sleep 0.1
done
if [ "$READY" -ne 1 ]; then
    echo "Stage 4 FAILED: daemon did not become ready on port ${SOAK_PORT}" >&2
    cat "$TMP/daemon.log" >&2
    exit 1
fi

run_cli() {
    HOME="$SANDBOX_HOME" \
    XDG_CONFIG_HOME="$SANDBOX_CFG" \
    XDG_RUNTIME_DIR="$SOAK_RUN" \
    COHORS_RUNTIME_DIR="$SOAK_RUN" \
    COHORS_NO_DBUS=1 \
    COHORS_NO_AUTOSTART=1 \
    COHORS_OWNER=1 \
        "$COHORS_BIN" "$@"
}

# Obtain single-use ticket via IPC and redeem session cookie.
OPEN_JSON=$(run_cli open --json)
TICKET_URL=$(python3 -c 'import json,sys; print(json.loads(sys.stdin.read())["url"])' <<<"$OPEN_JSON")
COOKIE_JAR="$TMP/cookies.txt"
curl -sf -c "$COOKIE_JAR" -o /dev/null "$TICKET_URL"

# Verify SSR HTML + static assets.
SSR_HTML=$(curl -sf -b "$COOKIE_JAR" "http://127.0.0.1:${SOAK_PORT}/")
echo "$SSR_HTML" | grep -q "blood-dom.min.js" || { echo "Stage 4 FAILED: missing blood-dom.min.js in SSR" >&2; exit 1; }
echo "$SSR_HTML" | grep -q "data-bw-theme" || { echo "Stage 4 FAILED: missing data-bw-theme in SSR" >&2; exit 1; }
curl -sf "http://127.0.0.1:${SOAK_PORT}/assets/blood-dom.min.js" >/dev/null
curl -sf "http://127.0.0.1:${SOAK_PORT}/assets/base.css" >/dev/null

# Extract sid and stream live SSE frames while mutating via ctl.sock.
SID=$(python3 -c 'import re,sys; m=re.search(r"/events\?sid=([^'\''\"&]+)", sys.stdin.read()); print(m.group(1) if m else "")' <<<"$SSR_HTML")
[ -n "$SID" ] || { echo "Stage 4 FAILED: could not extract sid from SSR" >&2; exit 1; }

SSE_LOG="$TMP/sse.log"
curl -sN -b "$COOKIE_JAR" "http://127.0.0.1:${SOAK_PORT}/events?sid=${SID}" >"$SSE_LOG" 2>/dev/null &
SSE_PID=$!
sleep 0.3

run_cli project new --name "Soak" --prefix "SOK" --json >/dev/null
TASK_ID=$(run_cli task new --project "SOK" --title "Live SSE frame check" --json | python3 -c 'import json,sys; print(json.loads(sys.stdin.read())["id"])')

SSE_OK=0
for _ in $(seq 1 40); do
    if [ "$(grep -c '^event: bw-op' "$SSE_LOG" 2>/dev/null || echo 0)" -ge 2 ]; then
        SSE_OK=1
        break
    fi
    sleep 0.1
done
kill "$SSE_PID" 2>/dev/null || true
wait "$SSE_PID" 2>/dev/null || true
SSE_PID=""
[ "$SSE_OK" -eq 1 ] || { echo "Stage 4 FAILED: did not receive live event: bw-op frames" >&2; cat "$SSE_LOG" >&2; exit 1; }

# Verify POST /api/inbox/<id>/resolve rejects stale head (409) and competing answers (409).
GOOD_SHA="0123456789abcdef0123456789abcdef01234567"
STALE_SHA="fedcba9876543210fedcba9876543210fedcba98"
INBOX_STALE_ID=$(run_cli inbox ask \
    --kind merge_approval \
    --title "Soak stale head check" \
    --summary "Verify stale head rejection" \
    --task-id "$TASK_ID" \
    --task "SOK-1" \
    --run "run-soak-stale" \
    --ask-name "merge-stale" \
    --expected-head "$GOOD_SHA" \
    --choice approve \
    --choice reject \
    --request-id "ask-soak-stale" \
    --json | python3 -c 'import json,sys; print(json.loads(sys.stdin.read())["id"])')

STALE_RESP=$(curl -sS -w '\n%{http_code}' \
    -b "$COOKIE_JAR" \
    -H "Content-Type: application/json" \
    -H "Origin: http://127.0.0.1:${SOAK_PORT}" \
    -H "Sec-Fetch-Site: same-origin" \
    -d "{\"request_id\":\"res-stale-1\",\"task_id\":\"${TASK_ID}\",\"run_id\":\"run-soak-stale\",\"choice\":\"approve\",\"expected_head_sha\":\"${GOOD_SHA}\",\"actual_head_sha\":\"${STALE_SHA}\"}" \
    "http://127.0.0.1:${SOAK_PORT}/api/inbox/${INBOX_STALE_ID}/resolve")
STALE_CODE=$(echo "$STALE_RESP" | tail -n1)
if [ "$STALE_CODE" != "409" ]; then
    echo "Stage 4 FAILED: expected stale head refusal 409, got HTTP $STALE_CODE: $STALE_RESP" >&2
    exit 1
fi

INBOX_WIN_ID=$(run_cli inbox ask \
    --kind decision \
    --title "Soak competing answer check" \
    --summary "Verify single authoritative answer" \
    --task-id "$TASK_ID" \
    --task "SOK-1" \
    --choice approve \
    --choice reject \
    --request-id "ask-soak-win" \
    --json | python3 -c 'import json,sys; print(json.loads(sys.stdin.read())["id"])')

OK_RESP=$(curl -sS -w '\n%{http_code}' \
    -b "$COOKIE_JAR" \
    -H "Content-Type: application/json" \
    -H "Origin: http://127.0.0.1:${SOAK_PORT}" \
    -H "Sec-Fetch-Site: same-origin" \
    -d "{\"request_id\":\"res-win-1\",\"task_id\":\"${TASK_ID}\",\"choice\":\"approve\"}" \
    "http://127.0.0.1:${SOAK_PORT}/api/inbox/${INBOX_WIN_ID}/resolve")
OK_CODE=$(echo "$OK_RESP" | tail -n1)
[ "$OK_CODE" = "200" ] || { echo "Stage 4 FAILED: expected valid resolve 200, got $OK_CODE: $OK_RESP" >&2; exit 1; }

COMPETE_CODE=$(curl -sS -o /dev/null -w '%{http_code}' \
    -b "$COOKIE_JAR" \
    -H "Content-Type: application/json" \
    -H "Origin: http://127.0.0.1:${SOAK_PORT}" \
    -H "Sec-Fetch-Site: same-origin" \
    -d "{\"request_id\":\"res-compete-2\",\"task_id\":\"${TASK_ID}\",\"choice\":\"reject\"}" \
    "http://127.0.0.1:${SOAK_PORT}/api/inbox/${INBOX_WIN_ID}/resolve")
[ "$COMPETE_CODE" = "409" ] || { echo "Stage 4 FAILED: expected competing answer 409, got $COMPETE_CODE" >&2; exit 1; }

# Check RSS < 32 MiB (32768 kB).
RSS_KB=$(awk '/^VmRSS:/ {print $2}' "/proc/${DAEMON_PID}/status")
echo "Daemon VmRSS: ${RSS_KB} kB"
if [ "${RSS_KB:-999999}" -ge 32768 ]; then
    echo "Stage 4 FAILED: RSS ${RSS_KB} kB >= 32768 kB (32 MiB)" >&2
    exit 1
fi
echo "Stage 4 OK: SSR, live BWOP SSE, stale-head & competing-answer 409, RSS ${RSS_KB} kB < 32 MiB."

# ---------------------------------------------------------------------------
# Stage 5: Backup verification + clean SIGTERM exit 0
# ---------------------------------------------------------------------------
stage 5 "Verified backup snapshot + clean SIGTERM shutdown"
BACKUP_PATH="$TMP/soak-backup.sqlite3"
BACKUP_JSON=$(run_cli backup "$BACKUP_PATH" --json)
echo "$BACKUP_JSON" | grep -q '"verified":true' || { echo "Stage 5 FAILED: backup not verified: $BACKUP_JSON" >&2; exit 1; }
[ -f "$BACKUP_PATH" ] || { echo "Stage 5 FAILED: backup file missing" >&2; exit 1; }

kill -TERM "$DAEMON_PID"
wait "$DAEMON_PID"
DAEMON_EXIT=$?
DAEMON_PID=""
[ "$DAEMON_EXIT" -eq 0 ] || { echo "Stage 5 FAILED: daemon exited $DAEMON_EXIT on SIGTERM (expected 0)" >&2; exit 1; }
echo "Stage 5 OK: backup verified and SIGTERM exited 0."

# ---------------------------------------------------------------------------
# Stage 6: Sandboxed install.sh --no-systemd + uninstall.sh --no-systemd
# ---------------------------------------------------------------------------
stage 6 "Sandboxed install.sh & uninstall.sh (preserving cohors.sqlite3)"
PREFIX="$TMP/local" XDG_CONFIG_HOME="$TMP/cfg" bash "$ROOT/scripts/install.sh" --no-systemd --skip-build --port 4681 --local-only
[ -x "$TMP/local/bin/cohors" ]
[ -f "$TMP/local/share/cohors/assets/blood-dom.min.js" ]
[ -f "$TMP/local/share/cohors/assets/base.css" ]
[ -f "$TMP/cfg/systemd/user/cohors.service" ]
[ -f "$TMP/local/share/applications/cohors.desktop" ]
[ "$(stat -c '%a' "$TMP/local/share/cohors")" = "700" ]
[ "$(stat -c '%a' "$TMP/cfg/cohors")" = "700" ]

# Place a sentinel DB file and verify uninstall preserves it.
printf 'sentinel-db' > "$TMP/local/share/cohors/cohors.sqlite3"
PREFIX="$TMP/local" XDG_CONFIG_HOME="$TMP/cfg" bash "$ROOT/scripts/uninstall.sh" --no-systemd
[ ! -e "$TMP/local/bin/cohors" ]
[ ! -e "$TMP/local/share/cohors/assets/blood-dom.min.js" ]
[ ! -e "$TMP/cfg/systemd/user/cohors.service" ]
[ ! -e "$TMP/local/share/applications/cohors.desktop" ]
[ -f "$TMP/local/share/cohors/cohors.sqlite3" ]
echo "Stage 6 OK: sandboxed install/uninstall clean and cohors.sqlite3 preserved."

# ---------------------------------------------------------------------------
# Stage 7: Zero legacy home-tasks references inside cohors/ or worker/
# ---------------------------------------------------------------------------
stage 7 "Verify zero legacy home-tasks references in cohors/, worker/, and install scripts"
# Exclude build artifacts, node_modules, throwaway import_legacy, and the explicit refusal guard in collector.blood/feedback_tests.blood.
BAD_REFS=$(grep -rn "home-tasks" \
    "$ROOT/cohors/cmd" \
    "$ROOT/cohors/libs" \
    "$ROOT/cohors/systemd" \
    "$ROOT/cohors/desktop" \
    "$ROOT/worker" \
    "$ROOT/scripts/install.sh" \
    "$ROOT/scripts/uninstall.sh" \
    --exclude-dir=node_modules \
    --exclude-dir=build \
    2>/dev/null | grep -v "libs/feedback/collector.blood" | grep -v "libs/feedback/feedback_tests.blood" || true)
if [ -n "$BAD_REFS" ]; then
    echo "Stage 7 FAILED: unexpected home-tasks references found:" >&2
    echo "$BAD_REFS" >&2
    exit 1
fi
echo "Stage 7 OK: zero legacy home-tasks symbols in cohors/, worker/, or install scripts."

# ---------------------------------------------------------------------------
# Stage 8: Multi-peer, web-phone, revocation, crash-replay, alias & recovery suite
# ---------------------------------------------------------------------------
stage 8 "Multi-peer, web-phone, revocation, crash-replay, duplicate-alias & recovery verification"
(
    cd "$ROOT/cohors"
    BLOOD_NO_VERDICT_CACHE=1 "$ROOT/scripts/blood.sh" test cohors_replica cohors_peers cohors_server
)
echo "Stage 8 OK: all multi-peer, phone, revocation, crash-replay, alias & recovery tests passed."

printf '\nALL 8 STAGES PASSED.\n'
