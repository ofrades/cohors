#!/usr/bin/env bash
# Rootless Omarchy/Arch uninstaller for Cohors.
# Stops/disables cohors.service and removes binary, unit, assets, and .desktop entry.
# NEVER deletes $PREFIX/share/cohors/ data (cohors.sqlite3, blobs/, feedback/, backups/) or $XDG_CONFIG_HOME/cohors/.
set -euo pipefail

PREFIX="${PREFIX:-$HOME/.local}"
XDG_CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"
NO_SYSTEMD=0

usage() {
    cat <<'EOF'
Usage: scripts/uninstall.sh [options]
  --prefix DIR         Install prefix (default: $HOME/.local)
  --no-systemd         Remove files without calling systemctl --user
  -h, --help           Show this help
EOF
}

while [ $# -gt 0 ]; do
    case "$1" in
        --prefix)
            [ $# -ge 2 ] || { echo "uninstall.sh: --prefix requires a value" >&2; exit 1; }
            PREFIX="$2"; shift 2 ;;
        --no-systemd)
            NO_SYSTEMD=1; shift ;;
        -h|--help)
            usage; exit 0 ;;
        *)
            echo "uninstall.sh: unknown argument: $1" >&2
            usage >&2
            exit 1 ;;
    esac
done

BINDIR="$PREFIX/bin"
DATADIR="$PREFIX/share/cohors"
ASSETSDIR="$DATADIR/assets"
APPDIR="$PREFIX/share/applications"
UNITDIR="$XDG_CONFIG_HOME/systemd/user"

if [ "$NO_SYSTEMD" -eq 0 ]; then
    systemctl --user disable --now cohors.service 2>/dev/null || true
fi

rm -f "$BINDIR/cohors" "$BINDIR/cohors.new"
rm -f "$ASSETSDIR/blood-dom.min.js" "$ASSETSDIR/base.css"
rmdir "$ASSETSDIR" 2>/dev/null || true
rm -f "$UNITDIR/cohors.service" "$UNITDIR/cohors.service.new"
rm -f "$APPDIR/cohors.desktop" "$APPDIR/cohors.desktop.new"

if [ "$NO_SYSTEMD" -eq 0 ]; then
    systemctl --user daemon-reload 2>/dev/null || true
fi

echo "uninstall.sh: removed cohors binary, assets, unit, and desktop entry."
echo "  preserved data directory: $DATADIR"
