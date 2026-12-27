#!/bin/bash
# Puts the newest Earmark on the iPads and iPhones plugged into this Mac:
# fetches the code, builds and signs the app, installs it and opens it.
#
#   curl -fsSL https://raw.githubusercontent.com/ptrsuk/Books/main/app/scripts/install.sh | bash
#
# It needs Xcode, signed in to an Apple ID, and a filled-in Signing.xcconfig
# (see app/README.md) in any copy of the code in your home folder. That copy is
# only read: the app is built in a folder of this script's own, so your changes
# are safe. Set EARMARK_BRANCH to install something other than main, and
# EARMARK_WATCH=1 to put the Apple Watch app in as well.
set -u

HOME_OF_BUILD="$HOME/Library/Caches/EarmarkInstall"
CODE="$HOME_OF_BUILD/code"
LOG="$HOME_OF_BUILD/build.log"
REPO="${EARMARK_REPO:-https://github.com/ptrsuk/Books.git}"
BRANCH="${EARMARK_BRANCH:-main}"

say() { printf '\n== %s\n' "$1"; }
stop() { printf '\nSTOPPED: %s\n' "$1"; exit 1; }

# The value of a setting in an .xcconfig file.
setting() { sed -n "s/^[[:space:]]*$2[[:space:]]*=[[:space:]]*//p" "$1" | sed 's|//.*||' | tr -d ' ;\r' | tail -1; }

# The newest Signing.xcconfig with a bundle id filled in.
find_signing() {
  { mdfind -name Signing.xcconfig 2>/dev/null
    find "$HOME" -maxdepth 7 \( -path "$HOME/Library" -o -name node_modules -o -name .Trash \) -prune \
      -o -name Signing.xcconfig -print 2>/dev/null
  } | grep '/app/Config/Signing\.xcconfig$' | grep -vF "$HOME_OF_BUILD" | sort -u | while IFS= read -r file; do
    id="$(setting "$file" BUNDLE_ID)"
    [ -n "$id" ] && [ "$id" != com.example.books ] && printf '%s\t%s\n' "$(stat -f %m "$file")" "$file"
  done | sort -rn | head -1 | cut -f2-
}

# The id and name of each iPad and iPhone on a cable; with none, of each iPad
# this Mac can reach over Wi-Fi.
devices() {
  xcrun devicectl list devices --quiet --json-output "$HOME_OF_BUILD/devices.json" >/dev/null 2>&1 </dev/null
  xcrun python3 - "$HOME_OF_BUILD/devices.json" <<'PY'
import json, sys
try:
    found = json.load(open(sys.argv[1]))["result"]["devices"]
except Exception:
    found = []
cable, air = [], []
for d in found:
    hard, link = d.get("hardwareProperties", {}), d.get("connectionProperties", {})
    if hard.get("deviceType") not in ("iPad", "iPhone") or hard.get("reality", "physical") != "physical":
        continue
    if not hard.get("udid"):
        continue
    line = hard["udid"] + "\t" + d.get("deviceProperties", {}).get("name", hard["deviceType"])
    if link.get("transportType") == "wired":
        cable.append(line)
    elif link.get("transportType") and hard["deviceType"] == "iPad" \
            and link.get("tunnelState") in ("connected", "disconnected"):
        air.append(line)
print("\n".join(cable or air))
PY
}

install_on() {
  local udid="$1" name="$2"
  say "$name: building (the first time takes several minutes)"
  echo "If the Mac asks for your password for \"codesign\", type it and press Always Allow."
  # Not -quiet: the log is what explains a failure.
  xcodebuild -project Books.xcodeproj -scheme Books -configuration Debug \
    -destination "id=$udid" -destination-timeout 120 -derivedDataPath "$HOME_OF_BUILD/build" \
    -skipPackagePluginValidation -skipMacroValidation \
    -allowProvisioningUpdates -allowProvisioningDeviceRegistration \
    "DEVELOPMENT_TEAM=$TEAM" build >"$LOG" 2>&1 </dev/null || {
      grep -E "error:" "$LOG" | sort -u | head -15
      if grep -qi "developer mode" "$LOG"; then
        echo "On $name: Settings > Privacy & Security > Developer Mode, turn it on, let it restart, and run this again."
      elif grep -qiE "No Accounts?|No signing certificate|session has expired|Unable to log in" "$LOG"; then
        echo "Open Xcode > Settings > Accounts, sign in with your Apple ID, and run this again."
      fi
      echo "The whole log: $LOG"
      return 1
    }

  local app="$HOME_OF_BUILD/build/Build/Products/Debug-iphoneos/Books.app"
  local id; id="$(plutil -extract CFBundleIdentifier raw "$app/Info.plist")" || return 1

  say "$name: installing (keep it unlocked)"
  # More than once: over Wi-Fi the first try can time out while the iPad wakes up.
  local try installed=0 log="$HOME_OF_BUILD/install.log"
  for try in 1 2 3; do
    if xcrun devicectl device install app --timeout 240 --device "$udid" "$app" >"$log" 2>&1 </dev/null; then
      installed=1; break
    fi
    [ "$try" = 3 ] || { echo "The connection to $name failed. Trying again..."; sleep 5; }
  done
  [ "$installed" = 1 ] || {
    tail -15 "$log"
    echo "Plug $name into this Mac with a cable, unlock it, and run this again."
    return 1
  }
  if xcrun devicectl device process launch --device "$udid" "$id" >"$log" 2>&1 </dev/null; then
    say "$name: done, Earmark is open"
  elif grep -qiE "explicitly trusted|invalid code signature" "$log"; then
    say "$name: installed, one thing left"
    echo "On it: Settings > General > VPN & Device Management > your Apple ID > Trust. Then open Earmark."
  else
    say "$name: installed. Unlock it and open Earmark"
  fi
}

main() {
  [ "$(uname)" = Darwin ] || stop "run this on the Mac."
  export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
  mkdir -p "$HOME_OF_BUILD" || exit 1

  # The bare command line tools cannot build an app; Xcode itself can.
  case "$(xcode-select -p 2>/dev/null)" in
    *.app/*) ;;
    *) local xcode; xcode="$(ls -d /Applications/Xcode*.app 2>/dev/null | tail -1)"
       [ -n "$xcode" ] || stop "Xcode is not installed. Get it from the App Store."
       export DEVELOPER_DIR="$xcode/Contents/Developer" ;;
  esac
  if ! command -v xcodegen >/dev/null; then
    command -v brew >/dev/null || stop "XcodeGen is missing, and so is Homebrew (https://brew.sh) to get it with."
    say "Getting XcodeGen"; brew install xcodegen </dev/null || exit 1
  fi

  say "Getting the newest Earmark"
  if [ -d "$CODE/.git" ]; then
    git -C "$CODE" fetch -q --depth 1 "$REPO" "$BRANCH" && git -C "$CODE" checkout -qf --detach FETCH_HEAD
  else
    git clone -q --depth 1 --branch "$BRANCH" "$REPO" "$CODE"
  fi || stop "could not get the code. Is the Mac online?"

  local signing; signing="$(find_signing)"
  [ -n "$signing" ] || stop "no filled-in app/Config/Signing.xcconfig in your home folder. See app/README.md."
  echo "Signing as in $signing"
  cp "$signing" "$CODE/app/Config/Signing.xcconfig" || exit 1
  TEAM="$(setting "$signing" DEVELOPMENT_TEAM)"
  # Left empty when the team was picked in Xcode: the certificate names it.
  [ -n "$TEAM" ] || TEAM="$(security find-certificate -c "Apple Development" -p 2>/dev/null \
    | openssl x509 -noout -subject 2>/dev/null | sed -nE 's/.*OU ?= ?([A-Z0-9]{10}).*/\1/p')"
  [ -n "$TEAM" ] || stop "no Apple team. Fill in DEVELOPMENT_TEAM in $signing."
  cd "$CODE/app" || exit 1
  local spec=project.yml; [ -z "${EARMARK_WATCH:-}" ] || spec=project-watch.yml
  xcodegen generate --spec "$spec" >"$LOG" 2>&1 </dev/null || { cat "$LOG"; stop "could not make the Xcode project."; }

  local list tries=0; list="$(devices)"
  [ -n "$list" ] || say "Plug the iPad into this Mac and unlock it (tap Trust if it asks). Waiting..."
  while [ -z "$list" ]; do
    tries=$((tries + 1)); [ "$tries" -le 60 ] || stop "no iPad or iPhone found. Try another cable, and tap Trust on it."
    sleep 5; list="$(devices)"
  done

  local failed=0 udid name
  while IFS="$(printf '\t')" read -r udid name; do
    install_on "$udid" "$name" || { failed=1; say "$name: DID NOT INSTALL"; }
  done <<EOF
$list
EOF
  exit "$failed"
}

# Called last, so that a half-downloaded script does nothing.
main
