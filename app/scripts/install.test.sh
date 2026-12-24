#!/bin/bash
# Runs install.sh on a Mac with no iPad and no Apple account: a stand-in for
# `xcrun devicectl` pretends an iPad is plugged in, and the app is really built
# for iPad, but unsigned. Uses a home folder of its own.
#
#   EARMARK_BRANCH=<branch> scripts/install.test.sh
set -u
here="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d)"
export HOME="$work/home" CALLS="$work/calls" REAL_XCRUN=/usr/bin/xcrun REAL_XCODEBUILD=/usr/bin/xcodebuild
mkdir -p "$work/bin" "$HOME/Some Folder/Books/app/Config"
printf '// mine\nDEVELOPMENT_TEAM = ABCDE12345\nBUNDLE_ID = com.somebody.books // keep\n' \
  > "$HOME/Some Folder/Books/app/Config/Signing.xcconfig"

# The real tool must know the command the script relies on.
"$REAL_XCRUN" devicectl list devices --quiet --json-output "$work/real.json" >/dev/null || exit 1
grep -q '"devices"' "$work/real.json" || { echo "FAIL: devicectl's list has changed"; exit 1; }
for sub in "install app" "process launch"; do
  # shellcheck disable=SC2086
  help="$("$REAL_XCRUN" devicectl device $sub --help)"
  case "$help" in *--device*--timeout*|*--timeout*--device*) ;; *) echo "FAIL: devicectl $sub"; exit 1 ;; esac
done

cat > "$work/bin/xcrun" <<'SH'
#!/bin/bash
[ "$1" = devicectl ] || exec "$REAL_XCRUN" "$@"
echo "$*" >> "$CALLS"
if [ "$2" = list ]; then
  while [ "$1" != --json-output ]; do shift; done
  cat > "$2" <<'JSON'
{"result":{"devices":[
 {"hardwareProperties":{"deviceType":"iPad","udid":"PLUGGED-IN","reality":"physical"},"deviceProperties":{"name":"Test iPad"},"connectionProperties":{"transportType":"wired"}},
 {"hardwareProperties":{"deviceType":"iPhone","udid":"FAR-AWAY","reality":"physical"},"deviceProperties":{"name":"Other"},"connectionProperties":{"transportType":"localNetwork"}},
 {"hardwareProperties":{"deviceType":"appleWatch","udid":"WATCH"},"connectionProperties":{"transportType":"wired"}}]}}
JSON
elif [ "$3" = install ] && [ ! -e "$CALLS.tried" ]; then
  # The first try fails, as it can over Wi-Fi.
  touch "$CALLS.tried"; echo "Operation timed out"; exit 1
elif [ "$4" = launch ]; then
  echo "its profile has not been explicitly trusted by the user"; exit 1
fi
SH
cat > "$work/bin/xcodebuild" <<'SH'
#!/bin/bash
echo "xcodebuild $*" >> "$CALLS"
args=(CODE_SIGNING_ALLOWED=NO)
while [ $# -gt 0 ]; do
  case "$1" in
    -destination) args+=(-destination generic/platform=iOS); shift ;;
    -allowProvisioning*) ;;
    *) args+=("$1") ;;
  esac
  shift
done
exec "$REAL_XCODEBUILD" "${args[@]}"
SH
chmod +x "$work/bin/"*
# install.sh puts Homebrew first in PATH; the stand-ins are not named there.
export PATH="$work/bin:$PATH"

/bin/bash < "$here/install.sh" 2>&1 | tee "$work/out"
code="${PIPESTATUS[0]}"
echo; echo "--- calls"; cat "$CALLS"
bad=0
want() { grep -qF -- "$1" "$2" && echo "PASS: $1" || { echo "FAIL: $1"; bad=1; }; }
[ "$code" = 0 ] || { echo "FAIL: exit $code"; bad=1; }
want "id=PLUGGED-IN" "$CALLS"
want "DEVELOPMENT_TEAM=ABCDE12345" "$CALLS"
want "device install app --timeout 240 --device PLUGGED-IN" "$CALLS"
want "Trying again" "$work/out"
want "process launch --device PLUGGED-IN com.somebody.books" "$CALLS"
want "VPN & Device Management" "$work/out"
grep -q "FAR-AWAY\|WATCH" "$CALLS" && { echo "FAIL: touched another device"; bad=1; }
exit "$bad"
