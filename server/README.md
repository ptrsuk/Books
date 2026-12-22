# Earmark server

Rust (axum + SQLite through sqlx). One binary, no other services.

## Run from source

```sh
cd server
LIBRARY_DIRS=/path/to/books CONFIG_DIR=./data ADMIN_USER=me ADMIN_PASSWORD='a long password' cargo run
```

Add `WEB_DIR=../web/dist` (after `npm ci && npm run build` in `web/`) to
serve the web reader from the same address.

Optional at run time:

- PDFium (`PDFIUM_LIB_PATH=/path/to/libpdfium.so`, from
  [pdfium-binaries](https://github.com/bblanchon/pdfium-binaries/releases)):
  PDF covers and outlines. Without it PDFs still get their title, author
  and page count (read by a plain Rust reader), but no cover and no table of
  contents. Included in the Docker image. On a Mac, take
  `pdfium-mac-arm64.tgz` (or `pdfium-mac-x64.tgz`) from that page, unpack
  it, and set `PDFIUM_LIB_PATH=/path/to/lib/libpdfium.dylib`; if macOS
  refuses to load it, clear the download flag with
  `xattr -d com.apple.quarantine /path/to/lib/libpdfium.dylib`.
- `ffprobe` (from ffmpeg) on the `PATH`: chapter markers in containers the
  server does not parse itself. M4B/M4A and MP3 chapters need nothing extra.

## Test

```sh
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
```

Tests build their own library from the small files in `tests/fixtures`.
The PDF test runs only when `PDFIUM_LIB_PATH` is set, as it is in CI.

`tests/stress.rs` feeds the scanner damaged books and the API requests
nobody meant to send, made from a seed. A failure names its seed and round;
run it again with `STRESS_SEED`, and dig longer with `STRESS_ROUNDS`:

```sh
STRESS_ROUNDS=20000 STRESS_SEED=7 cargo test --test stress
```

## Layout

| Path | What |
| --- | --- |
| `src/config.rs` | Settings from environment variables |
| `src/auth.rs` | Accounts, passwords (argon2), device tokens, trusted-header sign-in |
| `src/oidc.rs` | Optional single sign-on through an OpenID Connect provider |
| `src/opds.rs` | Optional OPDS catalogue under `/opds` |
| `src/enrich.rs` | Optional lookup of missing descriptions and covers at Open Library |
| `src/kosync.rs` | Optional KOReader progress sync under `/kosync` |
| `src/epubnav.rs` | Reading order of an EPUB, and places in a chapter as element paths |
| `src/scanner/` | Finding books on disk, reading metadata, keeping the index in step |
| `src/scanner/chapters.rs` | Chapter markers from M4B and MP3 files, parsed natively |
| `src/scanner/sidecar.rs` | `metadata.json`, `metadata.opf`, `desc.txt`, `reader.txt` beside a book |
| `src/covers.rs` | Cover normalisation and thumbnails |
| `src/library.rs` | Browsing, covers, downloads and range-request streaming |
| `src/sync.rs` | Push/pull sync, the merge rule, WebSocket nudges |
| `src/notes.rs` | Per-book lists and Markdown export of highlights, notes and ink |
| `src/backup.rs` | Nightly database snapshots |
| `migrations/` | SQLite schema |
| `../shared/sync-vectors.json` | Merge-rule test vectors shared with the apps |

## Design notes

- **Ids are stable.** A moved or renamed file keeps its edition id (matched
  by a content fingerprint), and a file that disappears is hidden rather than
  deleted, so progress survives reorganising the library or an unmounted share.
- **Works and editions.** Editions (an EPUB, a PDF, an audiobook) with the same
  title and first author are grouped into one work, which is what makes
  switching between reading and listening possible later.
- **The merge rule is one function** (`sync::decide`): last write wins by the
  client's timestamp, ties keep the stored row, and timestamps more than a day
  ahead of the server are refused. The apps implement the same rule and run
  the same vectors.
- **SQL is checked by tests, not at compile time.** Queries use sqlx's
  run-time API so the project builds without a database or prepared query
  cache.
