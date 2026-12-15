# Changelog

What changed in each release, newest first. Versions follow
[semantic versioning](https://semver.org): while the version starts with 0,
a new minor version may change the API or need attention when updating, and
this file will say so.

## Unreleased

Nothing has been released yet. The first release will contain:

### Server

- Library scanning for EPUB, PDF and audiobooks (M4B, MP3, M4A, FLAC, Opus),
  with chapters, covers, series, sidecar metadata files and manual
  corrections that survive rescans.
- Accounts with revocable device tokens; optional sign-in by trusted proxy
  header and by OpenID Connect.
- Offline-first sync of reading and listening position, highlights, notes,
  bookmarks, collections and handwritten ink, with a WebSocket nudge.
- Reading stats: time read and listened by day and by book, and reading
  streaks, from sessions the apps sync.
- Home shelves (continue, recently added, finished, want to read) and a
  synced per-person state for each book: want, reading, finished, dropped,
  with an optional rating.
- Full-text search of the library by title, author, series, narrator and
  description.
- A readiness check (`/api/ready`) behind the container's health status: an
  unmounted library or an unwritable data folder shows as unhealthy.
- Read and listen in step: alignment maps, a job queue for the optional
  aligner container, and an API to jump between text and audio.
- An ebook and its audiobook are shown as one title even when they sit in
  different folders under slightly different titles or author spellings.
- Optional lookup of missing descriptions and covers at Open Library (off
  by default; it sends titles and authors to openlibrary.org).
- Files that are empty, cut short or not books are still listed but marked
  (`problem`), and administrators get a list of them.
- Resumable downloads (`Range`, `ETag`, `If-Range`), per-track fingerprints,
  and `304 Not Modified` for library pages and book details.
- An optional OPDS catalogue for e-readers and other reading apps.
- Optional KOReader progress sync: KOReader devices keep their place with a
  Books account, and with the Books apps for books in the library,
  matched by content or by file name.
- An admin page, optional uploads, an optional Audiobookshelf-compatible
  progress API, daily database snapshots with backup and restore commands.
- Docker image for amd64 and arm64, a Docker Compose file and an Unraid
  template.

### Web reader

- Library, EPUB reader with typography controls, PDF viewer and audiobook
  player; highlights, notes, bookmarks, collections, search inside books,
  offline downloads, and switching between reading and listening.
