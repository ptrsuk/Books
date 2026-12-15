#!/bin/sh
# Builds the Mac Catalyst app and has it test itself against a Books server:
# it signs in, opens and reads a book and a PDF, plays every audiobook, and
# checks its own state after each step. Pictures of each screen and log.txt
# land in the output folder. Exits non-zero if the build or any check fails.
#
#   BOOKS_TEST_SERVER=http://localhost:8080 BOOKS_TEST_USER=me \
#   BOOKS_TEST_PASSWORD=... scripts/selftest.sh [output-folder]
#
# The server's library needs an EPUB, a PDF and an audiobook. The app plays
# audio muted. Run it from a Mac with Xcode; nothing is installed or signed
# beyond an ad-hoc signature, which cannot carry the entitlement for the
# folder shared with the widgets, so the widgets are not exercised here.
set -u
cd "$(dirname "$0")/.." || exit 1
: "${BOOKS_TEST_SERVER:?set BOOKS_TEST_SERVER}" "${BOOKS_TEST_USER:?set BOOKS_TEST_USER}" "${BOOKS_TEST_PASSWORD:?set BOOKS_TEST_PASSWORD}"
OUT="${1:-build/selftest}"
[ -d Books.xcodeproj ] || xcodegen generate >/dev/null || exit 1
xcodebuild -quiet -project Books.xcodeproj -scheme Books \
  -destination 'platform=macOS,variant=Mac Catalyst' -derivedDataPath build \
  CODE_SIGN_IDENTITY=- CODE_SIGNING_REQUIRED=NO AD_HOC_CODE_SIGNING_ALLOWED=YES CODE_SIGN_ENTITLEMENTS= build > build/selftest-build.log 2>&1 || {
    grep -E "error:" build/selftest-build.log | sort -u | head -30
    echo "BUILD FAILED"; exit 2
}
rm -rf "$OUT"; mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
BOOKS_SELFTEST_DIR="$OUT" BOOKS_SELFTEST_SERVER="$BOOKS_TEST_SERVER" BOOKS_SELFTEST_USER="$BOOKS_TEST_USER" \
BOOKS_SELFTEST_PASSWORD="$BOOKS_TEST_PASSWORD" \
  build/Build/Products/Debug-maccatalyst/Books.app/Contents/MacOS/Books > "$OUT/stdout.txt" 2>&1 &
APP=$!
# The run takes about two minutes; give up after five.
( sleep 300; kill "$APP" ) >/dev/null 2>&1 & WATCH=$!
wait "$APP"; RC=$?
{ pkill -P "$WATCH"; kill "$WATCH"; wait "$WATCH"; } >/dev/null 2>&1
grep -E "^(PASS|FAIL|TIMED OUT|finished)" "$OUT/log.txt"
[ "$RC" = 0 ] && grep -q "every check passed" "$OUT/log.txt" || { echo "SELF-TEST FAILED (exit $RC), see $OUT/log.txt"; exit 1; }
