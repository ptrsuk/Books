#!/bin/sh
# Builds the Mac Catalyst app and has it test itself against a Books server:
# it signs in, opens and reads a book and a PDF, plays every audiobook, and
# checks its own state after each step. Pictures of each screen and log.txt
# land in the output folder. Exits non-zero if the build or any check fails.
#
#   BOOKS_TEST_SERVER=http://localhost:8080 BOOKS_TEST_USER=me \
#   BOOKS_TEST_PASSWORD=... scripts/selftest.sh [output-folder]
#
# BOOKS_TEST_SIMULATOR=iPhone (or iPad, or a device's full name) runs it in that
# simulator instead of as a Mac app.
#
# BOOKS_TEST_MODE=corpus opens every book, PDF and audiobook on the server
# instead (see tools/synth-library/awkward.py for a library of hard cases;
# BOOKS_TEST_ONLY=words,more keeps to matching titles and BOOKS_TEST_REPEAT=5
# goes round them that many times, to watch memory). BOOKS_TEST_MODE=library
# measures loading and memory with a large library (tools/synth-library/gen.py).
#
# BOOKS_TEST_AI=http://localhost:8099/v1 also tries people, story and questions,
# with the pretend service that `python3 scripts/pretend-ai.py 8099` starts.
#
# The server's library needs an EPUB, a PDF and an audiobook; tools/demo-library
# makes one that will do (with BOOKS_TEST_PDF_WORD=whale and
# BOOKS_TEST_PDF_PHRASE="the sea", words that are in its PDF). The app plays
# audio muted. Run it from a Mac with Xcode; nothing is installed or signed
# beyond an ad-hoc signature, which cannot carry the entitlement for the
# folder shared with the widgets, so the widgets are not exercised here.
set -u
cd "$(dirname "$0")/.." || exit 1
: "${BOOKS_TEST_SERVER:?set BOOKS_TEST_SERVER}" "${BOOKS_TEST_USER:?set BOOKS_TEST_USER}" "${BOOKS_TEST_PASSWORD:?set BOOKS_TEST_PASSWORD}"
OUT="${1:-build/selftest}"
[ -d Books.xcodeproj ] || xcodegen generate >/dev/null || exit 1
mkdir -p build
if [ -n "${BOOKS_TEST_SIMULATOR:-}" ]; then
  # On the newest system there is.
  UDID="$(xcrun simctl list devices available | grep -E "^ +$BOOKS_TEST_SIMULATOR" | tail -1 | grep -oE '[0-9A-F-]{36}')"
  [ -n "$UDID" ] || { echo "no simulator called $BOOKS_TEST_SIMULATOR"; exit 2; }
  xcrun simctl list devices | grep "$UDID"
  DESTINATION="platform=iOS Simulator,id=$UDID"
else
  DESTINATION='platform=macOS,variant=Mac Catalyst'
fi
xcodebuild -quiet -project Books.xcodeproj -scheme Books \
  -destination "$DESTINATION" -derivedDataPath build -skipPackagePluginValidation -skipMacroValidation \
  CODE_SIGN_IDENTITY=- CODE_SIGNING_REQUIRED=NO AD_HOC_CODE_SIGNING_ALLOWED=YES CODE_SIGN_ENTITLEMENTS= build > build/selftest-build.log 2>&1 || {
    grep -E "error:" build/selftest-build.log | sort -u | head -30
    echo "BUILD FAILED"; exit 2
}
rm -rf "$OUT"; mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
set -- "BOOKS_SELFTEST_DIR=$OUT" "BOOKS_SELFTEST_SERVER=$BOOKS_TEST_SERVER" "BOOKS_SELFTEST_USER=$BOOKS_TEST_USER" \
  "BOOKS_SELFTEST_PASSWORD=$BOOKS_TEST_PASSWORD" "BOOKS_SELFTEST_MODE=${BOOKS_TEST_MODE:-}" "BOOKS_SELFTEST_ONLY=${BOOKS_TEST_ONLY:-}" \
  "BOOKS_SELFTEST_REPEAT=${BOOKS_TEST_REPEAT:-}" "BOOKS_SELFTEST_PDF_WORD=${BOOKS_TEST_PDF_WORD:-}" "BOOKS_SELFTEST_PDF_PHRASE=${BOOKS_TEST_PDF_PHRASE:-}" \
  "BOOKS_SELFTEST_AI=${BOOKS_TEST_AI:-}"
if [ -n "${BOOKS_TEST_SIMULATOR:-}" ]; then
  APP_FOLDER=build/Build/Products/Debug-iphonesimulator/Books.app
  xcrun simctl boot "$UDID" 2>/dev/null
  xcrun simctl bootstatus "$UDID" >/dev/null
  xcrun simctl install "$UDID" "$APP_FOLDER" || exit 2
  # What simctl is given with this prefix, the app gets without it.
  for each in "$@"; do export "SIMCTL_CHILD_$each"; done
  xcrun simctl launch --console-pty "$UDID" "$(plutil -extract CFBundleIdentifier raw "$APP_FOLDER/Info.plist")" > "$OUT/stdout.txt" 2>&1 &
else
  env "$@" build/Build/Products/Debug-maccatalyst/Books.app/Contents/MacOS/Books > "$OUT/stdout.txt" 2>&1 &
fi
APP=$!
# BOOKS_TEST_BUSY=4 keeps the machine busy with that many other things, to see the app when all is slow.
BUSY=""
if [ "${BOOKS_TEST_BUSY:-0}" -gt 0 ]; then
  # Once the app is running: a simulator starved from the start may never open it.
  for _ in $(seq 120); do [ -f "$OUT/log.txt" ] && break; sleep 1; done
  for _ in $(seq "$BOOKS_TEST_BUSY"); do yes >/dev/null & BUSY="$BUSY $!"; done
fi
# The usual run takes about two minutes; give up after BOOKS_TEST_TIMEOUT seconds (default 300).
( sleep "${BOOKS_TEST_TIMEOUT:-300}"; kill "$APP" ) >/dev/null 2>&1 & WATCH=$!
wait "$APP"; RC=$?
[ -z "$BUSY" ] || kill $BUSY
{ pkill -P "$WATCH"; kill "$WATCH"; wait "$WATCH"; } >/dev/null 2>&1
grep -E "^(PASS|FAIL|TIMED OUT|finished)" "$OUT/log.txt"
if [ "$RC" != 0 ] && ! grep -q "^finished" "$OUT/log.txt"; then
  echo "THE APP STOPPED (exit $RC) after: $(grep "^opening" "$OUT/log.txt" | tail -1)"
  grep -iE "fatal|crash|exception" "$OUT/stdout.txt" | tail -5
fi
[ "$RC" = 0 ] && grep -q "every check passed" "$OUT/log.txt" || { echo "SELF-TEST FAILED (exit $RC), see $OUT/log.txt"; exit 1; }
