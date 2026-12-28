#!/usr/bin/env bash
# Run the pinned Blood toolchain of this checkout (see scripts/install-toolchain.sh).
# BLOOD_TOOLCHAIN=local ignores the `toolchain` pin's version switch, so the
# compiler under .toolchain/ is the one that runs, never ~/.blood/bin.
#
# Usage: scripts/blood.sh check|lint|test|build|... [args]
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
BLOOD="$ROOT/.toolchain/blood-0.0.25/blood"

if [ ! -x "$BLOOD" ]; then
    echo "blood.sh: $BLOOD is missing; run: bash scripts/install-toolchain.sh" >&2
    exit 1
fi

export BLOOD_TOOLCHAIN=local
# Tests that start a stand-in service find the compiler that runs them here.
export COHORS_BLOOD="$BLOOD"
exec "$BLOOD" "$@"
