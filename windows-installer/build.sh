#!/bin/sh
# Builds MySoundTouch-Setup.exe on Linux (needs: makensis, curl, unzip, sha256sum).
#   sh build.sh            -> ../MySoundTouch-Setup.exe
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
APP="$HERE/../app"
NODE_VERSION=${NODE_VERSION:-v26.14.0}
WORK=${WORK:-/tmp/mst-build}
OUT=${OUT:-"$HERE/../MySoundTouch-Setup.exe"}
VERSION=$(sed -n 's/.*"version": *"\([0-9.]*\)".*/\1/p' "$APP/package.json")

rm -rf "$WORK/stage"; mkdir -p "$WORK/stage" "$WORK/node"
# 1. Node.js for Windows, checked against the official checksum.
Z="node-$NODE_VERSION-win-x64.zip"
if [ ! -f "$WORK/node/$Z" ]; then
  curl -fsSL -o "$WORK/node/$Z" "https://nodejs.org/dist/$NODE_VERSION/$Z"
  curl -fsSL -o "$WORK/node/SHASUMS256.txt" "https://nodejs.org/dist/$NODE_VERSION/SHASUMS256.txt"
fi
(cd "$WORK/node" && grep " $Z\$" SHASUMS256.txt | sha256sum -c -)
unzip -q -o -j "$WORK/node/$Z" "node-$NODE_VERSION-win-x64/node.exe" "node-$NODE_VERSION-win-x64/LICENSE" -d "$WORK/node"
cp "$WORK/node/node.exe" "$WORK/stage/MySoundTouch.exe"
cp "$WORK/node/LICENSE" "$WORK/stage/NODE-LICENSE.txt"

# 2. The app, without the .bat/Docker/test extras, and with the neutral speaker picture.
cp -r "$APP/lib" "$APP/public" "$APP/server.js" "$APP/package.json" "$WORK/stage/"
cp "$HERE/speaker-neutral.jpg" "$WORK/stage/public/speaker.jpg"
cp "$HERE/launcher.js" "$WORK/stage/"
sed 's/$/\r/' "$HERE/restart.cmd" > "$WORK/stage/restart.cmd"
cp "$HERE/LICENSE.txt" "$WORK/stage/LICENSE.txt"

# 3. Installer.
cd "$HERE"
makensis -V2 -DVERSION="$VERSION" -DSTAGE="$WORK/stage" -DOUTFILE="$OUT" installer.nsi
ls -l "$OUT"
