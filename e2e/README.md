# End-to-end tests

These start the real server on a fresh library, open the built web reader in
a real browser, and act as two more clients of the same account: "a phone"
speaking the sync API and "an e-reader" speaking KOReader's protocol. Each
step checks that what one client did is what the others see.

The story in `tests/clients.spec.ts`, in order:

1. First run: the browser creates the administrator and shows the library.
2. Pages turned in the browser reach the phone.
3. A place reached on the phone is offered in the open book ("Jump to 70%?").
4. A highlight made on the phone shows in the browser; deleting it there
   reaches the phone.
5. An e-reader downloads the book through OPDS, signs in the KOReader way,
   is told where the browser is, then sends its own place, which the phone
   and the browser both get.
6. A PDF opens at the page the phone left, and the browser's page goes back.
7. An audiobook opens where the phone stopped listening.
8. The library's "Continue" row shows all three.

## Run

```sh
(cd server && cargo build)
(cd web && npm ci && npx vite build)
cd e2e
npm ci
npx playwright install chromium   # once
npm test
```

`BOOKS_SERVER_BIN` and `BOOKS_WEB_DIR` point at another server binary or web
build. The server's log of the last run is `.run/server.log`; a failed step
leaves a screenshot and a trace in `test-results/`
(`npx playwright show-trace <trace.zip>`).

## What is here

| Path | What |
| --- | --- |
| `lib/start.ts` | Writes the library, starts the server on a free port with OPDS and KOReader sync on, waits for it |
| `lib/library.ts` | Makes the EPUB (five chapters, each paragraph with a sentence found nowhere else) and the PDF; KOReader's file digest |
| `lib/api.ts` | The phone and the e-reader |
| `fixtures/audiobook.m4b` | Ninety seconds of a tone in three chapters (made with ffmpeg) |

## What it does not cover

The Apple app, sound actually playing, making a highlight by selecting text
with the mouse, and browsers other than Chromium.
