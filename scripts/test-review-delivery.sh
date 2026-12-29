#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../cohors"
tmp=$(mktemp -d)
trap 'rm -f "$tmp/t3" "$tmp/sends"; rmdir "$tmp"' EXIT
export COHORS_T3="$tmp/t3" COHORS_REVIEW_FAKE="$tmp/t3" BLOOD_NO_VERDICT_CACHE=1
cat > "$tmp/t3" <<'FAKE'
#!/bin/sh
set -eu
[ "$1" = thread ] && [ "$3" = fake-review ] || exit 2
case "$2" in
  show)
    [ "$4" = --json ] || exit 2
    if [ "$COHORS_REVIEW_MODE" = mismatch ]; then
      echo ServerOwnsDatabaseError >&2
      exit 1
    fi
    echo '{}' ;;
  send)
    [ "$4" = 'test message' ] || exit 2
    echo "$COHORS_REVIEW_MODE" >> "${0%/*}/sends"
    [ "$COHORS_REVIEW_MODE" = success ] ;;
  *) exit 2 ;;
esac
FAKE
chmod +x "$tmp/t3"
export COHORS_REVIEW_MODE=success
blood test -k 'automatic review delivery' -k 'ctl.sock round-trip' -k 'host-routed handoffs'
for mode in failure mismatch; do
  COHORS_REVIEW_MODE=$mode blood test cohors_domain -k 'automatic review delivery fake CLI'
done
[[ $(cat "$tmp/sends") == $'success\nfailure' ]]
