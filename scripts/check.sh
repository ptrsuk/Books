#!/bin/sh
# Run on your own machine what the Linux checks run on GitHub, so a change
# can be trusted when the hosted checks are not available (or before using
# their minutes). Stops at the first failure.
#
#   scripts/check.sh            everything below
#   scripts/check.sh server     format, lint and tests of the server
#   scripts/check.sh web        type check, unit tests and build of the web reader
#   scripts/check.sh together   the server and the web reader in a browser (e2e/)
#
# Needs Rust, Node 22 and, for "together", Playwright's Chromium
# (`npx playwright install chromium` in e2e/). PDF tests need PDFium: set
# PDFIUM_LIB_PATH to libpdfium.so (see .github/workflows/server.yml for where
# the checks get it). The web reader's own browser tests in three engines are
# `npm run e2e` in web/ and are not run here.
set -eu
root="$(cd "$(dirname "$0")/.." && pwd)"
what="${1:-all}"

say() { printf '\n== %s\n' "$1"; }

server() {
    cd "$root/server"
    say "server: format"; cargo fmt --check
    say "server: lint"; cargo clippy --locked --all-targets -- -D warnings
    say "server: tests"; cargo test --locked
}

web() {
    cd "$root/web"
    say "web reader: install"; npm ci
    say "web reader: type check"; npm run typecheck
    say "web reader: tests"; npm test
    say "web reader: build"; npx vite build
}

together() {
    cd "$root/server"
    say "together: build the server"; cargo build --locked
    # Always rebuilt: an old build of the web reader fails tests written for
    # the new one.
    cd "$root/web"
    say "together: build the web reader"; npm ci; npx vite build
    cd "$root/e2e"
    say "together: install"; npm ci
    say "together: run"; npm test -- --trace off
}

case "$what" in
    server) server ;;
    web) web ;;
    together) together ;;
    all) server; web; together ;;
    *) echo "usage: scripts/check.sh [server|web|together]" >&2; exit 2 ;;
esac
say "all passed"
