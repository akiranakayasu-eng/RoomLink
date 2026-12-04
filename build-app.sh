#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
app="${1:-$PWD/build/RoomLink.app}"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources/web/public" "$app/Contents/Resources/web/minutes/public"
cp macos/Info.plist "$app/Contents/"
cp server.mjs "$app/Contents/Resources/web/"
cp public/* "$app/Contents/Resources/web/public/"
cp minutes/*.mjs "$app/Contents/Resources/web/minutes/"
cp minutes/public/* "$app/Contents/Resources/web/minutes/public/"
xcrun swiftc -O -parse-as-library -module-cache-path "$PWD/build/modules" -target arm64-apple-macos13.0 \
  macos/FaceTracker.swift macos/RoomLink.swift -o "$app/Contents/MacOS/RoomLink"
codesign --force --sign - "$app"
codesign --verify --strict "$app"
