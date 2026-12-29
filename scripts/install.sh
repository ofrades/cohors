#!/usr/bin/env bash
# Rootless Omarchy/Arch installer for Cohors (strictly under $PREFIX and $XDG_CONFIG_HOME).
# Never uses sudo, never installs system packages, and creates zero legacy aliases.
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
PREFIX="${PREFIX:-$HOME/.local}"
XDG_CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"
PORT="4680"
PEER_PORT="4682"
AUTHORITY=""
LOCAL_ONLY=0
NO_SYSTEMD=0
SKIP_BUILD=0

usage() {
    cat <<'EOF'
Usage: scripts/install.sh [options]
  --prefix DIR         Install prefix (default: $HOME/.local)
  --port PORT          Loopback/tailnet web port (default: 4680)
  --peer-port PORT     Tailnet peer sync port (default: 4682)
  --authority NODE     Pin desktop authority Tailscale node ID (replica enrollment)
  --local-only         Disable tailnet listeners and peer sync
  --no-systemd         Install files without calling systemctl --user
  --skip-build         Use existing cohors/build/cohors binary without rebuilding/testing
  -h, --help           Show this help
EOF
}

while [ $# -gt 0 ]; do
    case "$1" in
        --prefix)
            [ $# -ge 2 ] || { echo "install.sh: --prefix requires a value" >&2; exit 1; }
            PREFIX="$2"; shift 2 ;;
        --port)
            [ $# -ge 2 ] || { echo "install.sh: --port requires a value" >&2; exit 1; }
            PORT="$2"; shift 2 ;;
        --peer-port)
            [ $# -ge 2 ] || { echo "install.sh: --peer-port requires a value" >&2; exit 1; }
            PEER_PORT="$2"; shift 2 ;;
        --authority)
            [ $# -ge 2 ] || { echo "install.sh: --authority requires a value" >&2; exit 1; }
            AUTHORITY="$2"; shift 2 ;;
        --local-only)
            LOCAL_ONLY=1; shift ;;
        --no-systemd)
            NO_SYSTEMD=1; shift ;;
        --skip-build)
            SKIP_BUILD=1; shift ;;
        -h|--help)
            usage; exit 0 ;;
        *)
            echo "install.sh: unknown argument: $1" >&2
            usage >&2
            exit 1 ;;
    esac
done

case "$PORT" in
    ''|*[!0-9]*) echo "install.sh: invalid --port: $PORT" >&2; exit 1 ;;
esac
case "$PEER_PORT" in
    ''|*[!0-9]*) echo "install.sh: invalid --peer-port: $PEER_PORT" >&2; exit 1 ;;
esac

BINDIR="$PREFIX/bin"
DATADIR="$PREFIX/share/cohors"
ASSETSDIR="$DATADIR/assets"
APPDIR="$PREFIX/share/applications"
CONFIGDIR="$XDG_CONFIG_HOME/cohors"
UNITDIR="$XDG_CONFIG_HOME/systemd/user"
BIN_SRC="$ROOT/cohors/build/cohors"

if [ "$SKIP_BUILD" -eq 0 ]; then
    echo "install.sh: running workspace check, lint, test, and release build..."
    (
        cd "$ROOT/cohors"
        "$ROOT/scripts/blood.sh" check
        "$ROOT/scripts/blood.sh" lint
        "$ROOT/scripts/blood.sh" test
        mkdir -p build
        "$ROOT/scripts/blood.sh" build cohors.main -o build/cohors
    )
fi

if [ ! -x "$BIN_SRC" ]; then
    echo "install.sh: built binary not found at $BIN_SRC" >&2
    exit 1
fi

# Create directories; private state and config directories must be 0700.
mkdir -p "$BINDIR" "$ASSETSDIR" "$APPDIR" "$UNITDIR"
mkdir -p -m 0700 "$DATADIR" "$CONFIGDIR"
chmod 0700 "$DATADIR" "$CONFIGDIR"

# Install binary atomically via .new + mv.
install -m 0755 "$BIN_SRC" "$BINDIR/cohors.new"
mv -f "$BINDIR/cohors.new" "$BINDIR/cohors"

# Install web assets.
install -m 0644 "$ROOT/cohors/libs/board_web/assets/blood-dom.min.js" "$ASSETSDIR/blood-dom.min.js"
install -m 0644 "$ROOT/cohors/libs/board_web/assets/base.css" "$ASSETSDIR/base.css"

# Build optional ExecStart flags.
EXTRA_ARGS=""
if [ "$LOCAL_ONLY" -eq 1 ]; then
    EXTRA_ARGS="$EXTRA_ARGS --local-only"
fi
if [ -n "$AUTHORITY" ]; then
    EXTRA_ARGS="$EXTRA_ARGS --authority $AUTHORITY"
fi

escape_sed() {
    printf '%s' "$1" | sed 's/[&|]/\\&/g'
}

# Render systemd user unit.
sed \
    -e "s|@BINDIR@|$(escape_sed "$BINDIR")|g" \
    -e "s|@PORT@|$(escape_sed "$PORT")|g" \
    -e "s|@PEERPORT@|$(escape_sed "$PEER_PORT")|g" \
    -e "s|@DATADIR@|$(escape_sed "$DATADIR")|g" \
    -e "s|@ASSETSDIR@|$(escape_sed "$ASSETSDIR")|g" \
    -e "s|@EXTRA_ARGS@|$(escape_sed "$EXTRA_ARGS")|g" \
    "$ROOT/cohors/systemd/cohors.service.in" > "$UNITDIR/cohors.service.new"
chmod 0644 "$UNITDIR/cohors.service.new"
mv -f "$UNITDIR/cohors.service.new" "$UNITDIR/cohors.service"

# Render Omarchy desktop launcher entry.
sed \
    -e "s|@BINDIR@|$(escape_sed "$BINDIR")|g" \
    "$ROOT/cohors/desktop/cohors.desktop.in" > "$APPDIR/cohors.desktop.new"
chmod 0644 "$APPDIR/cohors.desktop.new"
mv -f "$APPDIR/cohors.desktop.new" "$APPDIR/cohors.desktop"

# On upgrade with systemd enabled, take a verified pre-upgrade backup before restarting.
if [ "$NO_SYSTEMD" -eq 0 ]; then
    if [ -f "$DATADIR/cohors.sqlite3" ] && systemctl --user is-active --quiet cohors.service 2>/dev/null; then
        mkdir -p -m 0700 "$DATADIR/backups"
        BACKUP_FILE="$DATADIR/backups/pre-upgrade-$(date -u +%Y%m%dT%H%M%SZ).sqlite3"
        echo "install.sh: backing up live store to $BACKUP_FILE before restart..."
        "$BINDIR/cohors" backup "$BACKUP_FILE" --json >/dev/null
    fi
    systemctl --user daemon-reload
    systemctl --user enable cohors.service
    systemctl --user restart cohors.service
fi

echo "install.sh: installed cohors to $BINDIR/cohors"
echo "  assets:  $ASSETSDIR"
echo "  unit:    $UNITDIR/cohors.service"
echo "  desktop: $APPDIR/cohors.desktop"
