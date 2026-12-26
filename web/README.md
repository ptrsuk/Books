# Earmark web reader

The browser client for the Earmark server: library, EPUB reader, PDF viewer and
audiobook player, with reading and listening position synced to the server.
TypeScript and React, built with Vite. EPUBs are rendered by the
[Readium TS Toolkit](https://github.com/readium/ts-toolkit), the same engine
family as the iPhone app, so a position saved on one opens at the same place
on the other. PDFs are rendered by [PDF.js](https://mozilla.github.io/pdf.js/).

The built app is a folder of static files. The server's Docker image includes
it and serves it at the server's own address; nothing else needs to run.

## Develop

```sh
npm ci
npm run dev        # http://localhost:5173, API calls forwarded to an Earmark server
```

The dev server forwards `/api` to `http://localhost:8080`. Point it at another
server with `BOOKS_SERVER=http://nas.local:8080 npm run dev`.

```sh
npm run typecheck
npm test           # unit tests (Vitest)
npm run build      # type check, then build into dist/
```

To try a build the way it is deployed, run the server with
`WEB_DIR=../web/dist` (see [server/README.md](../server/README.md)).

## Layout

| Path | What |
| --- | --- |
| `src/api/` | The HTTP client and the shapes of the server's JSON |
| `src/session.ts` | The signed-in server, user and device token |
| `src/sync/` | Offline-first position sync: queue, push, pull, WebSocket nudges, the merge rule |
| `src/library/` | Library grid, search, the sheet for one title |
| `src/reader/epub/` | Opening an EPUB in the browser and handing it to Readium |
| `src/reader/pdf/` | The PDF viewer |
| `src/reader/prefs.ts`, `SettingsPanel.tsx` | Themes and typography settings |
| `src/player/` | The audiobook player, which keeps playing while you browse |
| `src/settings/` | Account, devices, appearance, library scan |

## How it works

- **Signing in.** The app first asks the address it was loaded from whether an
  Earmark server lives there, and only asks for an address if not. Sign-in
  returns a device token, kept in the browser's local storage and sent as a
  bearer token. On a fresh server the same screen creates the administrator.
- **EPUB.** The file is downloaded once and unpacked in the page. The package
  document becomes a Readium Web Publication Manifest, and each chapter is
  given to Readium's navigator with its images, stylesheets and fonts already
  swapped for blob URLs. Nothing needs a service worker, so it works over
  plain HTTP on a home network. Positions follow Readium's rule (one per 1024
  bytes of each chapter as stored in the archive) so they match the apps.
- **PDF.** PDF.js fetches the file in ranges, so the first pages show before a
  large file has arrived. Pages near the screen are drawn; the rest are blank
  boxes of the right size.
- **Audio.** One `<audio>` element plays the tracks in order from the server,
  which supports range requests for seeking. `<audio>` and `<img>` cannot send
  an `Authorization` header, so their URLs carry the token as `access_token`.
- **Sync.** Every position change is saved in local storage and queued, then
  pushed; changes from other devices are pulled when the WebSocket says so,
  on returning to the tab and on coming back online. Conflicts are settled by
  the rule in `shared/sync-vectors.json`, which `src/sync/merge.test.ts` runs.
  If another device moves the book you have open, you are asked before the
  page moves.

- **Pages.** A page number is a count of the book's own text, one page per
  1500 characters, so it is the same on every screen and in the app
  (`src/reader/epub/pages.ts`). Offsets into a chapter are counted as the
  aligner counts them (`src/reader/epub/sentence.ts`). A saved place and a
  bookmark carry that offset, so they open at the same words at any size.
  PDFs turn a page at a time too, or scroll.
- **Headings.** `src/reader/headings.ts` tells headings from text by size,
  weight, wording and what repeats on every page. They are kept with the text
  that follows, chapters begin on a fresh page (`src/reader/pagebreaks.ts`),
  and a book or PDF without a contents list gets one made from them.
- **The app's copy.** The iPhone, iPad and Mac app runs the same rules inside
  its EPUB pages. After changing `inpage.ts`, `headings.ts`, `pagebreaks.ts`,
  `footnote.ts` or `epub/sentence.ts`, run `node scripts/make-inpage.mjs`; a unit test fails
  if the app's copy is out of date.
- **Read and Listen.** One switch in both the reader and the player. With an
  alignment map it goes to the same sentence. Without one it matches chapters
  by name and goes to the same share of the chapter
  (`src/align/estimate.ts`), and says that the place is a guess.
- **Linking.** `src/library/Pairs.tsx` asks administrators about likely pairs
  on the library page, and links and unlinks any two on a book's sheet.
- **"What did I miss?"** The player opens the book at what was said some
  minutes ago and washes it with colour (`heardBetween` in `align/map.ts`,
  `reader/wash.ts`).
- **Time left** comes from `reader/pace.ts`: characters read per second on
  this device, starting from 250 words a minute.
- **Highlights, notes and bookmarks.** Selecting text in an EPUB offers five
  colours, a note and copy; tapping a highlight changes or deletes it. Both
  readers have a bookmark button, and the contents drawer lists bookmarks and
  highlights. They are stored and synced like positions, and drawn with
  Readium's decorations, found again by their quoted text
  (`src/reader/annotations.ts`, conventions in `docs/api.md`).

- **Search inside an EPUB.** The search button (or Ctrl/Cmd+F) reads each
  chapter's text from the copy of the book already in memory, so it needs
  nothing from the server. A result is a quote locator like a highlight's,
  which is how the page finds and outlines it (`src/reader/epub/search.ts`).

- **Search inside a PDF.** The same panel reads each page's words with
  PDF.js and outlines the result on its page. Scanned pages with no text
  have nothing to find (`src/reader/pdf/search.ts`).

- **Changing marks.** A highlight's colour and note are changed from its bar
  in the book or from the Highlights and notes screen; deleting one offers
  Undo for eight seconds (`deleteAnnotation` in `src/reader/annotations.ts`).
  A drag cannot leave the page it started on, so the selection bar has
  "Continue onto the next page": it turns the page and stretches the
  selection to the foot of the new one (`src/reader/epub/caret.ts`). A
  highlight cannot run from one chapter into the next.
- **Another device moved.** `src/sync/offers.ts` decides when to ask "Jump
  to 70%?": once per move while an offer is up (its button goes to the
  newest place), not again for fifteen minutes from a device that was told
  "Stay here", and only when the page is in sight.

- **Awkward EPUBs.** A right-to-left book turns leftwards: arrows, edge taps
  and the bottom bar follow the page. A book in vertical lines is shown by
  Readium as one sideways strip per chapter; the reader moves it a screenful
  at a time and only then changes chapter (`src/reader/epub/direction.ts`).
  Reflowable chapters that carry styles get a few rules after their own, so
  that a fixed height, `overflow: hidden` or pixel widths cannot cut text off
  (`src/reader/epub/repair.ts`); chapters with no styles are left untouched,
  because Readium gives its default look only to those. `e2e/edge-books.mjs`
  makes one book of each kind for `e2e/edge.e2e.ts`.

- **PDF pages.** Zoom is fit width, fit page or a percentage; pages sit two
  side by side on a wide screen (the first one alone, so facing pages stay
  facing), or always or never if asked (`src/reader/pdf/layout.ts`). The
  contents drawer has a Pages tab of small pictures, drawn as they scroll
  into view.

- **Highlights in PDFs.** Selected text on a page is stored as the page, the
  words and boxes given as fractions of the page, so any app can draw them at
  any zoom (`src/reader/pdf/locator.ts`). They are drawn as bars between the
  page image and its selectable text.

- **Offline.** A book, PDF or audiobook can be downloaded from its page in
  the library. The files are kept in IndexedDB (`src/offline/store.ts`),
  which also works over plain HTTP, and the readers and player open a kept
  copy before asking the server. Positions and highlights made offline are
  queued and sent when the server is back. Signing out removes the downloads.
  The app itself is kept by a small service worker (`public/sw.js`), so it
  opens with no connection; browsers only allow that on HTTPS or localhost.
  On a plain-HTTP address the downloads still save a slow or metered link,
  but the page needs the server to load.

- **Collections.** Shelves the user makes, shown as chips above the library
  and on each title's page. They are synced by the same engine as positions;
  a change sends the whole shelf (`src/library/Shelves.tsx`).

- **Fonts.** Literata, Atkinson Hyperlegible and OpenDyslexic ship with the
  app (`src/reader/fonts.ts`, licences in `THIRD-PARTY-FONTS.md`); the other
  choices are stacks of fonts that come with the device. A book's pages only
  accept fonts from blob addresses, so a bundled font is fetched by the app
  and handed to the page as a blob when it is chosen.

- **Reading and listening.** When the server holds an alignment map for a
  book and its audiobook (`docs/alignment.md`), the reader shows "Listen from
  here" and the player "Read from here". The map is fetched once and looked
  up in the page (`src/align/`), by the same rule as the server's
  `position` lookup. Where one form has no counterpart, such as front matter
  or credits, it says so and stays put.

- **Kept copies stay current.** When the library loads, each kept edition's
  `file_hash` is compared with the server's; one that differs is fetched
  again beside the old copy and swapped in whole, so a failed refresh loses
  nothing (`OfflineStore.refresh`). Files are always fetched past the
  browser's own cache, which would otherwise hand back the old file.

- **Handwriting.** Drawing is for the Pencil on an iPad; the web reader
  shows it. Pulls say which PDF pages carry a drawing, and the page shows
  the PNG picture the iPad sent with it (`/ink/{page}/preview`), since a
  browser cannot read PencilKit. It needs the server: nothing of it is kept
  for offline.

- **Reading stats.** Time is counted as sessions (`src/stats/clock.ts`, the
  rules in `docs/api.md` under "Session"): while a book is open, on show and
  touched within the last three minutes, and while an audiobook plays. A
  session is queued with everything else that syncs, about once a minute
  and when it ends, so time read offline arrives later. The stats screen
  (`src/stats/Stats.tsx`) asks the server for the figures, so it needs the
  server; a server older than reading stats simply ignores the sessions.

- **Installing.** `public/manifest.webmanifest` and the icons in
  `public/icons/` (drawn from `icon.svg` by `scripts/make-icons.mjs`) let
  the reader be put on a home screen or in a dock, where it opens in its own
  window. Settings offers the browser's install prompt where there is one
  and says how elsewhere (`src/settings/install.ts`). Browsers only install
  from HTTPS or localhost.

- **Keyboard.** Each screen handles its own keys; `src/ui/shortcuts.tsx`
  holds the list that "?" shows. A key pressed with the cursor in an EPUB
  page happens in that chapter's frame, so the EPUB reader listens there
  too.

- **Reading lists and ratings.** What the reader says of a book (want to
  read, finished, given up, a rating) is a state row per work, synced like
  everything else. Which list a book is on comes from that row and the
  positions together, by the server's rule (`src/library/standing.ts`,
  `docs/api.md` "Which shelf a book is on"), worked out here so it is right
  offline. The server's `/api/home` and `/api/search` are not used: the
  whole library is already in the page.

- **Highlights and notes.** `#/notes` (`src/notes/`) lists every highlight,
  note and bookmark in every book, from the annotations the sync engine
  already keeps, so it asks the server nothing and works offline. It is for
  looking and finding: changes are made in the book. Picking a mark hands it
  to the reader (`openAt` / `takeTarget`), which opens the book there.

- **Ready-made styles.** The display panel's "Style" row has the same four
  presets as the iPhone and iPad app (`PRESETS` in `src/reader/prefs.ts`,
  figures from `app/BooksKit/Sources/BooksCore/ReaderSettings.swift`) and
  "Mine", the reader's own saved style. A preset sets the text and leaves
  the theme, pages or scroll and columns alone. As in the app, display
  settings are kept on the device and are not synced.

- **What loads when.** The first load is React, the library and the sync
  engine. The readers, PDF.js, the player's screen, Settings, stats,
  highlights, the import sheet and the details editor are separate files
  fetched on first use (`lazy` in `src/App.tsx` and `src/library/`); the
  service worker keeps them all, so they open offline.

- **On a real phone, on a home network.** Things a laptop test never meets
  (`src/offline/space.ts`, `e2e/device.e2e.ts`):
  - Plain HTTP on anything but localhost has no service worker, so no
    installed app and no opening with the server out of reach; downloads
    (IndexedDB) still work while the page is open. Settings and a note after
    the first download say so and point to HTTPS.
  - Safari deletes a site's storage after seven days without a visit unless
    it is on the Home Screen or Dock; Settings warns. A kept book whose file
    has gone is dropped from the list and opens from the server.
  - Every request gives up after 20 seconds (10 at sign-in, longer for the
    library list). A download that goes 30 seconds without a byte, or is cut
    off, carries on from where it stopped with a `Range` request, up to four
    times, and only if the file is unchanged (`If-Range`).
  - A download is checked against the browser's storage estimate before it
    starts, and "full" is said in words.
  - A file over 16 MB is downloaded and stored in 4 MB pieces
    (`fetchInPieces` in `offline/store.ts`), so an audiobook in one file can
    be bigger than the phone's free memory. To play it, the service worker
    answers the player's range requests from the pieces (`kept/` in
    `public/sw.js`); on plain HTTP, where there is no service worker, the
    pieces are joined into a Blob, which the browser may still hold in
    memory. A book or PDF kept in pieces is joined for the reader, which
    needs it whole. `e2e/pieces.e2e.ts` makes the pieces tiny
    (`books.offline.pieceBytes` in localStorage, for tests only).
  - The player looks up the next file 45 seconds before the current one
    ends, so the change is immediate: a locked phone stops a page that goes
    quiet. Lock-screen controls and artwork come from the Media Session API.
  - Uploading asks for a screen wake lock (HTTPS only), says to keep the
    page open, and offers what was not sent again.

- **When something breaks.** Every screen sits in `Screen`
  (`src/ui/Screen.tsx`): a fault in one shows a message there with a way on,
  not a blank page, and the small player, toasts and shortcut list simply go
  away if they are what broke. A promise that fails with nobody waiting is
  logged from `src/main.tsx`. The browser tests fail if the page throws or
  leaves a rejection unhandled, even when the test's own steps pass
  (`e2e/helpers.ts`).

- **Help.** `#/help/https` shows `docs/https.md` inside the reader
  (`src/help/`), read by a small Markdown reader of our own, so the guide
  is one file and can be read without access to the repository. The Docker
  build copies that one file in beside `web/` (`server/Dockerfile`,
  `.dockerignore`).

**Sync when things go wrong.** `src/sync/engine.ts` holds four rules beyond
last-write-wins, each with a case in `src/sync/engine.edge.test.ts`:

- *A device whose date is more than a day ahead.* The server refuses its rows
  (`clock_too_far_ahead`). They stay queued, the reader says once that the
  device's date looks wrong, and when the clock is right again they are dated
  now and sent (`e2e/sync.e2e.ts` does this against the real server).
- *A server restored from a backup, or set up afresh.* The server names its
  run of sequence numbers (`history` in a pull and in the socket's hello) and
  a restore renews the name; an older server shows it only by a `seq` that
  goes backwards. Either way the browser reads from the start again and
  offers every row it holds, deletions included; the usual merge decides
  (docs/api.md, "After a restore").
- *Two tabs.* Both write the same saved copy; a `storage` event merges the
  other tab's copy row by row instead of letting the last writer win.
- *More than 2000 unsent changes.* They go in batches until the queue stops
  shrinking.

**Older browsers.** PDF.js is loaded in its "legacy" build through
`src/reader/pdf/worker.ts`, with `older.ts` first in both the page and the
worker: the plain build needs `Promise.try`, `Map.getOrInsert` and
`Promise.withResolvers`, which a Safari or Firefox a year or two old lacks.
`e2e/oldbrowser.e2e.ts` opens a PDF with those taken away from the page. What
then sets the oldest browser that works is the stylesheets (`color-mix`:
Safari 16.2; `:has`: Firefox 121); nothing older was tried.

**First run and lining up.** `src/library/FirstRun.tsx`: a library with no
books says where books come from (administrators get Add books and a scan of
the library folder; others are told who adds them), and an account with no
place, list or rating on any device gets a short welcome until it is
dismissed (`books.welcomed.<account>` in localStorage; it waits for the first
pull, `SyncEngine.known`, so a returning reader on a new browser does not see
it). No heading there may contain the word "Library" (see the tests' rule).
`src/settings/Align.tsx` is the administrators' "Read and listen" card: every
EPUB with an audiobook of the same title, whether a map exists
(`aligned_with`), the newest job for the pair from `/api/alignments/jobs`,
and buttons to queue, retry and cancel. The server does not know whether an
aligner is running, only when one last asked for work (`aligner_seen_at`), so
`settings/alignment.ts` infers it from that: the aligner asks every 30
seconds.

**Audiobook bookmarks and going back after a pause.** A bookmark in the
player (button or B) is an annotation of kind `bookmark` whose locator is the
audio locator plus the chapter's `title`; they are listed above the chapters
and on `#/notes`. `rewindFor` in `player/player.ts`: playing again after a
rest of 1 minute goes back 5 seconds, 10 minutes 15, an hour 30, never past
the chapter's start, and not after a place was chosen by hand. The rest is
measured from the pause, or from when the saved place was written when the
book is opened. It can be turned off under the speed button.

## Not here yet

The server's home shelves and search endpoints are not used (the whole
library is in the page).

## Adding books

An administrator sees a + button in the library, and can also drop files or a
folder anywhere on it. Files go to the server's library folder through
`POST /api/library/upload`, which the server only allows with
`UPLOADS_ENABLED=true`; when that is off the sheet says so. Loose books get a
folder each, several loose audio files become one audiobook, and a dropped
folder keeps its own layout (`library/import.ts`).

## Removing books

Where adding is allowed, "Edit details" on a book's sheet also offers
"Remove from library" for each edition (`DELETE /api/editions/{id}`). The
server moves the file to `.removed/<date-time>/` in the library folder and
deletes nothing; the sheet says so before asking "Yes, remove it". Places and
notes stay on the server and return with the book if the file is moved back.
A copy kept on the device for reading offline is dropped.
