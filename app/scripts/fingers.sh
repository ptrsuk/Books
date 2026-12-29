#!/bin/sh
# Touches the app in a simulator as a finger does, and checks what comes of it.
# Takes the same settings as selftest.sh, and needs BOOKS_TEST_SIMULATOR.
#   scripts/fingers.sh [output-folder]
set -u
cd "$(dirname "$0")/.." || exit 1
: "${BOOKS_TEST_SERVER:?set BOOKS_TEST_SERVER}" "${BOOKS_TEST_USER:?set BOOKS_TEST_USER}" "${BOOKS_TEST_PASSWORD:?set BOOKS_TEST_PASSWORD}" "${BOOKS_TEST_SIMULATOR:?set BOOKS_TEST_SIMULATOR}"
OUT="${1:-build/fingers}"
rm -rf "$OUT"; mkdir -p "$OUT/app" build
OUT="$(cd "$OUT" && pwd)"
xcodegen generate --spec project-fingers.yml >/dev/null || exit 1
UDID="$(xcrun simctl list devices available | grep -E "^ +$BOOKS_TEST_SIMULATOR" | tail -1 | grep -oE '[0-9A-F-]{36}')"
[ -n "$UDID" ] || { echo "no simulator called $BOOKS_TEST_SIMULATOR"; exit 2; }
# What xcodebuild is given with this prefix, the tests get without it.
export TEST_RUNNER_BOOKS_SELFTEST_DIR="$OUT/app" TEST_RUNNER_BOOKS_SELFTEST_SERVER="$BOOKS_TEST_SERVER" \
  TEST_RUNNER_BOOKS_SELFTEST_USER="$BOOKS_TEST_USER" TEST_RUNNER_BOOKS_SELFTEST_PASSWORD="$BOOKS_TEST_PASSWORD"
xcodebuild test -project Books.xcodeproj -scheme Fingers -destination "platform=iOS Simulator,id=$UDID" -derivedDataPath build \
  -resultBundlePath "$OUT/result.xcresult" -test-iterations 3 -run-tests-until-failure -skipPackagePluginValidation -skipMacroValidation \
  CODE_SIGN_IDENTITY=- CODE_SIGNING_REQUIRED=NO AD_HOC_CODE_SIGNING_ALLOWED=YES CODE_SIGN_ENTITLEMENTS= > "$OUT/log.txt" 2>&1
RC=$?
grep -E "error:|Test Case .*(passed|failed)|\*\* TEST" "$OUT/log.txt" | sort -u | head -40
[ "$RC" = 0 ] || tail -40 "$OUT/app/log.txt"
xcrun xcresulttool export attachments --path "$OUT/result.xcresult" --output-path "$OUT/pictures" >/dev/null 2>&1
rm -rf "$OUT/result.xcresult"
exit $RC
