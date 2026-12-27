#!/bin/bash
# Builds the app with its Watch app inside, unsigned, for the simulators, and
# takes a picture of the Watch app with a sample book.
#
#   scripts/watch.sh <folder for the picture and log>
set -euo pipefail
out="${1:?usage: watch.sh OUTPUT_FOLDER}"
mkdir -p "$out"
out="$(cd "$out" && pwd)"
cd "$(dirname "$0")/.."

xcodegen generate --spec project-watch.yml
xcodebuild -project Books.xcodeproj -scheme Books -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath build -skipPackagePluginValidation -skipMacroValidation \
  CODE_SIGNING_ALLOWED=NO build >"$out/build.log" 2>&1 || {
    grep -E "error:" "$out/build.log" | sort -u | head -40 || tail -60 "$out/build.log"
    exit 1
  }

app="$(find build/Build/Products/Debug-iphonesimulator/Books.app/Watch -maxdepth 1 -name '*.app' | head -1)"
[ -n "$app" ] || { echo "FAIL: the iPhone app has no Watch app in it"; exit 1; }
id="$(plutil -extract CFBundleIdentifier raw "$app/Info.plist")"
phone="$(plutil -extract CFBundleIdentifier raw build/Build/Products/Debug-iphonesimulator/Books.app/Info.plist)"
[ "$id" = "$phone.watchkitapp" ] || { echo "FAIL: $id does not belong to $phone"; exit 1; }
echo "PASS: $id is inside $phone"

watch="$(xcrun simctl list devices available -j | python3 -c '
import json, sys
found = [d["udid"] for runtime, devices in json.load(sys.stdin)["devices"].items()
         if "watchOS" in runtime for d in devices]
print(found[0] if found else "")')"
[ -n "$watch" ] || { echo "No Watch simulator here, so no picture."; exit 0; }
xcrun simctl bootstatus "$watch" -b >/dev/null
xcrun simctl install "$watch" "$app"
SIMCTL_CHILD_EARMARK_SAMPLE=1 xcrun simctl launch "$watch" "$id"
sleep 15
xcrun simctl io "$watch" screenshot "$out/watch.png"
# Read to the end: a list cut short counts as a failure of its own.
xcrun simctl spawn "$watch" launchctl list | grep "$id" > /dev/null || { echo "FAIL: it is no longer running"; exit 1; }
echo "PASS: it runs"
