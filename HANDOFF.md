# Handoff

> **29 December 2026: the project is now called Burrow** (before: Earmark, and
> Books before that). The repository, the Docker image and container
> `books-server`, the app's identifiers and names inside the code keep their old
> names. Below, "Earmark" means Burrow.

Written 19 Dec 2026 so work can carry on from a fresh start with no access
to the earlier conversation. Everything below was checked against the files
and GitHub on that date unless it is marked **(unsure)**. State is as of
`main` at `9f073f6` (PR 120, 17 Dec 2026), except where a later date is
given.

**22 Dec 2026: Books became Earmark**, with a new logo and look, EPUBs and
PDFs in real pages, contents made from headings, bookmarks that stay with
their words, and one Read and Listen switch. The name is changed wherever
people see it. Kept as Books on purpose, so nothing installed breaks: the
repository, the Docker image, Swift module and bundle names, `books://`
links, `books.*` storage keys, `BOOKS_*` settings, and the `Books` device
name KOReader sync uses. The name had only a light web search, not a
trademark check. What to know before changing any of it:

- Pages are counted from text (1500 characters each) so they agree on all
  devices: `web/src/reader/epub/pages.ts` and `PageMap` in
  `BooksCore/BookText.swift`. Offsets are counted as in
  `tools/align/align.py`, in TypeScript (`sentence.ts`) and Swift
  (`ChapterText`). Change one, change all.
- `locations.textOffset` in a locator holds that offset (`docs/api.md`).
- `app/BooksKit/Sources/BooksUI/Scripts/inpage.js` is generated from the web
  reader's code by `node web/scripts/make-inpage.mjs`; a web unit test fails
  if it is stale.
- Heading rules: `web/src/reader/headings.ts` and `BooksCore/Headings.swift`.
- The switch: `web/src/align/estimate.ts`; `BooksCore/Alignment.swift` and
  `BooksUI/Switching.swift`. Reading along: `follow` and `keepUp` in
  `BooksUI/ReaderModel.swift`.
- Linking a book and its audiobook: `server/src/pairs.rs` (suggestions and
  refusals), `web/src/library/Pairs.tsx`, `BooksUI/Pairing.swift`. Always
  merge the audiobook into the ebook's work.
- Reading pace: `web/src/reader/pace.ts` and `BooksCore/Pace.swift` follow
  the same rule; change both.
- The app's paged PDFs do not use PDFKit's page view controller: people
  report that page overlays (the ink) misbehave under it.
- With no Mac to hand: the App workflow takes a `selftest` option
  (`gh workflow run app.yml --ref <branch> -f selftest=true`) that runs the
  app on a Mac and in iPhone and iPad simulators against a real server with
  the sample library and keeps its pictures. The parts of `BooksCore` with no Apple frameworks also build in
  the `swift:6.2` Docker image.

## 1. Goal, and what counts as done

A self-hosted ebook and audiobook reader whose apps feel native and polished,
with reading and listening position, highlights, notes and bookmarks synced
across devices, and full offline use.

- **Server**: Rust, one Docker image, runs on any Docker host (the owner runs
  it as an Unraid Docker app). Owns the library, accounts and sync.
- **Apple app**: SwiftUI for iPhone and iPad first, Mac second (Mac
  Catalyst), using the Readium Swift toolkit. Installed by building and
  signing it yourself (no App Store, no paid developer account).
- **Web reader**: TypeScript/React, served by the server, covers every other
  platform (Android, Windows, Linux have no native app on purpose).
- Formats: EPUB (main), PDF, audiobooks in M4B, MP3, M4A, FLAC, Opus.

**Done for 0.1.0** (see `CHANGELOG.md` and `docs/releasing.md`): the owner
uses it end to end on his own server and iPhone/iPad (sign in, download a
book and an audiobook, read and listen offline, position syncs between the
app and the web reader). Then tag `v0.1.0`; the owner said that tag needs no
further sign-off once it works end to end. Not yet reached: the end-to-end
run on his real server has not been confirmed (see section 3).

## 2. What works now, and how it was verified

- **Server** (`server/`): scanning, metadata and covers, downloads with
  range requests, accounts and device tokens, sync (positions, highlights,
  notes, bookmarks, collections, PDF ink), shelves and book states, series,
  search, uploads, metadata edit/merge, remove from library (moved to
  `.removed/`, never deleted), reading stats, OPDS, KOReader sync, optional
  OIDC, optional Audiobookshelf-compatible progress API, backups and restore,
  `/api/ready` health check. Verified by `cargo test` (unit, integration,
  seeded stress tests in `tests/stress.rs`) and the GitHub "Server"
  workflow: last run on `main` green at `d5c0be6` (PR 114, 17 Dec). Later
  merges (PRs 117, 120) changed only the app, so the published `edge` image
  matches the server code on `main`.
- **Web reader** (`web/`): library, EPUB reader with typography controls,
  PDF viewer with thumbnails/two-page/search, audiobook player (chapters,
  speed, sleep timer, bookmarks), highlights and notes, offline downloads,
  read/listen switching, stats, admin bits. Verified by Vitest unit tests,
  Playwright tests in `web/e2e/` in Chromium, Firefox and WebKit (the
  "Web" workflow, runs on pull requests), and `e2e/` which runs the real
  server, the browser, a fake phone client and KOReader's protocol together
  (the "End to end" workflow). Last green on PR 114's branch, 17 Dec.
- **Apple app** (`app/`): home, library with search, EPUB reader, PDF
  viewer, audiobook player (speed, sleep timer, skip silence, bookmarks,
  rewind after a pause), downloads and offline use, sync, highlights and
  notes, collections, shelves, ratings, Apple Pencil on PDF pages,
  read/listen switching, import from Files/share sheet, edit details and
  merge, remove from library, several windows on iPad/Mac, CarPlay screen
  (needs an Apple entitlement, see `app/README.md`). Verified by
  `swift test` in `app/BooksKit` (43 tests passing on 17 Dec, reported by
  the session that ran them on the Mac), `app/scripts/selftest.sh` (the app
  drives itself against a server), simulator runs, and a build installed on
  the owner's iPad on 17 Dec from `main` at PR 120.
- **Aligner** (`tools/align/`): lines up EPUBs, and PDFs page by
  page (`pdf.py`), with their audiobooks; built into the server's image, started by
  `server/src/aligner.rs` while there is a pair to line up; also a separate
  image for another computer (the owner wants **one container**). Transcribes an
  audiobook (Whisper via sherpa-onnx, CPU) and maps it onto the book. Under
  half of the narration found: a different version (`differs_from`), which the
  apps say and do not keep in step (the owner's rule: no guessing). Unit
  tests in the "Tools" workflow.

## 3. In progress, broken or untested

- **Not confirmed on real hardware (unsure)**: the owner's own Unraid server
  pulling the private image and the iPad app connecting to it. The last
  request (17 Dec) asked him to try the server address from the iPad; no
  answer was recorded.
- From `CHANGELOG.md` "Not yet tried outside our own tests": OIDC against a
  real provider, OPDS/KOReader on a physical e-reader, the Open Library
  lookup live, the aligner as a container on a NAS. `docs/alignment.md`:
  alignment of a full many-hour audiobook not yet tried. `docs/tonight.md`:
  the first-evening steps not yet run on a real Unraid server.
- Web reader on real iPhone/iPad Safari (text size, offline over HTTPS,
  huge single-file audiobooks kept offline) has not been checked by the
  owner **(unsure)**.
- Known flaky test: in hosted Firefox/Safari, the first "Forward 30 seconds"
  press after opening an audiobook sometimes does not hold (a synced place
  arrives just after it). The test presses again; a fix was tried and
  dropped (PR 118, closed). Cause not proven.
- The sideloaded app build expires after 7 days and must be rebuilt and
  reinstalled from a Mac.
- No release tagged yet (`git tag` is empty); `server/Cargo.toml` is
  `0.1.0`.

## 4. Next steps, in priority order

1. Get the owner's real setup working end to end: server image on his NAS
   (`docs/install-unraid.md`; while Actions images lag, "Building the image
   on the Unraid server" with `scripts/build-image.sh`), iPad and iPhone
   sign in, download, offline read and listen, sync to the web reader.
   Fix whatever that shows.
2. Tag `v0.1.0` following `docs/releasing.md` once step 1 works (update the
   CHANGELOG section first).
3. Read/listen alignment with a real ebook + audiobook pair the owner
   provides (he offered one).
4. Bug hunting and polish in the app, mainly iPhone/iPad, and the "Liquid
   Glass" look outside the reader.
5. Web reader checks on real iOS Safari over HTTPS (`docs/https.md`).

## 5. Build, run and test

Required tools (versions from the workflows and Dockerfile):

| Tool | Version | For |
| --- | --- | --- |
| Rust | 1.97.0 (CI pin) | server |
| Node.js | 22 | web reader, `e2e/` |
| Docker | any; `buildx` optional | image (`scripts/build-image.sh` works without BuildKit) |
| PDFium | pdfium-binaries `chromium/8206` | PDF covers/outlines and PDF tests (`PDFIUM_LIB_PATH`) |
| ffprobe | optional | chapters in containers the server does not parse |
| Xcode | 26 or later, on a Mac | app |
| XcodeGen | any recent (`brew install xcodegen`) | generates `Books.xcodeproj` |
| Python | 3 | `tools/` (aligner, sample libraries) |

Commands:

```sh
# Everything the Linux CI runs, locally (stops at first failure)
scripts/check.sh            # or: server | web | together

# Server
cd server
cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test
LIBRARY_DIRS=/path/to/books CONFIG_DIR=./data ADMIN_USER=me \
  ADMIN_PASSWORD='a long password' WEB_DIR=../web/dist cargo run   # :8080

# PDFium for tests on Linux
mkdir -p /tmp/pdfium && curl -fsSL \
  https://github.com/bblanchon/pdfium-binaries/releases/download/chromium%2F8206/pdfium-linux-x64.tgz \
  | tar -xz -C /tmp/pdfium
export PDFIUM_LIB_PATH=/tmp/pdfium/lib/libpdfium.so

# Web reader
cd web && npm ci && npm run typecheck && npm test && npm run build
npm run dev                 # :5173, forwards /api to localhost:8080
npm run e2e                 # Playwright in three engines

# Server + browser + clients together
(cd server && cargo build) && (cd web && npm ci && npx vite build)
cd e2e && npm ci && npx playwright install chromium && npm test

# Docker
docker compose up -d        # edit the two folders in docker-compose.yml first
scripts/build-image.sh      # build the image on the machine that runs it

# Apple app (on a Mac)
cd app
cp Config/Signing.xcconfig.template Config/Signing.xcconfig   # fill in; git-ignored
xcodegen generate && open Books.xcodeproj
cd BooksKit && swift test
BOOKS_TEST_SERVER=http://localhost:8080 BOOKS_TEST_USER=me \
  BOOKS_TEST_PASSWORD=... app/scripts/selftest.sh

# Aligner
cd tools/align && python3 -m unittest test_align
```

More detail: `server/README.md`, `web/README.md`, `e2e/README.md`,
`app/README.md`, `docs/`.

CI (`.github/workflows/`): Server (tests; Docker `edge` image to
`ghcr.io/ptrsuk/books-server` on `main`), Web and End to end (pull requests
only), Tools, Release (on `v*` tags), App (macOS, **manual only**: do not
run it automatically, it burned the free minutes once).

## 6. Key decisions and why; approaches that failed

- **Own backend, not Audiobookshelf.** ABS was used as a reference only:
  its limits (ebook annotations, linking an ebook to its audiobook) would
  have capped the features wanted. An optional ABS-compatible progress API
  keeps third-party tools working.
- **Rust for the server** (owner's choice over Go). Axum + SQLite via sqlx,
  one binary. The merge rule is one function (`sync::decide`) with shared
  test vectors in `shared/sync-vectors.json` that the web and app also run.
- **Native SwiftUI for Apple, web reader for the rest**, because the native
  Apple look cannot be faked well by cross-platform toolkits. Readium on
  both (Swift toolkit and TS toolkit) so EPUB positions match across
  clients.
- **Nothing tied to one deployment.** Tailscale, Unraid and the owner's
  signing are just one setup; the server has real accounts and works on any
  network or behind a reverse proxy.
- **Licence: PolyForm Noncommercial 1.0.0** (any use except commercial
  for-profit; source-available).
- **Files are never changed or deleted** by the server; "remove" moves to
  `.removed/`.
- Failed or dropped:
  - A home-screen widget was built and then removed (PR 111) because the
    owner said no widgets. The CHANGELOG was corrected on 19 Dec; a few
    code comments (`app/scripts/selftest.sh`, `AppModel.swift`,
    `SelfTest.swift`) still mention widgets.
  - Running the macOS App workflow on every change used up the private
    repo's Actions minutes (15 Dec). It is now manual only. The repo was
    made public on 16 Dec so Linux Actions are free.
  - Docker `buildx` is missing on Unraid, so `scripts/build-image.sh` uses
    plain `docker run`. Unraid "force update" pulls the old published image;
    use Edit > Apply after a local build.
  - PR 118 (a fix for the flaky first skip in Firefox/Safari) did not help
    and was closed.
  - The ghcr package is private, so Unraid installs need a `read:packages`
    token (`docs/install-unraid.md`).

## 7. Branches and uncommitted work

- `main` is the only branch that matters. No pull requests are open.
- The Earmark work was done on branch `earmark`.
- About 80 other branches exist on GitHub. All were checked on 19 Dec: each
  is either merged (most by squash, so git still shows them "ahead") or
  belongs to a closed PR (118, 119) whose change is not wanted. Nothing
  unmerged needs rescuing. They were left in place, not deleted.
- This file was added on branch `claude/project-thread-iwy7za`.
- Local checkouts on the owner's own machines were not all inspectable from
  here; check `git status` in any local clone before relying on it
  **(unsure)**.

## 8. Owner's preferences and standing instructions

- Experienced with Linux, Docker, networking and backends; new to iOS.
  Explain Apple-side steps plainly.
- Priority: iPhone/iPad, then Mac, then web.
- Wants a modern Apple "Liquid Glass" UI outside the reader, a Kindle-like
  reader, and lots of typography and customisation.
- Sideloads with no paid Apple developer account; builds expire in 7 days.
- Work autonomously: keep building and testing the next thing when a task
  finishes; do not stop to wait for him. Merge your own pull requests once
  checks are green; do not ask him to merge. Never force push; do not
  delete anything.
- Spend no money (no paid runners, minutes or services). macOS App
  workflow stays manual-only.
- No long "weeks" estimates. Short, frequent progress updates in plain
  words; no bare emoji replies. Step-by-step instructions for him go where
  he will see them directly, one step per line.
- Features: **yes** to uploads (on by default), import in the apps, editing
  metadata and merging, audio extras (sleep timer, speed, skip silence,
  CarPlay), series view. **No** to widgets, backup/export features in the
  apps, and email/inbox import. Kindle extras (dictionary, X-Ray): not now.
- OK to download public-domain test books (Standard Ebooks, LibriVox,
  Project Gutenberg). Never commit copyrighted books; test fixtures are
  synthetic.
- Username/password auth is enough for now.
- Keep the repository free of personal details: no local paths, device
  names, emails, home network or Tailscale addresses, or Apple team id.
  `app/Config/Signing.xcconfig` is git-ignored for that reason.
