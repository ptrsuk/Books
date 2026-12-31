# Changelog

What changed in each release, newest first. Versions follow
[semantic versioning](https://semver.org): while the version starts with 0,
a new minor version may change the API or need attention when updating, and
this file will say so.

## Unreleased

### Which AI plan, and how much of it (web and app)

- Settings, AI says which plan the key is on: free, paid by use, or at home.
  Google does not tell, so you choose it there. On a free plan nothing is
  counted as money any more.
- It shows what was used today and this month, in requests, tokens and
  dollars, and what for: preparing books, questions, or tests. OpenRouter's
  own count and what is left of the key's limit show beside it.
- Preparing a book says beforehand how much it takes, and afterwards how much
  it took. Every answer says so too.
- When Google's free plan is used up for the day, the message says that.

### Chapters that share a file

- In a book that keeps many chapters in one file, an entry of the contents
  could open the first of them instead of the one that was tapped. It now goes
  to the chapter itself, and so do links in the text. (App.)
- A bookmark set right after a jump is on the page you see, not on the one
  before. (App.)
- "Pages left in chapter" and the time left count to where the next chapter
  begins, not to the end of the file. (Web; the app did already.)

### A new name

- Earmark is now called Burrow, with a new icon: a rabbit behind an open book,
  lit by its pages. Your books, places and settings stay as they are, and so do
  the Docker image and container, still called `books-server`. The browser's tab
  shows the new icon without its cache being cleared.

### Screens that lead into each other

- Going between Home, Library, Notes and Stats moves only what is on them. The
  words at the top and the cover behind stay where they are. A tap on a word
  goes the same way as a swipe.
- A book opens out of its cover and goes back into it: its page, and in the app
  the book itself and the player too.

### Swipes and taps

- A tap on the page only shows or hides the menu, wherever it lands. Pages turn
  with a swipe, or with the arrow keys.
- Swipe sideways to go between Home, Library, Notes and Stats. In the app a
  note is now removed by holding a finger on it. The swipe need not be straight,
  and the last year in Stats always fits the screen instead of taking it.

- In the app a page turned just after opening a book or jumping to a place is no
  longer turned back again.
- With pages that go down, or a chapter that scrolls, nothing moves sideways any
  more. In the app, pull on past the end of a scrolled chapter for the next one.

### PDFs and books alike (app)

- A PDF has the same menu as a book, and the same settings behind it: the colour
  around the page, two pages side by side, trimmed margins, how pages turn and
  the light. Drawing tools are the only extra.

### A new look (web and app)

- The app opens on Home: the book you are in over its own cover, softly out of
  focus, with Read, Listen and how long is left, and your other books along the
  foot. The colours of the app come from the cover. Prefer it plain? The web has
  Automatic, Light and Dark under Settings, and the app has a switch there.
- Home, Library, Notes and Stats are plain words along the top (along the foot
  of a phone), with search, adding books and settings beside them. Downloads
  are under Settings in the app.
- The library is covers alone, with how far along you are under each. The list
  view has the names.
- Books open on a cream page in Literata, with tall, bold chapter names in a
  colour from the cover. Everything about the page can still be changed, and
  "Book's own" shows a book the way its publisher made it. Settings you have
  already changed are kept.
- A bar in the library leads back to your book, to read or to listen.
- The audiobook player shows the chapter's name large, over a row of bars to
  drag along. The bar under a page says how long is left in the chapter, and
  has one round button to listen from there.

### More kinds of book

- Kindle books (MOBI, AZW, AZW3, PRC), FictionBook (FB2) and plain text files
  open like any other book, with their pictures, contents and links. The
  server turns them into EPUBs for the apps and leaves your files alone.
- A copy-protected (DRM) book says so, instead of only failing to open.
- The same book in several formats in one folder is listed once.
- Long tables, and books that keep all their text in one, go on from page to
  page instead of stopping at the foot of the first. Wide tables and formulas
  are made to fit the page.
- Comics that list bare pictures as their pages open.
- Empty lines at the end of a chapter no longer make a blank page.

### Tidier shelves (web and app)

- Every cover in a list is the same size and shape. A very tall or square one
  is shown whole, on a blurred copy of itself.

### More ways to read and to find (web and app)

- Search finds words inside all your books at once, and opens the page.
- A reading ruler that dims the rest of the page; hands-free reading, which
  turns the pages or scrolls at your pace; and speed reading, one word at a
  time.
- Read in fonts of your own: add them in the display settings, and they are on all your
  devices.
- The library can be a list, and be sorted by series, by how far along you
  are and by your rating.
- The reading stats show a calendar of the last year and how many words you
  read a minute.

### People, story and questions (web and app)

- With an AI service of your choosing (Google Gemini, OpenRouter, Anthropic,
  OpenAI, Ollama at home, or another), Earmark tells you who somebody is,
  what just happened, and answers questions about the book, only up to the
  page you are on. Off until an administrator sets it up under Settings, with
  the price shown first and a limit for each month. See `docs/ai.md`.
- On a wide screen, a panel beside the page tells who is named on it and what
  has happened in the chapter so far, and changes as the pages turn.
- People you have met are underlined in the text; tap a name to see who it
  is.
- After a few days away from a book, an offer of a short reminder.
- Going from the PDF of a book to its EPUB no longer waits for the server to
  read both files first.

### Look and reading (web and app)

- Fifteen page colours and one of your own, with a page for the day and one
  for the night, and paper, linen or parchment to read on.
- After a jump, "Back to page 47" goes back to where you were reading.
- The contents can stay open beside the page, with the page each chapter
  starts on.
- You choose what the small print above and below the page says.
- One book can have a look of its own, and the look of all books can be
  changed in Settings as well as in a book.
- In the app, pages can curl over like paper, or fade.
- The EPUB and the PDF of a book are one book: one Read button, one place,
  one progress. Opening the other goes to the same words. Likely matches are
  suggested to administrators.

## 0.1.0 (2026-12-26)

Known as Books until December 2026, when it became **Earmark**, with a new
logo and look. The repository, the Docker image and the app's identifiers
keep the old name, so nothing already installed breaks.

The first release: a server you run yourself for your ebooks and
audiobooks, a web reader that comes with it, and an app for iPhone, iPad and
Mac that you build and install yourself.

### Comfort (web and app)

- PDFs are shown without their empty edges, so the words are bigger. Pages
  with handwriting stay whole, and it can be turned off.
- Pages turn warmer in the evening, by themselves or always.
- A tap on a footnote shows it in a small window instead of leaving the page.
- After a sleep timer has stopped an audiobook, the next day offers to go
  back to where the timer was set.
- In the app, a swipe up or down the left edge changes the brightness.
- Voice boost lifts a quiet narrator and evens out loud and soft.
- Each word is marked as the audiobook says it, in books lined up from now on.
- Goals for each day and each year, next to the streak in the stats.
- A highlight can be made into a picture to share.
- An app installed with a free Apple account says until when it works, and can
  remind you the day before.
- The lock screen shows the chapter and how long the book still takes.
- Scanned PDFs can be searched and lined up with their audiobooks: the server
  reads the words off the pictures of their pages.
- Comics (CBZ) are listed and read like any book, manga from right to left.
- Books without an audiobook can be read aloud by a voice of the device, with
  each sentence marked and the pages turning along.
- An Apple Watch app, a remote for the audiobook on the iPhone. It is built
  only when asked for: see `app/README.md`.

### Server

- Library scanning for EPUB, PDF and audiobooks (M4B, MP3, M4A, FLAC, Opus),
  with chapters, covers, series, sidecar metadata files and manual
  corrections that survive rescans.
- An ebook and its audiobook are shown as one title, whether they share a
  folder or sit in different folders under slightly different titles or
  author spellings.
- A likely pair it is not sure of is suggested to administrators, who can
  link and unlink any two; two said to be different are never joined.
- Files that are empty, cut short or not books are still listed but marked
  (`problem`), and administrators get a list of them.
- Accounts with user names and passwords and revocable device tokens;
  optional sign-in by trusted proxy header and by OpenID Connect; a
  `reset-password` command.
- Offline-first sync of reading and listening position, highlights, notes,
  bookmarks, collections and handwritten ink, with a WebSocket nudge.
- A synced per-person state for each book (want, reading, finished, dropped,
  with an optional rating) and home shelves built from it: continue,
  recently added, finished, want to read.
- Reading stats: time read and listened by day and by book, and reading
  streaks, from sessions the apps sync.
- Full-text search of the library by title, author, series, narrator and
  description.
- Read and listen in step: alignment maps, a job queue, and an API to jump
  between text and audio. The aligner that listens to the audiobooks is part
  of the server's image, takes up new pairs by itself and runs only while
  there is one; it can also run on another computer.
- Resumable downloads (`Range`, `ETag`, `If-Range`), per-track fingerprints,
  and `304 Not Modified` for library pages and book details.
  Book files and tracks tell browsers to check before reusing a kept copy,
  so a replaced file is never read from a stale cache.
- Per-book lists of highlights and notes, with Markdown export.
- An optional OPDS catalogue for e-readers and other reading apps.
- Optional KOReader progress sync: KOReader devices keep their place with a
  Earmark account, and with the Earmark apps for books in the library,
  matched by content or by file name.
- Optional lookup of missing descriptions and covers at Open Library (off
  by default; it sends titles and authors to openlibrary.org).
- Administrators can add books from the apps and the admin page (uploads
  are on by default; `UPLOADS_ENABLED=false` or a read-only library mount
  turns them off).
- Administrators can correct a book's details, choose its cover, and join
  duplicates into one title; all of it survives rescans.
- Series: each series' books in reading order, and a "next in series"
  shelf on Home.
- An optional Audiobookshelf-compatible progress API, off by default.
- An admin page for first-run setup, accounts, devices, scans and files with
  problems.
- Daily database snapshots, with backup and restore commands.
- After a restore from a backup, devices can tell (a `history` id in sync
  answers) and give back what they hold from since the backup.
- A copy of the database is kept before an update changes it, and an older
  version refuses, without touching it, a database a newer one has used.
- Lists, pages and the web reader's own files are sent compressed (gzip or
  Brotli) to clients that ask, about a quarter of the size; book, track and
  cover files go out untouched.
- A readiness check (`/api/ready`) behind the container's health status: an
  unmounted library or an unwritable data folder shows as unhealthy.
- Administrators can take a book out of the library from the apps; its file
  is moved to a `.removed` folder in the library, never deleted.
- Made for shared folders on a NAS: books added through the apps get the
  permissions of the library folder, a half-sent upload is never taken for
  a book and is cleared away later, the health check writes nothing to
  disk, files and folders the server may not open are named in the log, and
  a database placed on a network or overlay share draws a warning at start.
- Docker image for amd64 and arm64, a Docker Compose file and Unraid
  templates for the server and the aligner.
- `scripts/build-image.sh` builds the image on the machine that will run
  it, with any Docker, for when the published image is behind the source.

### Web reader

- Library and collections.
- EPUB reader with typography controls, page colours, columns and three
  bundled fonts; PDF viewer; audiobook player with chapters, speed and a
  sleep timer.
- EPUBs and PDFs in real pages, numbered the same on every device. Headings
  stay with their text, chapters begin on a fresh page, and a book or PDF
  with no contents list gets one from its headings.
- Highlights, notes and bookmarks in EPUBs and PDFs, and search inside both.
  Bookmarks can be named, stay with their words when the text changes size,
  and show in the audiobook as well as the book.
- Downloads for offline use.
- One Read and Listen switch in the reader, the player and the library: at
  the same sentence for a lined-up pair, at a stated best guess otherwise.
  PDFs line up as well as EPUBs. An audiobook that tells the book too
  differently, such as a rewritten full-cast one, is said to be a different
  version, and each keeps its own place.
- "What did I miss?": the last few minutes of listening, marked in the text.
- Time left in the chapter and the book, at your own reading pace.
- Reading stats.
- Sign-in with a password or, when the server offers it, single sign-on.

### App for iPhone, iPad and Mac

- Home screen, library with search, EPUB reader, PDF viewer and audiobook
  player, with downloads and offline use, synced with the server and the
  web reader.
- EPUBs and PDFs in real pages with a page slider, and contents made from
  headings where a book has none, as in the web reader.
- Highlights, notes, named bookmarks, collections, shelves and ratings;
  drawing on PDF pages with Apple Pencil.
- One Read and Listen switch in the reader, the player and the library.
- Reading along: the audiobook reads the open book to you, the sentence being
  said is marked and the pages follow.
- "What did I miss?" and time left, as in the web reader.
- Siri and Shortcuts actions, CarPlay, and several windows on iPad
  and the Mac.
- Reading stats, and a list of signed-in devices with sign-out.
- The app is not in the App Store: you build it with Xcode and sign it with
  your own Apple ID (see `app/README.md`).

### Not yet tried outside our own tests

- Single sign-on against a real OpenID Connect provider.
- OPDS and KOReader sync on a physical e-reader (they are tested against
  KOReader's own code running without a screen).
- The Open Library lookup against the live service.
- The aligner running as a container on a NAS.
- The Apple Watch app on a real watch: only its picture in a simulator.
