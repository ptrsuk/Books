# HTTP API (version 1)

Everything is under `/api` (below the path of `BASE_URL`, if one is set).
Bodies are JSON. Times are integer **milliseconds since the Unix epoch**. Ids
are lowercase UUID strings.

## Conventions

**Authentication.** Every endpoint except `/api/health`, `/api/ready`, `/api/info`,
`/api/setup` and `/api/auth/login` needs a device token:

```
Authorization: Bearer bks_...
```

Where a browser cannot set that header (the requests made by `<img>`,
`<audio>` and `<video>` elements, and the WebSocket), `GET` and `HEAD`
requests may carry the token as an `access_token` query parameter instead:
`/api/editions/{id}/tracks/0?access_token=bks_...`. Requests that change
anything always need the header. Prefer the header wherever it can be set,
since URLs end up in logs and browser history. The server itself keeps the
query out of its own log and sends `Referrer-Policy: no-referrer`.

**Other origins.** A page served from somewhere other than the server may call
the API only if its origin is listed in the server's `CORS_ORIGINS` setting.
Cookies are never used.

**Errors** have one shape, with a matching HTTP status:

```json
{ "error": { "code": "bad_credentials", "message": "wrong user name or password" } }
```

| Status | `code` |
| --- | --- |
| 400 | `bad_request` |
| 401 | `unauthorized` (no or invalid token: sign in again), `bad_credentials` |
| 403 | `forbidden` (administrators only) |
| 404 | `not_found` |
| 409 | `conflict` |
| 429 | `too_many_requests` (too many failed sign-ins from this address) |
| 500 | `internal` |

JSON, pages and other text of a kilobyte or more are compressed when the
request says `Accept-Encoding: gzip` or `br` (most HTTP libraries do this by
themselves). Book files, tracks, covers and backups are never compressed, so
their `Content-Length`, `Range` and `ETag` answers describe the file itself.

## Server and accounts

### `GET /api/health`
`{"status": "ok"}`. Public. Says only that the server is running.

### `GET /api/ready`
Public. Whether the server can do its work:

```json
{ "status": "ok", "checks": { "database": "ok", "library": "ok", "data": "ok" }, "scanning": false }
```

`200` when every check is `ok`, otherwise `503` with `status`
`unavailable` and the failing check named: `library` is `missing`,
`unreadable` or `empty` (every library folder is empty although books are
on record, which is what an unmounted share looks like); `data` is
`not writable`; `database` is `failing` or `not answering`. `scanning` is
only information. The container's health check asks this, so `docker ps`
and Unraid show the container as unhealthy while something is wrong;
`docker inspect` shows which check.

### `GET /api/info`
Public. Call this first to check a server URL the user typed.

```json
{
  "name": "books-server", "version": "0.1.0", "api_version": 1,
  "needs_setup": false,
  "auth": { "password": true, "trusted_header": false, "oidc": null },
  "uploads": false, "abs_compat": false, "opds": false, "kosync": false,
  "metadata_lookup": false
}
```

`needs_setup` is true until the first account exists. `trusted_header` means a
sign-in without a password may succeed (see below). `oidc` is `null`, or
`{"name": "Example ID"}` when single sign-on is offered (see "Single sign-on"
below); show a "Sign in with Example ID" button then.

### `POST /api/setup`
Public, first run only: creates the administrator. Body
`{"username", "password", "display_name"?}`. Passwords are at least 8
characters. `201` with the user; `409` once any account exists.

### `POST /api/auth/login`
Body: `{"username", "password", "device_name"?, "platform"?}`.

```json
{
  "token": "bks_3f...",
  "device_id": "0193...",
  "user": { "id": "...", "username": "peter", "display_name": "Peter", "is_admin": true, "created_at": 1765763000000 }
}
```

Store the token securely (Keychain); it does not expire but can be revoked.
`device_name` is what the user sees in the device list.

If `auth.trusted_header` is true, send the request **without** `username` and
`password`: when a trusted proxy in front of the server has identified the
user, this returns a token the same way. On `401`, fall back to asking for a
password.

### Single sign-on (OpenID Connect)

Offered when `auth.oidc` in `/api/info` is not null. The server talks to the
provider itself; a client only opens a browser, gets a one-time code back and
swaps it for the same kind of device token as a password sign-in.

1. Make a random `code_verifier` (43 to 128 characters) and its
   `code_challenge`: the SHA-256 of the verifier, base64url without padding
   (the S256 rule of RFC 7636). Make a random `state` too.
2. Open in a browser (on iOS and macOS, `ASWebAuthenticationSession` with the
   callback scheme `books`):

   `GET /api/auth/oidc/start?return_to=books://oidc&state={state}&code_challenge={challenge}`

   `return_to` is where the browser ends up. It may be `books://...` (the
   apps), a path on the server such as `/` (its own pages; the path as the
   browser sees it, including any `BASE_URL` path), or an address the
   administrator listed in `OIDC_REDIRECTS`. `code_challenge` is required
   unless `return_to` is a path on the server. Anything else is `400`.
3. The person signs in at the provider and the browser arrives at
   `return_to` with `?code=...&state=...`, or with
   `?error=...&error_description=...&state=...` when it did not work. Check
   that `state` is yours. `error_description` is a sentence that can be shown
   as it is. `error` is one of `provider_refused` (cancelled or denied at the
   provider), `account_not_found`, `account_not_linked`, `account_mismatch`,
   `account_not_created`, `no_user_name` or `sign_in_failed`.
4. `POST /api/auth/oidc/token` with
   `{"code", "code_verifier", "device_name"?, "platform"?}`. The answer is the
   same as for `POST /api/auth/login`. The code works once and for two
   minutes; `400` if it is wrong, used or late.

`GET /api/auth/oidc/callback` is where the provider sends the browser between
steps 2 and 3; clients never call it. All three addresses are `404` when
single sign-on is off.

### `POST /api/auth/logout`
Revokes the current token. `204`.

### `GET /api/me`
`{"id", "username", "display_name", "is_admin", "device_id"}`.

### `PUT /api/me/password`
Body `{"current_password", "new_password"}`. Signs out every other device. `204`.

### `GET /api/devices`, `DELETE /api/devices/{id}`
The user's signed-in devices
(`[{"id", "name", "platform", "created_at", "last_seen_at", "current"}]`) and
signing one out (`204`).

### `GET /api/users`, `POST /api/users`, `DELETE /api/users/{id}`
Administrators only. `POST` body:
`{"username", "password", "display_name"?, "is_admin"?}`.

### `GET /api/backup`
Administrators only. Downloads a consistent copy of the server's database as
it is at that moment (SQLite, `application/vnd.sqlite3`). It contains every
account, so it is for the server's owner, not for the reading apps. Restoring
is done on the server: see "Backups" in [deployment.md](deployment.md).

## Library

A **work** is a title. It has one or more **editions**: an `epub`, a `pdf`
or an `audio` edition. Progress and annotations belong to an edition.

### `GET /api/works`
Every work that has at least one edition on disk.

Query: `q` (matches part of a title, author or series), `series` and
`author` (exact names, as listed by the endpoints below), `kind` (`epub` |
`pdf` | `audio`), `sort` (`title` default, or `added` for newest first), `limit`,
`offset`. Without `limit`, everything is returned; there is no upper bound
on `limit`. The order is fixed (by sort title, then id; for `added`, newest
first, then id), so pages fetched one after another with `limit` and
`offset` neither repeat nor skip a work as long as `library_version` in the
answers stays the same. If it changes between pages, start again.

```json
{
  "total": 1,
  "library_version": 12,
  "works": [{
    "id": "0193...", "title": "The Hobbit", "sort_title": "hobbit",
    "authors": ["J.R.R. Tolkien"],
    "series": "Middle-earth", "series_index": 1.0,
    "description": "...", "language": "en",
    "cover_edition_id": "0193...", "cover_version": 1765763000000, "locked": false,
    "created_at": 1765763000000, "updated_at": 1765763000000,
    "editions": [{
      "id": "0193...", "work_id": "0193...", "kind": "audio",
      "mime": "audio/mp4", "size": 312000000,
      "file_hash": "6ac6...", "duration_ms": 39600000, "pages": null,
      "narrators": ["Andy Serkis"],
      "publisher": null, "published": "2020", "identifier": null,
      "has_cover": true, "problem": null, "aligned_with": ["0193..."], "differs_from": [],
      "added_at": 1765763000000, "updated_at": 1765763000000
    }]
  }]
}
```

- `library_version` increases whenever a scan changes the index. Clients keep
  the last value they saw and refetch the list when it differs (it is also in
  every sync pull and announced over the WebSocket).
- `file_hash` changes when an edition's content changes: a downloaded copy
  with a different hash is out of date.
- Edition ids are stable across moves and renames of the files.
- `pages` is the number of pages of a PDF, `null` for other kinds.
- `locked` is true for an `"unreadable"` ebook that is copy-protected (DRM): say
  so instead of calling the file damaged. Servers from before it leave it out.
- `problem` is `null` for a usable book. `"unreadable"`: the file is empty,
  cut short, not what its name says, or the server is not allowed to open
  it (also an audiobook none of whose files
  can be read; its `duration_ms` is then `null` or 0 and it may have no
  tracks). `"damaged"`: some tracks of an audiobook cannot be read. Show
  such an edition as unavailable instead of offering to open or download
  it. Treat any other value as unusable too. The mark goes away when a scan
  finds the file replaced.
- `differs_from`: the ids of those that were compared and tell the book too
  differently to be kept in step with this one (a rewritten full-cast version,
  say). Say so, and let each keep its own place. A stored map with
  `"loose": true` puts a pair here instead of in `aligned_with`.
- `aligned_with`: the ids of the editions of the other form (the audiobook
  for an ebook, and the reverse) that this one has a read-and-listen map
  with; empty when there is none. Storing or removing a map raises
  `library_version`, so a client that refetches the list on that signal
  always knows where "Listen from here" can be offered, without asking per
  edition.
- This answer, and those of `GET /api/works/{id}` and
  `GET /api/editions/{id}`, carry an `ETag`. Send it back in `If-None-Match`
  to get `304` with no body when nothing changed.

### `GET /api/works/{id}`, `GET /api/editions/{id}`
One work (with its editions) or one edition, with two extra fields per edition:

```json
"tracks":   [{ "index": 0, "title": "Part 1", "size": 104000000, "duration_ms": 13200000, "mime": "audio/mpeg", "hash": "51b0..." }],
"chapters": [{ "index": 0, "title": "An Unexpected Party", "level": 0, "start_ms": 0, "href": null }]
```

- `tracks` (audio only): the files to play, in order. A single-file audiobook
  has exactly one track. A track's `hash` changes when that file's content
  changes, as `file_hash` does for the whole edition, so only the tracks
  that changed need downloading again (`null` for a file that could not be
  read). Track addresses have no file extension: take the type from `mime`
  here or from `Content-Type`, never from the address (FLAC, Opus and MP3
  tracks all look alike).
- `chapters`: for audio, `start_ms` is the offset from the start of the whole
  audiobook (across tracks). For EPUB, `href` is the resource path inside the
  book, with fragment, as in the table of contents. For PDF, `href` is
  `#page=N` (1-based). `level` is the nesting depth.

### `GET /api/search?q={words}&kind={kind}&limit={n}&offset={n}`

Search the whole library by title, author, series, narrator and description.

```json
{
  "results": [
    { "work": { ... }, "matched": ["title", "authors"] },
    { "work": { ... }, "matched": ["description"], "snippet": "…leaves his anarchist moon for the rich planet…" }
  ],
  "total": 2,
  "library_version": 12
}
```

- Every word typed must be found, in any of the fields, and each may be the
  beginning of a longer word, so it can be called on every keystroke:
  `mob dic` finds "Moby-Dick". Case, accents and punctuation do not matter
  (`emile zola` finds "Émile Zola").
- Results are ordered best first: a word in the title counts for most,
  then author, series, narrator, and least in the description.
- `work` is the same object as in `GET /api/works`. `matched` names the
  fields that hold the words (`title`, `authors`, `series`, `narrators`,
  `description`); `snippet` is there when the description is one of them.
- `kind` (`epub`, `pdf`, `audio`) keeps only works with such an edition.
  `limit` defaults to 30 (maximum 200).
- It answers in a few milliseconds whatever the size of the library; see
  the figures in [deployment.md](deployment.md).
- Not handled: languages written without spaces between words (Chinese,
  Japanese, Thai) match only from the start of a run of characters.

`GET /api/works?q=` remains, as a plain "contains" filter on title, author
and series for lists that are filtered in place.

### `GET /api/search/inside?q={words}&work_id={id}&limit={n}&each={n}`

What the books themselves say. All the words must be on the same page or so;
the last one may be half typed (from three letters). Words in `"quotes"` must
stand together. Capitals and accents make no difference.

```json
{
  "results": [
    {
      "work": { "id": "0193...", "title": "Moby-Dick", "...": "..." },
      "edition_id": "0193...", "kind": "epub", "count": 12,
      "places": [
        {
          "href": "OEBPS/ch042.xhtml", "offset": 10412, "fraction": 0.31,
          "chapter": "The Whiteness of the Whale",
          "text": "…it was the whiteness of the whale that above all things…",
          "marks": [[12, 9], [29, 5]]
        }
      ]
    }
  ],
  "more": false,
  "waiting": 0
}
```

- `limit` is how many books (default 20, at most 100) and `each` how many
  places in each (default 3, at most 200). `count` is all the places in the
  book. `work_id` looks in one work only.
- `href` is a chapter's file, or `page=12` in a PDF; `offset` counts UTF-16
  units into its text, as in `textOffset`. `marks` are start and length in
  `text`, counted the same way.
- The server reads the books for this in the background, into a file of its
  own (`search.db`) that is not in the backups and can be deleted: it is made
  again. `waiting` is how many books it has yet to read.

### `GET /api/series`, `GET /api/authors`

The series and authors that have books on disk, alphabetically:
`[{"name": "Discworld", "works": 41}]`. Pass a `name` back as `series=` or
`author=` on `GET /api/works`.

### `GET /api/series/{name}`

One series with its books in reading order: by `series_index`, then the
books without a number by title. The name is matched without regard to
case; encode it as a path segment. `404` when no book on disk is in it.

```json
{ "name": "Discworld", "works": [ { ... }, { ... } ] }
```

Each entry of `works` is the same object as in `GET /api/works`. An app
that already holds the whole library can build the same list itself with
that ordering.

### Correcting metadata (administrators)

`PATCH /api/works/{id}` changes only the fields in the body: `title`,
`sort_title`, `authors` (list), `series`, `series_index`, `description`,
`language`. `series`, `series_index`, `description` and `language` accept
`null` to clear them. Returns the work.

An edited work is `locked`: scans no longer overwrite its details. Send
`{"locked": false}` to hand it back to the scanner (the next forced scan
restores the files' own metadata).

`PUT /api/editions/{id}/work` with `{"work_id": "<work>"}` attaches an
edition to another work, for example an audiobook whose title differs from
its ebook's. `{"work_id": null}` splits it out into a new work of its own. That work
takes its title, author, series and description from the edition's own
file, as a scan would have read them.
Returns the work the edition now belongs to. The edition stays where it was
put through later scans; `DELETE /api/editions/{id}/work` lets the scanner
group it again.

`POST /api/works/{id}/merge` with `{"work_ids": ["<work>", ...]}` joins
duplicates: every edition of the listed works moves to the work in the
address and stays there through later scans, and the listed works are gone
(`404` from then on). The work in the address keeps its own details; the
others fill in what it lacks (series, description, language). Each person's
shelf, rating and collections follow, unless they already had a shelf or
rating for the work that stays. Returns that work. `400` when `work_ids` is
empty, names only the work itself, or names a work that does not exist. To
undo, split an edition out again with `PUT /api/editions/{id}/work`; an
ebook and an audiobook parted that way are not joined again by a scan or
suggested as a pair.

### Books and audiobooks that belong together (administrators)

A scan joins an ebook and an audiobook by itself when title and author
agree, and the EPUB and the PDF of a book likewise. The likely ones it
leaves alone are offered here.

- `GET /api/pairs/suggestions`: `{"suggestions": [{"ebook", "audiobook",
  "form", "confidence", "reason"}]}`, the surest first. With `?forms=all`
  it also has EPUBs and PDFs that look like one book: `form` is then `"pdf"`
  and `audiobook` is the PDF's work; otherwise `form` is `"audio"`. `ebook` and `audiobook` are
  works as in `GET /api/works`, `confidence` runs from 0 to 1, and `reason`
  is a short sentence without its full stop. To accept one, merge the
  audiobook's work into the ebook's (`POST /api/works/{ebook}/merge`).
- `POST /api/pairs/refuse` with `{"ebook_work_id", "audiobook_work_id"}`:
  they are different books. `204`; the pair is not suggested again and no
  scan joins it. Merging the two later takes the refusal back.

### Looking a work up online (administrators)

Only with `METADATA_LOOKUP=openlibrary` (`"metadata_lookup": true` in
`/api/info`); `400` otherwise. The server then fills in missing descriptions
and covers from [Open Library](https://openlibrary.org) by itself after each
scan, so clients need do nothing. `POST /api/works/{id}/lookup` (no body)
does it for one work now, also when it was tried before or the work is
locked. It fills blanks only and never changes a title, author or series.

```json
{ "matched": "/works/OL102749W", "description": true, "cover": false, "work": { ... } }
```

`matched` is the Open Library record that was taken, or `null` when none had
the same main title and author. `description` and `cover` say what was
filled in. `502` with code `unavailable` when Open Library could not be
reached.

### Covers
`GET /api/works/{id}/cover` and `GET /api/editions/{id}/cover`. Always JPEG.
Add `?size=thumb` for a version at most 400 px on its long side; the full
version is at most 1600 px. `404` if there is no cover. Responses are
cacheable for a day and support `If-Modified-Since` and `ETag`.

A work's `cover_version` changes whenever the picture behind its cover
does. Add it to the address (`/api/works/{id}/cover?v=<cover_version>`) or
key your own cache on it, so that a kept copy is not shown after a change.

`PUT /api/works/{id}/cover` (administrators) gives a work a cover of your
choosing. The request body is the picture itself, not a form: JPEG, PNG,
WebP or GIF, at most 20 MB. `200` with the work; `400` when the body is not
a picture the server can read. The picture stays through every later scan.
It is kept as the cover of the work's book edition (`cover_edition_id`), so
`GET /api/editions/{id}/cover` shows it too.

`DELETE /api/works/{id}/cover` (administrators) goes back to the cover the
files carry. `200` with the work. The chosen picture is dropped at once and
a scan starts; when it has read the files again their own cover is back and
`cover_version` and the library version change once more. Until then the
work may have no cover, or the cover of its other edition.

### Files
- `GET /api/editions/{id}/file`: the EPUB or PDF, or a single-file audiobook.
  A comic (CBZ) is handed out as a PDF with a picture on each page: its
  edition has kind `pdf` and the `size` of that PDF. A manga's PDF says, in
  its viewer preferences, that it is read from right to left (`/Direction /R2L`).
  A Kindle book (MOBI, AZW, AZW3, PRC), FictionBook or plain text file is handed
  out as an EPUB: its edition has kind `epub` and the `size` of that EPUB.
- `GET /api/editions/{id}/tracks/{index}`: one audio track.

Both support `Range` requests (`206` with `Content-Range`, and
`Accept-Ranges: bytes` on every answer), `HEAD`, `If-Modified-Since`, and an
`ETag` with `If-None-Match` and `If-Range`, so they work for streaming,
seeking and resumable background downloads. The token goes in the
`Authorization` header as usual.

To resume a download, send `Range: bytes=<bytes you have>-` together with
`If-Range: <the ETag you were given>`. The answer is `206` with the rest if
the file is still the same, or `200` with the whole file if it changed. The
tag is made from the file's size and time of last change, so it survives
server restarts and rescans, and changes when the file is replaced.

Both answer with `Cache-Control: private, no-cache`: a browser may keep its
copy but asks with `If-None-Match` before using it, and gets `304` while the
file is unchanged.

### Alignment maps

A map between the text of an ebook edition and the audio of an audiobook
edition, used to switch between reading and listening at the same place.
Maps are shared by all users and are produced by an alignment tool, not by
the reader apps. The server stores them without interpreting them: `format`
names the layout of `map`, so a reader can tell whether it understands it.
The layout made by this repository's tool is `books-align-1`, described in
[alignment.md](alignment.md).

- `GET /api/editions/{id}/alignments`: the maps that involve an edition,
  without their contents:
  `[{"ebook_edition_id", "audio_edition_id", "format", "size", "updated_at"}]`.
- `GET /api/alignments/{ebook_edition_id}/{audio_edition_id}`: one map:
  `{"ebook_edition_id", "audio_edition_id", "format", "updated_at", "map"}`.
- `PUT` on the same path (administrators), body `{"format", "map"}` with
  `map` any JSON up to 64 MB: store or replace. `204`.
- `DELETE` on the same path (administrators). `204`.

### The same place in another file of the book

`GET /api/editions/{id}/place?from={edition}&...`: where a place in the
edition `from` is in the edition `{id}` of the same title, such as the page
of the PDF that has the words the EPUB was left at. The server finds the
words themselves, so it works whatever the two are cut into.

- `href` with `offset` (characters into the chapter, counted as in alignment
  maps) or `progression` (0 to 1 through it). For a PDF `href` is
  `page={n}`, counted from 1.
- `percent`: how far through the book, 0 to 1, for when that is all there is
  or `href` is not in the book.

```json
{ "href": "OEBPS/p3.xhtml", "offset": 1204, "progression": 0.31, "percent": 0.57, "exact": true }
```

`exact` is false when the words were not found and the place is only as far
through the book. `404` when the two are not of one title, or the words of
`{id}` cannot be read. Apps ask this when a book is opened in one form after
it was last read in the other, and show one progress for both.

### Jumping between reading and listening

`GET /api/alignments/{ebook_edition_id}/{audio_edition_id}/position` answers
"where is this in the other one?" from a stored `books-align-1` map, so an
app does not have to download and search the map itself.

- `?audio_ms=754000`: the sentence being spoken at that time. Open the book
  there.
- `?href=OEBPS/ch3.xhtml&progression=0.42`: the sentence at that place in the
  book (`href` and `locations.progression` of the reader's locator). Play
  from its time.

Both answer with the start of one sentence:

```json
{ "matched": true, "href": "OEBPS/ch3.xhtml", "progression": 0.4187,
  "audio_ms": 751320, "distance": 2680, "distance_unit": "ms",
  "confident": true }
```

- `audio_ms` is counted from the start of the whole audiobook, as
  `position_ms` in an audio locator. `progression` is within the chapter.
- `distance` is how far the place you asked about lies from the start of
  that sentence, and `distance_unit` says in what: `"ms"` when you asked by
  time (`audio_ms`), `"chars"` (characters of chapter text) when you asked
  by place (`href` and `progression`). It is normally small (one sentence).
- `confident` is the server's verdict on that distance: `true` up to 60
  seconds or 3,000 characters. `false` means you asked about a stretch that
  could not be lined up, such as unread notes or the recording's credits:
  offer the jump with a warning, or not at all. Apps need not keep
  thresholds of their own.
- `{"matched": false, "confident": false}`: nothing is lined up there (before the first sentence
  of the recording, or a chapter that is not in the recording).
- `404`: no map for this pair. `409`: the stored map is in a layout the
  server cannot read (fetch it and use it yourself). `400`: `href` is not a
  chapter of the book.

To offer the switch, look at `aligned_with` on the edition (in
`GET /api/works` and the detail answers); `GET /api/editions/{id}/alignments`
gives the maps' formats and sizes.

### Alignment jobs

Maps are made by the aligner, a worker that the server runs itself, or that
runs on another computer (see [alignment.md](alignment.md)). Administrators queue the work; the
worker takes it from there. All of these need an administrator's token.

- `POST /api/alignments/jobs` with `{"ebook_edition_id", "audio_edition_id"}`
  queues one pair (the first an EPUB or a PDF), or with `{"missing": true}`
  every ebook and audiobook of the same work that have no map yet (a PDF only
  where the work has no EPUB). `201` with
  `{"jobs": [...]}`. A pair that is already waiting or running is not queued
  twice.
- `GET /api/alignments/jobs`: `{"jobs": [...], "aligner_seen_at": ms,
  "aligner": {"preparing": false, "problem": null}}`,
  newest first. `aligner_seen_at` is when an aligner last asked for work, or
  `null` when none has since the server started. `aligner` is the one built
  into the server (`null` when it is off): `preparing` while it fetches its
  speech model, `problem` a sentence when it cannot work for now.
  `GET /api/alignments/jobs/{id}`: one job. `DELETE` removes it; a pair whose
  unfinished job was removed is not taken up again until someone queues it.

A job is `{"id", "ebook_edition_id", "audio_edition_id", "status",
"progress", "message", "worker", "created_at", "started_at", "heartbeat_at",
"finished_at"}`; `status` is `queued`, `running`, `done` or `failed`,
`progress` runs from 0 to 1, and `message` says what it is doing or why it
failed.

For workers:

- `POST /api/alignments/jobs/claim` with `{"worker": "a name"}`: the oldest
  waiting job, now `running`, or `204` when there is none. A running job
  whose worker has been silent for 15 minutes is handed out again. With
  `"auto": true` and nothing waiting, the server queues a pair that has never
  been tried (books someone has begun first) and hands out that. PDFs are
  only given to a worker that says `"pdf": true`.
- `POST /api/alignments/jobs/{id}/progress` with `{"progress", "message"}`:
  report at least every few minutes. `409` means the job is no longer yours
  (it was removed): stop.
- Store the map with `PUT /api/alignments/{ebook}/{audio}`, then
  `POST /api/alignments/jobs/{id}/finish` with `{"message"}`, or with
  `{"error": "why"}` if it failed.

### Scanned PDFs

- `GET /api/editions/{id}/scan`: the words of a PDF whose pages are pictures,
  `{"pages": [{"page": 12, "lines": [["the words", x, y, width, height]]}]}`.
  Pages count from 1; places are fractions of the page from its top left. Pages
  without words are left out. `404` for a PDF that has words of its own, or has not
  been read yet.

For workers, administrators only:

- `POST /api/scans/claim` with `{"worker": "a name"}`: a PDF nobody has looked
  at, as `{"edition_id"}`, or `204`.
- `PUT /api/scans/{edition_id}` with `{"pages": [...]}` as above, with
  `{"pages": null}` if it has words of its own, or with `{"error": "why"}`.

### `POST /api/library/upload?path={relative path}`

Administrators only. On by default; `"uploads": false` in `/api/info` means
the server runs with `UPLOADS_ENABLED=false`. When the library folder is
mounted read-only the answer is `403` with a message that says so. The request body
is the file itself; `path` says where it goes below the library folder, for
example `Jane Austen/Emma/Emma.epub`. `201` with `{"path", "size"}`, and a
scan starts shortly after.

- Allowed types: books and audio, plus the cover images and metadata files
  the scanner reads beside them.
- `409` if the file exists; add `&overwrite=true` to replace it.
- `400` for paths that are absolute, contain `..` or hidden names, or have
  another file type. `403` if uploads are off or the library is read-only.
- `413` (`too_large`) if the file is bigger than the server's `UPLOAD_MAX_MB`
  (8 GB unless changed).

### `DELETE /api/editions/{id}`

Take a book out of the library (administrators). Offer it wherever
`/api/info` says `"uploads": true`; with `UPLOADS_ENABLED=false`, or a
library folder the server cannot write to, the answer is `403` with a
message that says which.

Nothing is deleted. The file moves to `.removed/<date-time>/` inside its
library folder, under the path it had, where scans pass it by. For an
audiobook in several files only those files move; an ebook, cover or
metadata file in the same folder stays. `200`:

```json
{ "moved_to": ".removed/2026-12-17-123456", "files": 1 }
```

The edition leaves `/api/works` at once (`library_version` changes); a work
with no other edition goes with it. Reading positions, notes, shelves and
collections are kept on the server, and the book returns with all of them,
under the same ids, when someone moves the file back and a scan runs. Apps
should say so when asking for confirmation ("moved to the server's removed
folder, not deleted"), and need do nothing with their own rows.

### `GET /api/library/scan`, `POST /api/library/scan`
`GET`: `{"running", "last_started_at", "last_finished_at", "last_error",
"last_summary"}`. `POST` (administrators): start a scan now, `202`. Add
`?force=true` to re-read files that have not changed (a forced rescan).

### `GET /api/library/problems`
Administrators: the books that are in the library but cannot be used, so
someone can replace the files.
`{"problems": [{"edition_id", "work_id", "title", "kind", "path", "problem", "locked"}]}`,
with `problem` and `locked` as on editions and `path` as the server sees it.

## Sync

Clients are offline-first. Every change is written locally and queued; when
the server is reachable the client **pushes** its queue, then **pulls**
everything that changed since the last sequence number it saw.

### Rows

**Progress**, one per user per edition:

```json
{
  "edition_id": "0193...",
  "locator": { "href": "OEBPS/ch3.xhtml", "locations": { "progression": 0.4, "totalProgression": 0.21 } },
  "percent": 0.21,
  "finished": false,
  "updated_at": 1765763000000
}
```

- `locator` is any JSON object, stored and returned untouched. For books, use
  the Readium Locator, with `href` as the resource's path from the root of the
  EPUB (`OEBPS/ch3.xhtml`) and, for reflowable EPUBs, positions counted the
  Readium way (one per 1024 bytes of each resource as stored in the archive).
  `locations.textOffset` is optional: how many characters into the chapter's
  text the page begins, with each run of white space or block break counted
  as one (as `tools/align/align.py` counts). A client that knows it opens at
  those words, whatever the size of its text, and falls back to `progression`.
  For a PDF, put the 1-based page in `locations.fragments` as `page=N` and in
  `locations.position`. For audio, use
  `{"type": "audio", "position_ms": <offset in the whole audiobook>, "track": <index>, "track_position_ms": <offset in that track>}`.
- `percent` is 0.0 to 1.0. `updated_at` is the **device's** clock when the
  user was at that position.

**Annotation**, with an id the client makes up (a UUID), so creating offline
never collides:

```json
{
  "id": "6f1c2a3e-0b7d-4c1a-9a51-2f0d6f0c9b11",
  "edition_id": "0193...",
  "kind": "highlight",
  "locator": { "...": "..." },
  "text": "optional note text", "color": "yellow",
  "created_at": 1765763000000, "updated_at": 1765763000000,
  "deleted": false
}
```

`kind` is `highlight`, `note` or `bookmark`. To delete, push the row with
`deleted: true` and a new `updated_at`; deleted rows stay on the server so
the deletion reaches every device.

The server stores `locator`, `text` and `color` as given. So that every app
draws the same thing, clients follow these conventions:

- A `highlight` has no note. A `note` is a highlight with a note in `text`.
  A `bookmark` marks a page and may have neither.
- `color` is one of `yellow`, `green`, `blue`, `pink`, `purple`. Treat an
  unknown value as `yellow`.
- An EPUB highlight's locator names the chapter (`href`, as for progress),
  where the quote starts (`locations.progression`, `position`,
  `totalProgression`) and the quote itself in `text`:
  `{"highlight": "<the words>", "before": "<up to 48 characters before>", "after": "<up to 48 after>"}`.
  The quote is found again by its text, so it survives a change of font or
  screen. A `title` (the chapter's name) is there for lists.
- A bookmark's locator is a progress locator, with a `title`, and for an EPUB
  `locations.textOffset` and the page's first words in `text.highlight`. The
  name a person gives it goes in the annotation's `text`.
- A PDF highlight's locator is the PDF progress locator for its page
  (`href`, `locations.fragments: ["page=N"]`, `locations.position`), the
  marked words in `text.highlight`, and where to draw it in `rects`: a list
  of `[x, y, width, height]`, each a fraction (0 to 1) of the page as
  displayed upright, measured from its top-left corner. Fractions keep a
  mark in place at any zoom and on any screen. An optional `style` of
  `highlight` (default), `underline` or `strikethrough` says how to draw it.
  `title` is `"Page N"`. The mark is drawn from the boxes, not found again by
  its text. Early builds wrote the boxes as `locations.rects` instead, in PDF
  points from the bottom-left of the page; apps should still read that form
  when `rects` is missing, and may write it alongside `rects`.

**Collection**, a user-made shelf, also with a client-made UUID. Membership
is part of the record, so reordering or adding a title means pushing the
whole collection again:

```json
{
  "id": "9f1c2a3e-0b7d-4c1a-9a51-2f0d6f0c9b11",
  "name": "To read",
  "work_ids": ["0193...", "0193..."],
  "created_at": 1765763000000, "updated_at": 1765763000000,
  "deleted": false
}
```

`work_ids` is kept as sent, in order. Skip ids you cannot find in the
library (the book may have been removed).

**Ink**, a drawing over one page of a PDF, one per user per page:

```json
{
  "edition_id": "0193...", "page": 12,
  "format": "pencilkit",
  "data": "<base64 of the drawing>",
  "updated_at": 1765763000000,
  "deleted": false
}
```

`page` is 0-based. `format` defaults to `pencilkit`. A drawing may be up to
8 MB. The canvas is the page: one canvas point is one PDF point, with the
origin at the top-left of the upright page, so a drawing lines up on every
device. `preview` is optional: a transparent PNG of the drawing (base64, up
to 2 MB) covering the whole page, which lets apps that cannot read `format`
(the web reader cannot read PencilKit) still show the handwriting. Send it
again with every change; a push without one clears it. To erase a page, push `deleted: true` (no `data` needed). Ink rows
**returned** by the server never include `data`; they carry `size` instead,
and `preview_size` (0 when there is no preview), and the drawing is fetched
separately (see below), so pulls stay small.

**State**, what a person says about a book as a whole, one per user per
work:

```json
{
  "work_id": "0193...",
  "status": "want",
  "rating": 4.5,
  "finished_at": 1765791000000,
  "updated_at": 1765792500000
}
```

- `status` is `want` (to read), `reading`, `finished`, `dropped` (given
  up, keep it out of "continue"), or `null` for no shelf.
- `rating` is 0.5 to 5 in half stars, or `null`. `finished_at` is optional.
- The row is replaced as a whole: send every field each time. To clear
  everything, push `status: null, rating: null`.
- Nobody has to press a button for the ordinary case. Which shelf a book
  is on comes from this row **and** the positions (see
  [Home shelves](#home-shelves) for the rule), so a book that is being read
  is "reading" and one read to the end is "finished" without any state row.
  Push a state only for what reading cannot tell: wanting a book, giving one
  up, marking one finished or unfinished by hand, a rating.

**Session**, one unbroken stretch of reading or listening on one device.
The reading stats (see [Reading stats](#reading-stats)) are sums over these:

```json
{
  "id": "5b1c9e0a-...",
  "edition_id": "0193...",
  "kind": "read",
  "started_at": 1765791000000,
  "duration_ms": 1500000,
  "chars": 24000, "chars_ms": 1100000,
  "day": "2026-12-15",
  "updated_at": 1765792500000,
  "deleted": false
}
```

- `id` is a UUID made by the client. `kind` is `read` (EPUB, PDF) or
  `listen` (audio).
- `duration_ms` is time by the clock on the wall, with pauses left out: an
  hour of listening at double speed is an hour. At most 24 hours.
- `chars` and `chars_ms` are optional: how much text was on the pages that were
  read at a steady pace, and how long they took, for words a minute.
- `day` is the date **on the reader's device** when the session began, so
  that an evening's reading counts for that evening wherever the server
  is. It must be within a day of the date in UTC; left out, the UTC date is
  used.
- How to keep one: start a session when reading or playing starts, and push
  the same `id` again with a longer `duration_ms` and a newer `updated_at`
  every minute or so and when it ends, so a crash loses little. Start a new
  session after a pause of more than about five minutes, when the book
  changes, and at midnight on the device (so each day gets its own time).
  Do not count time while the app is in the background with nothing
  playing, or while a page has been left open untouched for several
  minutes.
- Sessions come back in pulls like every other row, so an app that wants to
  draw its own charts offline has the facts; an app that only shows totals
  can ignore them and ask the stats endpoints.
- If the book later leaves the library the session stays, with
  `edition_id: null`, and its time still counts.

Rows returned by the server also carry `server_updated_at` and `device_id`
(the device that wrote them).

### The merge rule

For each pushed row, compared with the stored row of the same key:

1. `updated_at` more than 24 hours ahead of the server clock: **rejected**
   (`clock_too_far_ahead`).
2. No stored row, or `updated_at` greater than the stored one: **applied**.
3. Otherwise (older or equal): **stale**; the stored row is kept.

The rule is pinned by [`shared/sync-vectors.json`](../shared/sync-vectors.json),
which every implementation must pass.

### `POST /api/sync/push`

```json
{ "progress": [ ... ], "annotations": [ ... ], "collections": [ ... ], "ink": [ ... ], "sessions": [ ... ], "states": [ ... ] }
```

Every list is optional. At most 2000 rows and 48 MB per request. Each row is judged on its own; one bad row
never fails the batch.

```json
{
  "seq": 42,
  "progress":    [{ "id": "<edition_id>", "status": "applied", "current": { ... } }],
  "annotations": [{ "id": "<annotation id>", "status": "rejected", "reason": "unknown_edition" }],
  "collections": [{ "id": "<collection id>", "status": "applied", "current": { ... } }],
  "ink":         [{ "id": "<edition_id>:<page>", "status": "applied", "current": { ... } }],
  "sessions":    [{ "id": "<session id>", "status": "applied", "current": { ... } }],
  "states":      [{ "id": "<work id>", "status": "applied", "current": { ... } }]
}
```

- `status` is `applied`, `stale` or `rejected`. In all three cases the row
  can leave the client's queue: retrying will not change the answer.
- `current` is the row the server now holds. After `stale`, the client should
  adopt it. For progress this is the moment to ask "Jump to 62% from your
  iPad?" rather than silently moving the reader, when `current` came from
  another device.
- `reason` (rejected only): `clock_too_far_ahead`, `invalid_timestamp`,
  `unknown_edition`, `percent_out_of_range`, `locator_not_an_object`,
  `locator_too_large`, `text_too_large`, `id_not_a_uuid`, `unknown_kind`,
  `id_in_use`, `name_invalid`, `too_many_works`, `page_out_of_range`,
  `data_missing`, `data_not_base64`, `data_too_large`, `unknown_format`,
  `duration_invalid`, `started_at_invalid`, `day_invalid`, `unknown_status`,
  `rating_invalid`, `unknown_work`.
- Pushing is idempotent: sending the same batch twice is harmless.

### `GET /api/sync/pull?since={seq}&limit={n}`

Everything of the user's that changed after `since` (use `0` the first time),
each row once in its latest state, including rows this device pushed.

```json
{
  "progress": [ ... ], "annotations": [ ... ], "collections": [ ... ], "ink": [ ... ],
  "sessions": [ ... ], "states": [ ... ],
  "seq": 42, "has_more": false, "library_version": 12,
  "history": "5c0f7a52-..."
}
```

Store `seq` and pass it as `since` next time. While `has_more` is true, pull
again straight away. `limit` defaults to 500 (maximum 2000).

`history` names the line of history that `seq` counts along. Store it with
`seq`.

### After a restore

A server restored from a backup, or set up afresh on the same address, has
lost what was synced after the backup was made, while the devices still hold
it. A device can tell in two ways, and should act on either:

- `history` differs from the one stored with its `seq` (the reliable sign);
- a pull answers with a `seq` lower than the `since` it was asked with (the
  server never does this otherwise; it is the only sign from servers older
  than `history`).

What a device then does:

1. Forget `seq` (pull from `0`) and store the new `history`.
2. Merge what the pull returns by the usual rule: a row the device holds
   with a newer `updated_at` stays as the device has it.
3. Push every row it holds, of every kind, not only its queue, and
   **including rows it holds as deleted**. This is what brings back the
   reading, notes and deletions made since the backup.

The server makes this safe to do from every device, in any order and more
than once: rows are matched by their ids and merged by the rule above, so a
row offered twice is `stale` the second time and nothing is doubled; a
deleted row offered as deleted stays deleted, and an older live copy from
another device cannot bring it back, because the deletion is the newer
write. Two limits follow from the same rule. A device that keeps no record
of what it deleted cannot pass the deletion on, so the backup's copy of that
row returns. And a row for a book that is no longer in the library is
rejected by itself (`unknown_edition`), like any other.

After a restore the server's numbering jumps ahead by a million, so a
device that takes no notice of any of this still receives every change made
from then on; it just does not give back what it holds.

A device whose clock is more than a day ahead has its rows rejected
(`clock_too_far_ahead`). It should keep them and offer them again once its
clock is right, rather than drop them.

### `GET /api/editions/{id}/ink/{page}`

The signed-in user's drawing for one page, as the raw bytes that were pushed
(`application/octet-stream`, with the format in an `X-Ink-Format` header).
`404` if the page has no ink. Use the ink rows from a pull to know which
pages to fetch and when one has changed.

### `GET /api/editions/{id}/ink?pages=0,1,2`

Several pages at once (up to 200 page numbers), for opening a book with ink
on many pages:

```json
{ "pages": [{ "page": 0, "format": "pencilkit", "updated_at": 1765763000000, "data": "<base64>" }],
  "more": [] }
```

Pages without ink are left out. `data` is base64, as in a push. When the
drawings add up to more than about 16 MB the answer stops early and `more`
lists the pages still to ask for.

### `GET /api/editions/{id}/ink/{page}/preview`

The PNG preview of that page's drawing (`image/png`). `404` if the page has
no ink or it was pushed without a preview.

### `GET /api/editions/{id}/annotations`

Everything the signed-in user has marked in one book, for a notes screen or
for a client that does not keep a local copy:
`{"annotations": [...], "ink": [...]}`. Annotations are in reading order
(by page and height on the page for a PDF, by time for audio, by
`totalProgression` otherwise) and deleted ones are left out. `ink` lists the
pages with a drawing, without the drawings.

### `GET /api/editions/{id}/annotations/export`

The same as a Markdown document (`text/markdown`): quotes, notes, where each
one is, bookmarks, and which pages have handwriting.

### `GET /api/annotations/summary`

The books the user has marked up, most recently changed first:
`[{"edition_id", "highlights", "notes", "bookmarks", "ink_pages", "updated_at"}]`.

### Reading stats

How long the signed-in user has read and listened, worked out from their
sessions (see Rows above) whenever asked, so every device shows the same
figures once it has synced. All times are milliseconds.

#### `GET /api/stats?from={day}&to={day}&today={day}`

```json
{
  "from": "2026-11-16", "to": "2026-12-15",
  "total": { "read_ms": 3900000, "listen_ms": 3300000, "sessions": 5, "days": 3, "words_a_minute": 238 },
  "days": [
    { "day": "2026-12-13", "read_ms": 1800000, "listen_ms": 0 },
    { "day": "2026-12-14", "read_ms": 1200000, "listen_ms": 2700000 },
    { "day": "2026-12-15", "read_ms": 900000,  "listen_ms": 600000 }
  ],
  "books": [
    { "work_id": "0193...", "title": "Moby-Dick", "read_ms": 3900000, "listen_ms": 2700000, "last_at": 1765791000000 }
  ],
  "streak": { "current": 3, "longest": 3, "last_day": "2026-12-15" },
  "goals": { "minutes_a_day": 20, "books_a_year": 12, "today_ms": 1500000, "days_met": 3, "books_this_year": 9 }
}
```

- Days are dates like `2026-12-15`. `today` is the date on the device now
  (default: the date in UTC); `to` defaults to `today` and `from` to 30
  days ending at `to`. For all time, pass `from=1970-01-01`.
- `days` lists only days with any time, oldest first; draw the quiet days
  as gaps.
- `books` are the works read or listened to in the range, the most time
  first; the ebook and the audiobook of one work are one book. A book that
  has left the library appears once with `work_id` and `title` `null`.
- `words_a_minute` is how fast the person reads, from the pages that were
  timed: `null` until there are two minutes of them.
- `streak` is over all time, not the range: days in a row with any reading
  or listening. `current` is still alive when today has nothing yet but
  yesterday had.

- `goals` are the person's own, `null` where they have none. `days_met` is how
  many days in a row the daily one was met, up to today or yesterday.
  `books_this_year` counts what stands as finished since 1 January.

#### `PUT /api/stats/goals`

`{"minutes_a_day": 20, "books_a_year": 12}`. Sets both; one left out or `null`
is taken away. Answers `204`.

#### `GET /api/works/{id}/stats`

All the time spent on one book:

```json
{
  "work_id": "0193...",
  "read_ms": 3900000, "listen_ms": 2700000, "sessions": 4,
  "first_at": 1765618200000, "last_at": 1765791000000, "words_a_minute": 238,
  "days": [ { "day": "2026-12-13", "read_ms": 1800000, "listen_ms": 0 } ],
  "editions": [
    { "edition_id": "0193...", "kind": "audio", "read_ms": 0, "listen_ms": 2700000 },
    { "edition_id": "0193...", "kind": "epub", "read_ms": 3900000, "listen_ms": 0 }
  ]
}
```

`first_at` and `last_at` are when the first and the last session began
(`null` when there is none).

#### `GET /api/stats/sessions`, `DELETE /api/stats/sessions`

The sessions behind the figures, and a way to take many back at once (test
runs, a timer that was left going). Both take the same filters, all
optional: `from` and `to` (days), `device_id` (a device id, or `current`
for the one asking) and `edition_id`.

- `GET` lists them newest first: `{"sessions": [ ... ]}` (`limit` defaults
  to 200, maximum 2000).
- `DELETE` marks every matching session deleted and answers
  `{"deleted": 3}`. With no filter at all it is refused unless `all=true`
  is given. The deletions reach the person's other devices through the next
  pull like any change, and win over a copy a device still holds, so the
  time is gone from every total and streak. For example, an app's tests can
  finish with `DELETE /api/stats/sessions?device_id=current`.

### Home shelves

What an app opens on. Everything here is for the signed-in user.

#### `GET /api/home?limit={n}`

The first `limit` (default 12) of each shelf in one answer:

```json
{
  "continue":       { "items": [ ... ], "total": 3 },
  "next_in_series": { "items": [ ... ], "total": 2 },
  "recently_added": { "items": [ ... ], "total": 412 },
  "finished":       { "items": [ ... ], "total": 57 },
  "want":           { "items": [ ... ], "total": 9 },
  "library_version": 12
}
```

Each item:

```json
{
  "work": { ... },
  "status": "reading",
  "rating": null,
  "at": 1765791000000,
  "progress": [
    { "edition_id": "0193...", "kind": "audio", "percent": 0.40, "finished": false, "updated_at": 1765791000000 },
    { "edition_id": "0193...", "kind": "epub",  "percent": 0.25, "finished": false, "updated_at": 1765700000000 }
  ]
}
```

- `work` is the same object as in `GET /api/works`.
- `progress` holds the person's positions in the work's editions, newest
  first: the first is the one to offer as "Continue reading" or "Continue
  listening" (by its `kind`). Fetch the full position (the locator) from
  sync as usual.
- `continue` is ordered by when the book was last read or listened to,
  `finished` by when it was finished, `want` by when it was added to the
  list, `recently_added` by when the library got it. `at` is that time.
- `next_in_series` holds the next book of every series the person has
  finished a book of, the most recently finished series first; `at` is
  when the book before it was finished. The rule is below.
- `status` is where the book stands (`want`, `reading`, `finished`,
  `dropped` or `null`), `rating` the person's rating if any.

#### `GET /api/shelves/{name}?limit={n}&offset={n}`

One whole shelf, a page at a time: `continue`, `next_in_series`,
`recently_added`, `finished`, `want` or `dropped`. Answers `{"items": [ ... ], "total": n}`
with the same items (`limit` up to 200).

#### Which book is next in a series

One rule, so that the apps can apply it offline. Take a series' books in
reading order (`series_index`, then the books without a number by title;
series names compared without regard to case) and where each stands for the
person (the rule below). Find the last book that is finished. The next book
is the first one after it that is untouched or wanted. A dropped book is
passed over. If a book being read comes first, there is no next book: it is
on `continue` already. A series with no finished book offers nothing.

#### Which shelf a book is on

One rule, so that the apps can apply it offline to what they have synced
and agree with the server:

1. Take the person's newest position among the work's editions. It says
   **finished** if its `finished` is true, **reading** if its `percent` is
   above 0, otherwise nothing.
2. With no state row, or one whose `status` is `null`, that is the answer.
3. A state of `finished` stands whatever is read afterwards.
4. Any other state (`want`, `reading`, `dropped`) stands, except that
   reading moves a book forward: a position **newer than the state** that
   says finished makes it finished, and one that says reading turns `want`
   or `dropped` into reading.

So opening a wanted book starts it, reaching the end finishes it, and
nothing but the person's own word moves a book back.

### `GET /api/sync/ws` (WebSocket)

While the app is open, the server says when to pull. Authenticate with the
`Authorization` header, or `?access_token=` where headers cannot be set
(browsers). The server sends JSON text messages; clients send nothing.

```json
{ "type": "hello",   "seq": 42, "library_version": 12, "history": "5c0f7a52-..." }
{ "type": "changes", "seq": 43, "device_id": "0193..." }
{ "type": "library", "library_version": 13 }
```

- `hello` arrives on connect: pull if `seq` is ahead of yours, or if
  `history` is not the one you stored (see "After a restore").
- `changes`: the user's rows changed up to `seq`. Ignore it if `device_id` is
  your own; otherwise pull. `device_id` may be null.
- `library`: refetch the work list.

The socket is only a nudge. Always pull on launch, on returning to the
foreground and after reconnecting, in case a message was missed.

## Fonts

Fonts a person brings, for reading in. Each person has their own.

### `GET /api/fonts`, `POST /api/fonts?name={file name}`

`GET` answers `{"fonts": [{ "id": "0193...", "family": "Lora", "weight": 400,
"italic": false, "weights": "200 900", "format": "ttf", "size": 81234 }]}`
(`weights` for a variable font, or else `null`). `POST` takes the file as the body
(TTF, OTF, WOFF or WOFF2; at most 20 MB, and 60 files a person) and answers the font.
Its family, weight and slope are read from the file where it says them, or
else from its name.

### `GET /api/fonts/{id}`, `DELETE /api/fonts/{id}`

The file itself, and taking it away.

## People, story and questions

Optional, and off until an administrator sets a service up: see
[ai.md](ai.md). Everything here needs a signed-in user.

### `GET /api/ai`

`{ "on": true, "allowed": true, "model": "…", "host": "openrouter.ai", "plan": "paid" }`.
`plan` is `free`, `paid` (by use), `home` (Ollama) or `unknown`: Google has
both and does not tell, or the price of the model is not known.
`allowed` says whether this user may have books prepared and ask questions.
Administrators also get `settings`: the service, whether it has a key (never
the key), prices, the limit and what was spent this month.

### `GET /api/ai/usage` (administrators)

What was used, as sums of `requests`, `tokens_in`, `tokens_out`, `cost`
(dollars charged) and `worth` (dollars at the price of the model, on a free
plan too): `today`, `month`, `by` what it was for (`what`: `book`,
`question`, `test`, or `before` for what was used before this was kept),
`models`, and the last twelve `months`. Days are UTC. `account` is what the
service itself says of the key, or `null`; only OpenRouter does:
`{ "used_today", "used_month", "limit", "left", "free_used", "free_limit" }`.

### `PUT /api/ai` (administrators)

`{ "provider": "google" | "openrouter" | "anthropic" | "openai" | "ollama" | "custom", "base_url": …, "api_key": …, "model": …, "price_in": …, "price_out": …, "month_limit": …, "everyone": true, "plan": "free" | "paid" }`.
`plan` is for Google only; left out, the one said before stands.
Prices are dollars for a million tokens. Leave `api_key` out to keep the
stored one. `{ "provider": null }` turns it off and forgets the key.
`POST /api/ai/models` and `POST /api/ai/test` take the same body and list
the models or try one, without storing anything. `GET /api/ai/books` lists
the books read ahead.

### `GET`, `POST`, `DELETE /api/editions/{id}/ai`

How far reading a book ahead is (`book`: `state` is `queued`, `running`,
`done` or `failed`, with `done` of `total` parts) or, when nobody asked for
it, an `estimate` of the requests, the tokens and the cost. `POST` starts it or goes on
after a failure; `DELETE` stops it and forgets what was found.

### `GET /api/editions/{id}/ai/notes`

Everything found, in places of the edition asked for. **It tells the whole
book.** A client shows an item only when the part it belongs to ends at or
before the reader's place.

- `sections`: hrefs, in order. A place is `[section, characters]`, counted as
  in [alignment.md](alignment.md); for an audiobook (`audio: true`) it is
  `[0, milliseconds]`.
- `parts`: `{ start, end, summary }`.
- `names`: `{ id, kind, names, called, notes, ties, seen, seen_from }`. Items of
  `names`, `called` and `notes` are `{ part, text }`; a tie is
  `{ part, to, how }`, `to` being another `id`. `seen` lists the places where
  they are named. The last known item of `names` is what to call them.
  `seen_from` has, for each place in `seen`, the part that tells whose name
  is written there. Hide the place until that part is known too: that the
  stranger of chapter 5 is the Tom Hale of chapter 2 may be the end of the
  book.

404 when the book was not read ahead, 409 for an audiobook that is not lined
up with its book.

### `POST /api/editions/{id}/ai/ask`

`{ "kind": "who" | "recent" | "chapter" | "story" | "recap" | "question", "at": {…}, "from": {…}, "text": "…", "before": [{ "question": …, "answer": … }] }`.
`at` is the end of the page the reader is on: `href` with `offset` (or
`progression`), or `audio_ms`. `from` is where the chapter begins. `text` is
the name or the question. Nothing after `at` is used. The answer is
`{ "answer": "… [1].", "places": [{ "number": 1, "text": …, "href": …, "offset": …, "progression": …, "percent": …, "audio_ms": … }], "used": { "plan": …, "tokens_in": …, "tokens_out": …, "cost": … } }`.
`used` is missing when the same was asked before, which takes nothing.
503 when the service is in trouble or the month's limit is reached; the
message says which.

## OPDS catalogue (optional)

With `OPDS_ENABLED=true` (`"opds": true` in `/api/info`) the server offers
its ebooks as an [OPDS 1.2](https://specs.opds.io/opds-1.2) catalogue, the
format e-readers and many reading apps browse. The address to enter in such
an app is `<server>/opds`.

- Sign-in is HTTP Basic with a Burrow user name and password, because that is
  what OPDS clients support. Device tokens are not accepted here. Use HTTPS
  outside your own network: the password travels with every request.
- It is read-only and lists EPUB and PDF editions. Audiobooks, reading
  positions and notes are not part of OPDS.

| Address | Feed |
| --- | --- |
| `/opds` | Start: links to the feeds below |
| `/opds/recent`, `/opds/all` | Titles, newest first or by title, 50 to a page (`?page=1` and so on; feeds carry `next` and `previous` links) |
| `/opds/authors`, `/opds/author?name=` | Authors, and one author's titles |
| `/opds/series`, `/opds/series/titles?name=` | Series, and one series in order |
| `/opds/search?q=` | Search in titles, authors and series; described by `/opds/opensearch.xml` |
| `/opds/download/{edition id}/{file name}` | The file. The name is only there so readers save it sensibly |
| `/opds/cover/{edition id}` | Cover, `?size=thumb` for the small one |

Wrong passwords count toward the same limit as sign-in. A password that was
just checked is remembered for five minutes so that browsing is fast;
changing the password forgets it at once.

The catalogue was walked with KOReader's own catalogue code (release
2025.10): every feed, search, covers, downloads and their file names. See
`tools/koreader-check`. Other OPDS readers have not been tried.

## KOReader progress sync (optional)

With `KOSYNC_ENABLED=true` (`"kosync": true` in `/api/info`) the server
speaks the protocol of KOReader's progress sync server under `/kosync`. In
KOReader: Tools, Progress sync, Custom sync server, and enter
`<address of this server>/kosync`; then Login with a Burrow user name and
password. Accounts are made in Burrow: registering from the e-reader is
refused.

KOReader sends the MD5 of the password, not the password, in the
`x-auth-key` header (with the name in `x-auth-user`). The server keeps a
salted hash of that MD5 next to the normal password hash. It is written when
a password is set while the feature is on, and otherwise the next time the
account signs in anywhere with its password; so after turning the feature
on, sign in to Burrow once before KOReader's first login. An account that
only signs in through single sign-on has no password and cannot use this.

| Request | What it does |
| --- | --- |
| `GET /kosync/users/auth` | Checks the two headers; `{"authorized": "OK"}` |
| `PUT /kosync/syncs/progress` | Stores `{document, progress, percentage, device, device_id}`; answers `{document, timestamp}` |
| `GET /kosync/syncs/progress/{document}` | The latest of those for the book, or `{}` |
| `POST /kosync/users/create` | Refused: 402, code 2005 |
| `GET /kosync/healthcheck` | `{"state": "OK"}`, no sign-in |

Errors are `{"code", "message"}` with KOReader's codes: 2001 not signed in
(401), 2003 a field is missing (403), 2004 no usable `document` (403).
`timestamp` is in seconds.

What KOReader sends is kept as sent, per account and book, so KOReader
devices sync with each other for any book, whether this library holds it or
not.

For an EPUB or PDF this library does hold, the place is also carried over to
the position the Burrow apps sync, in both directions:

- KOReader names a book by an MD5 of samples of its file ("Binary" document
  matching, its default). The scan works out the same name for every EPUB
  and PDF, so this only works when the e-reader holds the same file byte for
  byte, for example one downloaded through the OPDS catalogue.
- With KOReader set to "Filename" matching (for copies that are not byte
  for byte the same, such as ones a tool has rewritten), the name is the
  MD5 of the file's name. The server tries the names a copy is likely to
  have: the file's name in the library, the name the OPDS catalogue gives a
  download, and KOReader's own "Author - Title.epub" for catalogue
  downloads. It is taken only when exactly one book could be meant. Places
  inside an EPUB then only agree if the two copies have the same chapters.
- A place KOReader sends becomes a normal progress row written by a device
  called "KOReader" (`platform` `koreader`), merged by the usual rule. For
  an EPUB, KOReader's path into the markup
  (`/body/DocFragment[12]/body/div/p[3]/text().0`: twelfth item of the
  reading order, third paragraph) becomes `href`, `progression`, `position`
  and `totalProgression`, counting visible characters. For a PDF it is the
  page number.
- When a Burrow app has moved on since KOReader last sent anything, the
  answer to KOReader is that position instead, from a device called
  "Books": for an EPUB a path to the word nearest `progression` in the item
  named by `href`, for a PDF the page.

The conversion was checked against KOReader's own engine and sync client
(release 2025.10, with the scripts in `tools/koreader-check`) on three
sample books: places agree to within the same
page or two. Books with unusual markup may land less exactly, and a path
that cannot be followed falls back to the start of its chapter or to the
fraction of the book.

## Audiobookshelf-compatible progress API (optional)

Off unless the server runs with `ABS_COMPAT=true` (`"abs_compat": true` in
`/api/info`). It lets tools written for [Audiobookshelf](https://api.audiobookshelf.org)
read and write listening positions. Give such a tool `<server URL>/abs` as
its server address. The apps in this repository do not use it.

Only the progress part of that API is covered:

| Route | Notes |
| --- | --- |
| `GET /abs/ping`, `GET /abs/status` | No sign-in needed. |
| `POST /abs/login` | Body `{"username", "password"}`. The token is at `user.token`; it is an ordinary device token and shows in the device list as "Audiobookshelf client". |
| `POST /abs/api/authorize`, `GET /abs/api/me` | The user, with every stored position in `mediaProgress`. |
| `GET /abs/api/me/progress/{id}` | One media progress, or 404 when nothing is stored. |
| `PATCH /abs/api/me/progress/{id}` | Body may hold `currentTime` (seconds), `progress` (0 to 1), `isFinished`, `lastUpdate` (ms). |
| `PATCH /abs/api/me/progress/batch/update` | A list of the same, each with `libraryItemId`. |

- A library item is an **edition**; its id is the edition id. `episodeId` is
  always null.
- The token goes in `Authorization: Bearer`, or in `?token=` on GET.
- Positions live in the same progress rows as `/api/sync`, so a write here
  nudges the apps and follows the same last-write-wins rule. `lastUpdate`
  plays the part of `updated_at`; without it the server's clock is used. A
  write older than the stored row is ignored and still answers 200.
- Writes are for audiobooks only. They are stored with the audio locator
  described under Sync. Book positions can be read (`ebookProgress`) but not
  set, because this API cannot carry a real locator.
- Not covered: libraries and items, playback sessions, bookmarks, removing a
  progress, podcasts.
