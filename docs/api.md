# HTTP API (version 1)

Everything is under `/api` (below the path of `BASE_URL`, if one is set).
Bodies are JSON. Times are integer **milliseconds since the Unix epoch**. Ids
are lowercase UUID strings.

## Conventions

**Authentication.** Every endpoint except `/api/health`, `/api/info`,
`/api/setup` and `/api/auth/login` needs a device token:

```
Authorization: Bearer bks_...
```

Where a browser cannot set that header (the requests made by `<img>`,
`<audio>` and `<video>` elements, and the WebSocket), `GET` and `HEAD`
requests may carry the token as an `access_token` query parameter instead:
`/api/editions/{id}/tracks/0?access_token=bks_...`. Requests that change
anything always need the header. Prefer the header wherever it can be set,
since URLs end up in logs and browser history.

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

## Server and accounts

### `GET /api/health`
`{"status": "ok"}`. Public.

### `GET /api/info`
Public. Call this first to check a server URL the user typed.

```json
{
  "name": "books-server", "version": "0.1.0", "api_version": 1,
  "needs_setup": false,
  "auth": { "password": true, "trusted_header": false }
}
```

`needs_setup` is true until the first account exists. `trusted_header` means a
sign-in without a password may succeed (see below).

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

## Library

A **work** is a title. It has one or more **editions**: an `epub`, a `pdf`
or an `audio` edition. Progress and annotations belong to an edition.

### `GET /api/works`
Every work that has at least one edition on disk.

Query: `q` (matches title, author or series), `kind` (`epub` | `pdf` |
`audio`), `sort` (`title` default, or `added` for newest first), `limit`,
`offset`. Without `limit`, everything is returned.

```json
{
  "total": 1,
  "library_version": 12,
  "works": [{
    "id": "0193...", "title": "The Hobbit", "sort_title": "hobbit",
    "authors": ["J.R.R. Tolkien"],
    "series": "Middle-earth", "series_index": 1.0,
    "description": "...", "language": "en",
    "cover_edition_id": "0193...",
    "created_at": 1765763000000, "updated_at": 1765763000000,
    "editions": [{
      "id": "0193...", "work_id": "0193...", "kind": "audio",
      "mime": "audio/mp4", "size": 312000000,
      "file_hash": "6ac6...", "duration_ms": 39600000,
      "narrators": ["Andy Serkis"],
      "publisher": null, "published": "2020", "identifier": null,
      "has_cover": true, "added_at": 1765763000000, "updated_at": 1765763000000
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

### `GET /api/works/{id}`, `GET /api/editions/{id}`
One work (with its editions) or one edition, with two extra fields per edition:

```json
"tracks":   [{ "index": 0, "title": "Part 1", "size": 104000000, "duration_ms": 13200000, "mime": "audio/mpeg" }],
"chapters": [{ "index": 0, "title": "An Unexpected Party", "level": 0, "start_ms": 0, "href": null }]
```

- `tracks` (audio only): the files to play, in order. A single-file audiobook
  has exactly one track.
- `chapters`: for audio, `start_ms` is the offset from the start of the whole
  audiobook (across tracks). For EPUB, `href` is the resource path inside the
  book, with fragment, as in the table of contents. For PDF, `href` is
  `#page=N` (1-based). `level` is the nesting depth.

### Covers
`GET /api/works/{id}/cover` and `GET /api/editions/{id}/cover`. Always JPEG.
Add `?size=thumb` for a version at most 400 px on its long side; the full
version is at most 1600 px. `404` if there is no cover. Responses are
cacheable and support `If-Modified-Since`.

### Files
- `GET /api/editions/{id}/file`: the EPUB or PDF, or a single-file audiobook.
- `GET /api/editions/{id}/tracks/{index}`: one audio track.

Both support `Range` requests (`206` with `Content-Range`), `HEAD`, and
`If-Modified-Since`, so they work for streaming, seeking and resumable
background downloads. The token goes in the `Authorization` header as usual.

### `GET /api/library/scan`, `POST /api/library/scan`
`GET`: `{"running", "last_started_at", "last_finished_at", "last_error",
"last_summary"}`. `POST` (administrators): start a scan now, `202`. Add
`?force=true` to re-read files that have not changed.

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
{ "progress": [ ... ], "annotations": [ ... ] }
```

At most 2000 rows per request. Each row is judged on its own; one bad row
never fails the batch.

```json
{
  "seq": 42,
  "progress":    [{ "id": "<edition_id>", "status": "applied", "current": { ... } }],
  "annotations": [{ "id": "<annotation id>", "status": "rejected", "reason": "unknown_edition" }]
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
  `id_in_use`.
- Pushing is idempotent: sending the same batch twice is harmless.

### `GET /api/sync/pull?since={seq}&limit={n}`

Everything of the user's that changed after `since` (use `0` the first time),
each row once in its latest state, including rows this device pushed.

```json
{
  "progress": [ ... ], "annotations": [ ... ],
  "seq": 42, "has_more": false, "library_version": 12
}
```

Store `seq` and pass it as `since` next time. While `has_more` is true, pull
again straight away. `limit` defaults to 500 (maximum 2000).

### `GET /api/sync/ws` (WebSocket)

While the app is open, the server says when to pull. Authenticate with the
`Authorization` header, or `?access_token=` where headers cannot be set
(browsers). The server sends JSON text messages; clients send nothing.

```json
{ "type": "hello",   "seq": 42, "library_version": 12 }
{ "type": "changes", "seq": 43, "device_id": "0193..." }
{ "type": "library", "library_version": 13 }
```

- `hello` arrives on connect: pull if `seq` is ahead of yours.
- `changes`: the user's rows changed up to `seq`. Ignore it if `device_id` is
  your own; otherwise pull. `device_id` may be null.
- `library`: refetch the work list.

The socket is only a nudge. Always pull on launch, on returning to the
foreground and after reconnecting, in case a message was missed.
