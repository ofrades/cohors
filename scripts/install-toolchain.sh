#!/usr/bin/env bash
# Install the pinned Blood toolchain into .toolchain/ (gitignored) inside this checkout.
#
# Downloads nothing when a verified copy is already present, so the proof command
# works offline. Every archive and the installed compiler are checked against
# pinned SHA-256 values before use. Never touches ~/.blood.
#
# Usage: bash scripts/install-toolchain.sh
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
VERSION=0.0.25
TARGET="$ROOT/.toolchain/blood-$VERSION"
BASE="https://github.com/anomalyco/blood/releases/download/v$VERSION"

# ARCHIVE_SHA comes from SHA256SUMS.txt of the release; BLOOD_BIN_SHA is the
# compiler inside that verified archive, so an existing install is checked too.
case "$(uname -sm)" in
    "Linux x86_64")
        HOST=linux-x86_64
        ARCHIVE_SHA=0c5e90877eda2a174500dbe02f37b35b0c5e771a7e60919b3eb42cb517fd7e84
        BLOOD_BIN_SHA=1b4f8035447afe307ce1c48239579948ddab8b0014e09f44661e7eafd63192de ;;
    "Linux aarch64")
        HOST=linux-arm64
        ARCHIVE_SHA=68a0dd09f4386ee8a39c4120857e015fc94afa1830ca98341bb7a0fb294b2249
        BLOOD_BIN_SHA=aaa7315603a5396171a94babf95bfb3b499df3a542764e7154ce1366ef841580 ;;
    *) echo "install-toolchain: no prebuilt blood $VERSION for $(uname -sm)" >&2; exit 1 ;;
esac

say() { echo "install-toolchain: $*" >&2; }
die() { say "$*"; exit 1; }

need() { command -v "$1" >/dev/null 2>&1 || die "missing required tool: $1"; }

# Prints the lowercase SHA-256 of a file.
sha256_of() {
    if command -v sha256sum >/dev/null 2>&1; then
        sha256sum -- "$1" | cut -d' ' -f1
    else
        need shasum
        shasum -a 256 -- "$1" | cut -d' ' -f1
    fi
}

# Verifies a file against an expected digest and fails the script on mismatch.
verify() {
    local actual
    actual=$(sha256_of "$1")
    if [ "$actual" != "$2" ]; then
        die "SHA-256 mismatch for $(basename -- "$1"): expected $2, got $actual"
    fi
}

# A complete install is a compiler plus its precompiled std store; they must stay together.
installed() { [ -x "$TARGET/blood" ] && [ -s "$TARGET/std-store/sysroot.k2" ]; }

if installed; then
    verify "$TARGET/blood" "$BLOOD_BIN_SHA"
    say "blood $VERSION already installed and verified at $TARGET"
    exit 0
fi

need curl
need tar

# Stage beside the target (same filesystem), so the final move is an atomic rename.
mkdir -p "$ROOT/.toolchain"
STAGE=$(mktemp -d "$ROOT/.toolchain/.install-$VERSION.XXXXXX")
trap 'rm -rf -- "$STAGE"' EXIT

ARCHIVE="blood-$VERSION-$HOST.tar.gz"
say "downloading $BASE/$ARCHIVE"
curl -fsSL --retry 3 -o "$STAGE/$ARCHIVE" "$BASE/$ARCHIVE" || die "download failed: $ARCHIVE"
verify "$STAGE/$ARCHIVE" "$ARCHIVE_SHA"

mkdir -p "$STAGE/root"
tar -xzf "$STAGE/$ARCHIVE" -C "$STAGE/root" || die "unpack failed"
[ -x "$STAGE/root/blood" ] || die "archive has no compiler at its root"
[ -s "$STAGE/root/std-store/sysroot.k2" ] || die "archive has no precompiled std store at its root"
verify "$STAGE/root/blood" "$BLOOD_BIN_SHA"

# A half-written target from an interrupted run is replaced; a complete one was handled above.
if [ -e "$TARGET" ]; then
    say "replacing incomplete $TARGET"
    rm -rf -- "$TARGET"
fi
mv "$STAGE/root" "$TARGET" || die "could not move the toolchain into place"
say "installed blood $VERSION ($HOST) at $TARGET"
