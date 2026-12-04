#!/bin/sh
# Installs My SoundTouch as a systemd service on Linux. Run: sudo sh scripts/install-linux-service.sh
set -e
APPDIR="$(cd "$(dirname "$0")/.." && pwd)"
NODE="$(command -v node || true)"
[ -n "$NODE" ] || { echo "Please install Node.js 22 or newer first (https://nodejs.org)."; exit 1; }
RUNUSER="${SUDO_USER:-$(id -un)}"
cat > /etc/systemd/system/my-soundtouch.service <<UNIT
[Unit]
Description=My SoundTouch
After=network-online.target
Wants=network-online.target

[Service]
User=$RUNUSER
WorkingDirectory=$APPDIR
ExecStart=$NODE $APPDIR/server.js
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --now my-soundtouch
echo "Done. Check it with: systemctl status my-soundtouch"
