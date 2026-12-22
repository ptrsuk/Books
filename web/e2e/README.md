# Browser tests

These drive the built web reader in real browsers against a real Earmark
server: sign-in, the library and collections, reading an EPUB (contents,
typography, highlights, search), a PDF (pages, search), both kinds of
audiobook, and opening a downloaded book with the network off.

They run in Chromium, Firefox and WebKit (the engine behind Safari), and at
phone and tablet sizes. WebKit on Linux is close to Safari but not the same,
so a pass here does not replace a look on a real iPhone, iPad or Mac. Two
things in particular are not covered: text size on iPhone and iPad (Readium
sizes it by a rule only real iOS obeys), and reading with the device itself
offline (the test makes the server unreachable instead).

## Running them

```sh
(cd ../server && cargo build)        # the server the tests start
npx playwright install chromium firefox webkit
npx vite build
npm run e2e                           # every browser
npm run e2e -- --project=webkit       # one of them
```

`npm run e2e` first writes a small library to `e2e/.tmp/library`
(`make-library.mjs`: an EPUB, a PDF and two audiobooks, all generated, which
needs `ffmpeg`), then starts the server on port 8097 with a fresh account and
runs the tests. Set `BOOKS_SERVER_BIN` to use a server binary from elsewhere,
`PDFIUM_LIB_PATH` as for the server, and `E2E_PORT` to move the port.

Each browser set-up signs in to its own account, so none sees the reading
positions or highlights another left. They share one server, so the tests run
one at a time. When a test fails, what was on screen and what the page logged
are printed in the output.

## Accessibility

`a11y.e2e.ts` runs every screen through axe (WCAG 2.1 A and AA) in the light
and the dark look and in each of the reader's page colours, and walks one
path with the keyboard alone. A new screen or panel belongs in that file.
