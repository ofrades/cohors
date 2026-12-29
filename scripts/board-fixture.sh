#!/usr/bin/env bash
# Run from any directory. Pass a test command or leave running for manual checks.
set -euo pipefail
cd "$(dirname "$0")/../cohors"
bin=${COHORS_BIN:-$PWD/build/cohors}
port=${BOARD_PORT:-17441}
tmp=$(mktemp -d)
export XDG_RUNTIME_DIR="$tmp" XDG_DATA_HOME="$tmp" COHORS_NO_DBUS=1
export BOARD_URL="http://127.0.0.1:$port"
"$bin" serve --local-only --data-dir "$tmp/data" --port "$port" \
  --assets-dir "$PWD/libs/board_web/assets" &
daemon=$!
cleanup() {
  kill "$daemon" 2>/dev/null || true
  wait "$daemon" || true
  rm -rf "$tmp"
}
trap cleanup EXIT
for i in {1..100}; do
  kill -0 "$daemon"
  if [[ -S "$tmp/cohors/ctl.sock" ]] && curl -fs "$BOARD_URL/api/health" >/dev/null; then break; fi
  sleep .05
done
"$bin" project new --name Fixture --prefix FIX
"$bin" task new --project FIX --title 'Review fixture'
echo "Fixture at $BOARD_URL"
if (( $# )); then "$@"; else wait "$daemon"; fi
