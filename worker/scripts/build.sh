#!/usr/bin/env bash
# Build the zero-import WASM module of the Worker (`--opt z` keeps it under 300 KiB).
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
mkdir -p build
../scripts/blood.sh build cohors_worker.cw_root --target wasm32-unknown-unknown --emit cdylib --opt z -o build/cohors_worker.wasm
