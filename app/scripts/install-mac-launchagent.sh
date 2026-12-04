#!/bin/sh
# Starts My SoundTouch automatically when you log in on a Mac. Run: sh scripts/install-mac-launchagent.sh
set -e
APPDIR="$(cd "$(dirname "$0")/.." && pwd)"
NODE="$(command -v node || true)"
[ -n "$NODE" ] || { echo "Please install Node.js 22 or newer first (https://nodejs.org)."; exit 1; }
PLIST="$HOME/Library/LaunchAgents/com.mysoundtouch.server.plist"
mkdir -p "$HOME/Library/LaunchAgents" "$APPDIR/data"
cat > "$PLIST" <<P
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.mysoundtouch.server</string>
  <key>ProgramArguments</key><array><string>$NODE</string><string>$APPDIR/server.js</string></array>
  <key>WorkingDirectory</key><string>$APPDIR</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$APPDIR/data/log.txt</string>
  <key>StandardErrorPath</key><string>$APPDIR/data/log.txt</string>
</dict></plist>
P
launchctl unload "$PLIST" 2>/dev/null || true
launchctl load "$PLIST"
echo "Done. My SoundTouch is running and will start whenever you log in."
