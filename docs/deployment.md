# Deployment reference

Installing for the first time? Start with the [install guide](install.md).
This page is the reference: every setting and how each part behaves.

The server is one Docker image. It needs two folders:

| In the container | Purpose |
| --- | --- |
| `/library` | Your ebooks and audiobooks. Read-only is enough. |
| `/config` | Database, covers and nightly database snapshots. Back this up. |

[`docker-compose.yml`](../docker-compose.yml) is the reference install.

## The admin page

`/admin/` on the server is a small built-in page for first-run setup,
signing in, checking what the scanner found, starting a scan, and managing
users, devices and your password. It is a convenience on top of the
[API](api.md), not a reader.

## Settings

All settings are environment variables and all are optional.

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `8080` | HTTP port. The server speaks plain HTTP; put TLS in front. |
| `BIND_ADDRESS` | `0.0.0.0` | Address to listen on. |
| `BASE_URL` | none | The address people use, for example `https://books.example.org` or `https://example.org/books`. Needed when the server is on a sub-path (the path part) and for single sign-on (the whole address). |
| `LIBRARY_DIRS` | `/library` | Library folders, comma separated. |
| `CONFIG_DIR` | `/config` | Data folder. |
| `PUID`, `PGID` | `1000` | Docker only: user and group that own files in `/config`. |
| `ADMIN_USER`, `ADMIN_PASSWORD` | none | Create the first administrator at start-up if no account exists yet. Otherwise call `POST /api/setup`. |
| `TRUSTED_PROXY_HEADER` | off | Header in which a proxy names the signed-in user (see below). |
| `TRUSTED_PROXIES` | none | Required with the header: IPs or CIDR ranges allowed to set it. |
| `TRUSTED_PROXY_AUTO_CREATE` | `false` | Create accounts for unknown users named by the header. |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | off | Single sign-on through an OpenID Connect provider (see below). |
| `SCAN_INTERVAL_HOURS` | `24` | Hours between full scans. `0` turns periodic scans off. |
| `WATCH_LIBRARY` | `true` | Rescan shortly after files change. Network shares often do not report changes; the periodic scan covers those. |
| `UPLOADS_ENABLED` | `true` | Let administrators add books through the apps, the API and the admin page, and remove them (removed files are moved aside, not deleted). Files go into the first library folder, which must be writable by the user the server runs as (`PUID`/`PGID`); when it is mounted read-only an upload is refused with a message that says so, and nothing else is affected. |
| `UPLOAD_MAX_MB` | `8192` | Largest file an upload may be, in megabytes. `0` means no limit. |
| `ABS_COMPAT` | `false` | Serve an Audiobookshelf-compatible progress API under `/abs`, for third-party tools that sync listening positions. See `docs/api.md`. |
| `OPDS_ENABLED` | `false` | Serve an OPDS catalogue under `/opds`, so e-readers and apps such as KOReader, Thorium and Moon+ Reader can browse the library and download ebooks. They sign in with an Earmark user name and password. See `docs/api.md`. |
| `KOSYNC_ENABLED` | `false` | Serve KOReader's progress sync protocol under `/kosync`, so e-readers running KOReader keep their place with an Earmark account, and with the Earmark apps for books this library holds. See "KOReader progress sync" in [api.md](api.md). |
| `METADATA_LOOKUP` | off | `openlibrary` fills in missing descriptions and covers from Open Library. This sends titles and authors to openlibrary.org; see [Online metadata lookup](#online-metadata-lookup). |
| `PAIR_FORMATS` | `true` | After each scan, join an ebook and its audiobook that sit in different folders under slightly different titles into one title. See [Library layout](#library-layout). |
| `ALIGN` | `true` in the image | Listen to audiobooks to line them up with their ebooks. The first time, this downloads a speech model of about 200 MB from GitHub. `ALIGN_MODEL`, `ALIGN_THREADS` and `ALIGN_AUTO` tune it: see [alignment.md](alignment.md#settings). |
| `BACKUP_KEEP` | `7` | Daily database snapshots kept in `/config/backups`. `0` turns them off. |
| `PDFIUM_LIB_PATH` | set in the image | PDFium library for PDF covers and tables of contents. Only of interest when running the server outside Docker (see `server/README.md`); without it PDFs keep title, author and page count but have no cover. |
| `WEB_DIR` | set in the image | Folder holding the built web reader, served at the server's address. Unset, the server is API only. |
| `CORS_ORIGINS` | none | Only for a web reader hosted somewhere else: the sites allowed to call the API, comma separated (`https://reader.example.org`), or `*`. |
| `LOG_LEVEL` | `info` | For example `debug`, or `info,books_server=debug`. |

## Web reader

Open the server's address in a browser (`http://<your-server>:8080`, or your
`BASE_URL`) and sign in. The reader is part of the image; there is nothing
else to run. It reads EPUB and PDF, plays audiobooks and keeps your place in
step with the apps. See [web/README.md](../web/README.md).

It works over plain HTTP on a home network as well as over HTTPS. Books and
audiobooks can be downloaded in the browser either way. To open the reader
itself with no connection, serve it over HTTPS (a reverse proxy, or Tailscale
Serve): browsers only keep a site for offline use on HTTPS or `localhost`.

To host the reader's files somewhere else (a static site, a CDN), build them
from `web/`, set `CORS_ORIGINS` on the server to that site's address, and
enter the server's address on the reader's sign-in page.

## Library layout

`Author/Title/files` is the expected layout, but loose files work too: titles
and authors come from the files' own metadata first and from folder names only
as a fallback.

- Every `.epub` and `.pdf` is a book.
- Every `.cbz` is a comic. Its title, series and writer come from the
  `ComicInfo.xml` in it, else from its name ("The Night Bus 003.cbz" is number 3
  of The Night Bus). The apps get it as a PDF, which the server makes when it is
  asked for and keeps for a while in `/config/comics` (4 GB at most). `.cbr`
  files are not read: convert them to `.cbz` first.
- Kindle books (`.mobi`, `.azw`, `.azw3`, `.prc`), FictionBook (`.fb2`, `.fb2.zip`,
  `.fbz`) and plain text (`.txt`) are books too. The apps get them as EPUBs, which
  the server makes and keeps for a while in `/config/converted` (4 GB at most).
  Your own files are never changed. When one folder holds the same book under the
  same name in several of these, or as an EPUB, only the best one is listed.
  Copy-protected (DRM) books cannot be opened and are marked as such; `.kfx` is
  not read. A `.txt` counts as a book when it is at least 20 KB, or in a folder of
  its own name, and does not sit beside another book or an audiobook.
- Every `.m4b` is an audiobook.
- Other audio files (`.mp3`, `.m4a`, `.flac`, `.opus`, ...) that share a folder
  are one audiobook, played in file-name order. `CD 1`, `Disc 2`-style
  sub-folders are folded into their parent. Audio files sitting loose in the
  library root or directly in an author folder are one audiobook each.
- An ebook and an audiobook with the same title and author are shown as one
  title with two editions. So are an ebook and an audiobook that sit
  alone together in one folder when one title begins the other ("Moby-Dick"
  and "Moby Dick, or The Whale") and their authors agree.
- Wherever they sit, an ebook and an audiobook are also joined after each
  scan when their main titles match once subtitles, bracketed notes
  ("(Unabridged)"), case and punctuation are set aside, and they share an
  author, however the name is written ("J. R. R. Tolkien", "JRR Tolkien",
  "Tolkien, J.R.R."). The server only does this when nothing is in doubt:
  both must name an author, their subtitles must not disagree, and no third
  title by that author may share the main title (volumes of a series often
  do). A pair it gets wrong can be split on the admin page or with
  "Correcting metadata" in [api.md](api.md), and stays split; a pair it
  misses can be joined the same way. `PAIR_FORMATS=false` turns this off.
- A `cover.jpg` or `folder.jpg` beside audio files is used when the files have
  no embedded cover.

### Online metadata lookup

Off by default: out of the box the server talks to nobody. With
`METADATA_LOOKUP=openlibrary`, books that have no description or no cover
after a scan are looked up at [Open Library](https://openlibrary.org), a free
catalogue run by the Internet Archive.

- What is sent: the main title and first author of each such book, one
  request at a time and at most about one book a second, from the server's
  own address. No account names, no reading activity, nothing about books
  that are already complete.
- A result is taken only when its main title is the same and it shares an
  author, compared as for matching ebooks with audiobooks above. A book
  without an author is never looked up, and a book Open Library does not
  know is tried again after 30 days.
- Only blanks are filled. Descriptions and covers in the files or in
  metadata files beside them always win, titles, authors and series are
  never changed, and titles you corrected by hand are left alone (the admin
  API can still look one up on request, see "Looking a work up online" in
  [api.md](api.md)).
- Covers are stored in the config folder with the others, so they need no
  network afterwards; if that folder is lost and the database restored from
  a backup, they are fetched again. Series are not filled in: Open Library
  rarely records them.
- `OPENLIBRARY_URL` and `OPENLIBRARY_COVERS_URL` point the lookup at a
  mirror (defaults `https://openlibrary.org` and
  `https://covers.openlibrary.org`).

This was built and tested against a stand-in for Open Library, following
its published API; it has not yet been run against the live service.

### Metadata files beside a book

When a book has a folder to itself, these files in that folder override the
metadata embedded in the book, so you can fix details without retagging:

| File | Format |
| --- | --- |
| `metadata.json` | Audiobookshelf's format: `title`, `authors`, `narrators`, `series` (`"Name #2"`), `description`, `publisher`, `publishedYear`, `isbn`, `asin`, `language` |
| `metadata.opf` | Calibre's format (used if there is no `metadata.json`) |
| `desc.txt` | A description, used if nothing else supplies one |
| `reader.txt` | Narrators, one per line, used if nothing else supplies them |

A folder that holds several books of the same kind (two EPUBs, say) is a
shelf, and metadata files in it are ignored. Titles lose a trailing
"(Unabridged)", "Surname, Forename" authors are turned round, and HTML in
descriptions is reduced to plain text. Anything still wrong can be corrected
through the API, and those corrections survive rescans.

## Accounts and sign-in

The server always does its own sign-in, whatever network it is on. Apps sign
in once with a user name and password and receive a device token, which can be
revoked from any other device.

### A forgotten password

Anyone signed in can change their own password on the admin page. When
nobody can sign in to do that, set a new one from the machine itself:

```sh
docker compose exec books books-server reset-password NAME
```

It asks for the new password (or takes it from the `NEW_PASSWORD` variable),
signs out all of that person's devices, and works while the server runs.

### Optional: let a proxy vouch for the user

If a proxy you control already knows who the user is, it can replace the
password step. Set `TRUSTED_PROXY_HEADER` to the header the proxy sets and
`TRUSTED_PROXIES` to the proxy's address:

| Proxy | Header |
| --- | --- |
| Tailscale Serve | `Tailscale-User-Login` |
| Authelia, Authentik | `Remote-User` |

The header is honoured only on connections from `TRUSTED_PROXIES`, and only at
sign-in; every later request still carries a device token. Make sure the
server cannot be reached except through the proxy, and that the proxy strips
the header from incoming requests (Tailscale Serve does).

### Optional: single sign-on (OpenID Connect)

If you run an identity provider such as Authentik, Keycloak, Authelia,
Pocket ID or Zitadel, people can sign in to Earmark through it. Passwords keep
working beside it, and devices still get their own revocable tokens.

1. Set `BASE_URL` to the address people use for Earmark, for example
   `https://books.example.org`.
2. In the provider, add an application (an "OAuth2/OpenID client") with the
   redirect URI `<BASE_URL>/api/auth/oidc/callback`. The server prints the
   exact address in its log at start-up. Choose the authorization code flow;
   a confidential client with a secret is usual, a public client with PKCE
   works too.
3. Give the server the issuer address and the client's details:

| Variable | Default | Meaning |
| --- | --- | --- |
| `OIDC_ISSUER` | off | The provider's issuer URL: the address under which `/.well-known/openid-configuration` is found. Setting it turns single sign-on on. |
| `OIDC_CLIENT_ID` | | Required. |
| `OIDC_CLIENT_SECRET` | none | Leave out for a public client. |
| `OIDC_NAME` | `Single sign-on` | What the button says: "Sign in with ...". |
| `OIDC_SCOPES` | `openid profile email` | Scopes to ask for. Add `groups` if your provider needs it for the groups claim. |
| `OIDC_USERNAME_CLAIM` | `preferred_username` | The claim used as the Earmark user name, for example `email`. |
| `OIDC_LINK_BY_USERNAME` | `true` | On someone's first single sign-on, use the existing Earmark account with the same user name. |
| `OIDC_AUTO_CREATE` | `false` | Create an Earmark account for anyone the provider lets in. Off, an administrator adds each account first (no password needed). |
| `OIDC_ADMIN_GROUP` | none | If set, members of this group are administrators and nobody else is; checked at every sign-in. |
| `OIDC_GROUPS_CLAIM` | `groups` | The claim that lists groups. |
| `OIDC_REDIRECTS` | none | Only for a web reader hosted at another address: where a finished sign-in may be sent, comma separated prefixes (`https://reader.example.org/`). |

Things to know:

- After the first sign-in an account is tied to the person's identity at the
  provider (the `sub` claim), so renaming them there changes nothing in Earmark.
- `OIDC_LINK_BY_USERNAME` trusts the provider's user names. If people can
  pick their own user name at your provider, turn it off or they could claim
  an existing Earmark account that has not used single sign-on yet.
- With `OIDC_AUTO_CREATE` on a new server, the first person to sign in
  becomes the administrator (unless `OIDC_ADMIN_GROUP` says otherwise).
- The server must be able to reach the provider over HTTPS. The Docker image
  carries the usual public certificate authorities. For a provider with a
  certificate from your own authority, mount the authority's certificate and
  point `SSL_CERT_FILE` at it.
- The apps come back from the browser on the address `books://oidc`; nothing
  needs registering with the provider for that, because the provider only
  ever redirects to the server.

## HTTPS

Step by step, for someone who only wants the address: [https.md](https.md).

### Tailscale

[`deploy/docker-compose.tailscale.yml`](../deploy/docker-compose.tailscale.yml)
runs the server behind Tailscale Serve: private to your tailnet, a real
`*.ts.net` certificate and no open ports.

### Caddy or another reverse proxy

[`deploy/Caddyfile.example`](../deploy/Caddyfile.example) shows Caddy and
[`deploy/nginx.conf.example`](../deploy/nginx.conf.example) nginx. Any
proxy works; it must pass `Range` headers and WebSocket upgrades (all common
proxies do by default). If you expose the server to the internet, add the
proxy's address to `TRUSTED_PROXIES` so that sign-in rate limiting sees real
client addresses from `X-Forwarded-For` rather than the proxy's.

### Plain LAN

Works without HTTPS. Note that iOS needs an App Transport Security exception
for plain HTTP, and background downloads are most reliable over HTTPS.

## Unraid

[`deploy/unraid/books-server.xml`](../deploy/unraid/books-server.xml) is a
template for the same image. Copy it to
`/boot/config/plugins/dockerMan/templates-user/` on the Unraid flash drive, then
choose it under Docker > Add Container > Template. The
[install guide](install.md#unraid) has the steps.

### Building the image yourself

`sh scripts/build-image.sh [IMAGE]` builds the image from a copy of the
source with nothing but Docker (BuildKit is not needed, so it also works on
a NAS). It names the image `ghcr.io/ptrsuk/books-server:edge` unless told
otherwise, so an existing container uses it once recreated. With BuildKit,
`docker build -f server/Dockerfile -t books-server .` does the same.

## Without Docker

Build with `cargo build --release` in `server/` and run the binary with the
same environment variables. See [server/README.md](../server/README.md). For
the web reader, run `npm ci && npm run build` in `web/` and set `WEB_DIR` to
`web/dist`.

## Reading and listening in step

The server lines up ebooks with their audiobooks by itself, so that the apps
can switch between the two at the same sentence. It works on this only while
there is a new pair, at low priority and on half the cores or fewer. How to tune it,
turn it off or have another computer do it, and how well it works:
[alignment.md](alignment.md).

## Large libraries

Measured in December 2026 on a 4-core cloud machine with a made-up library
of 25,000 titles (20,000 EPUBs, 4,000 multi-file audiobooks, 1,000 PDFs;
`tools/synth-library/gen.py` makes one), with the OPDS catalogue and
KOReader sync switched on:

| | |
| --- | --- |
| First scan | 76 s and 118 s on two runs (210 to 330 titles a second) |
| Later scans with nothing changed | 1 to 2 s |
| One page of the library (50 titles), any sort, search or filter | 0.02 to 0.07 s |
| Full-text search (`/api/search`): a title, an author, a few beginnings of words | 0.002 to 0.01 s |
| The same for a word that a quarter of the library contains ("the"), or a single letter | 0.02 to 0.06 s |
| The home shelves | 0.01 s |
| The whole library in one request | 1.5 s, 25 MB: apps should page |
| A page of the OPDS catalogue (50 titles), the author or series list, a search | 0.003 to 0.04 s |
| KOReader sending or fetching a place, for a book in the library or not | under 0.01 s (the first one after the library changes: 0.35 s) |
| Storing 20,000 reading positions | 5 s |
| Storing 100,000 highlights | 30 s |
| A new device pulling those 120,000 rows | 24 s |
| A pull with nothing new, or one position update | under 0.01 s |
| Memory | about 170 MB after the scan, 270 MB after the requests above |
| Database | 122 MB for the library, 25 MB of it the search index; the positions and highlights above add about 90 MB |

Real books are bigger than the made-up ones, so a first scan of real files
is slower (covers are larger, and audio files on a hard disk take time to
open); the other figures do not depend on file size.

## Network shares and NAS disks

- **Keep `/config` on a local disk.** The database is SQLite, which relies
  on file locking that network and overlay filesystems (NFS, SMB, Unraid's
  `/mnt/user`, other FUSE mounts) do not always provide; it is also much
  slower there. At start the server logs a warning when its data folder is
  on one of these. The library itself can be on any of them.
- **New files may go unnoticed for a while.** The server asks the system to
  tell it when the library changes (`WATCH_LIBRARY`), and network and
  overlay filesystems often do not. The full scan every
  `SCAN_INTERVAL_HOURS` catches what was missed, a scan can be started by
  hand (admin page, the web reader's Settings, `POST /api/library/scan`),
  and an upload through the server is always seen at once.
- **Sleeping disks.** The server sets no time limit on reading a file, so a
  request for a book on a disk that has to spin up waits for it rather than
  failing. The health check touches the database and only looks at the
  library folder's permissions, so it does not wake or keep awake the disks
  the books are on.
- **Uploads** are written beside their destination as a hidden
  `.upload-….part` file and renamed when complete, so they need no space
  inside the container and a half-sent file is never taken for a book. If
  the server is stopped mid-upload the partial file stays; a scan removes
  it once it is a day old. What an upload creates gets the permissions of
  the library folder (files without the execute bits), whatever the
  server's own files in `/config` have.
- **Removing a book in the apps** never deletes it: an administrator's
  "remove from library" moves the file to `.removed/<date-time>/` at the
  top of the library folder it was in. Move it back and it returns with
  its reading positions and notes; delete that folder yourself when you
  are sure. With `UPLOADS_ENABLED=false` the apps can neither add nor
  remove.
- **Files the server may not read.** A file that the server's user
  (`PUID`/`PGID` in Docker) cannot open is listed among the library's
  problems (Settings in the web reader, or the admin page) under its file
  name, and is taken up properly by the first scan after its permissions
  are put right. A folder it cannot open is named in the log at each scan;
  what is inside cannot be listed.

## Backups

There are two things to keep safe:

- **Your books.** The library folder is yours and the server only reads it;
  back it up however you back up other files.
- **`/config/books.db`.** Accounts, devices, reading positions, highlights,
  notes, ink and collections. This is the part that cannot be rebuilt. The
  rest of `/config` (covers) is recreated by a scan.

### What the server does by itself

Once a day it writes a consistent copy of the database to
`/config/backups/books-2026-12-15.db` (named by the day, in UTC) and keeps
the newest seven; `BACKUP_KEEP` changes how many. These
protect against a damaged database or a mistake, but they sit on the same
disk: include `/config` in your normal backups as well. Copying a snapshot
from `backups` is always safe. Copying the live `books.db` while the server
runs is not, unless `books.db-wal` is copied in the same instant.

### Updates, and going back to an older version

An update of the server may change the database, and an older version
cannot use the result. So the first time a new version starts, before it
changes anything, it keeps a copy as
`/config/backups/before-update-<number>.db` (the newest three are kept) and
says so in the log.

An older version started on a database that a newer one has used stops at
once, changes nothing, and names the copy it can use. To go back for good,
restore that copy as described below; what was read and noted since the
update is not in it. To go forward again, start the newer version: nothing
was lost.

### A backup right now

- On the admin page, under "Backup", press "Download a backup"
  (`GET /api/backup` for scripts, administrators only).
- Or on the server: `docker compose exec books books-server backup`, which
  writes `/config/backups/manual-<date>-<time>.db`. Give a path to write elsewhere:
  `books-server backup /config/before-upgrade.db`. The server may be running.

A backup holds every account's password hash and reading history. Keep it as
private as the server.

### Restoring

1. Stop the server: `docker compose stop books`.
2. Restore the file (it must be somewhere the container can see, such as
   `/config`):

   ```sh
   docker compose run --rm books books-server restore /config/backups/books-2026-12-15.db
   ```

3. Start it again: `docker compose start books`.

The command checks that the file is an undamaged Earmark database from this
version of the server or an older one, and refuses otherwise without touching
anything. The database it replaces is kept as
`/config/backups/before-restore-<time>.db`, so a restore of the wrong file
can be undone the same way. A backup from an older version is brought up to
date when the server starts.

Devices keep working after a restore if they were signed in when the backup
was made; one that signed in later has to sign in again. What was read,
noted or deleted after the backup is not in it, but the devices still hold
their copies: the web reader notices that the server has gone back and
offers it everything it has, so that work returns the next time each device
is opened. Nothing is doubled by this, and what was deleted stays deleted on
the devices that did the deleting. (The rules an app follows are in
[api.md](api.md#after-a-restore).)

Moving to another machine is the same thing: install the server there, put
the backup in its `/config`, and restore it.
