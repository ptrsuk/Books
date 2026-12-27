# Security

What the server does to keep a library private, what it leaves to you, and
what was checked. To report a problem, see [SECURITY.md](../SECURITY.md).

## The model

- **The server always checks who is asking.** Every request except the few
  public ones (`/api/health`, `/api/info`, first-run setup, sign-in) needs a
  device token. This does not depend on the network: a server on a LAN, on
  Tailscale or on the internet behaves the same.
- **Any signed-in user can read the whole library.** There are no per-user
  shelves or restrictions yet. Progress, highlights, notes, ink and
  collections are private to each user.
- **Administrators** can also add and delete users, start scans, correct
  metadata, queue alignment jobs and (if turned on) upload files.
- **The server speaks plain HTTP.** Put TLS in front of it (a reverse proxy
  or Tailscale Serve) whenever it is reachable from outside your own network.
  See [deployment.md](deployment.md).

## Sign-in and tokens

- Passwords are stored as Argon2id hashes and must be at least 8 characters.
- Wrong passwords are limited to 10 per address in 5 minutes. Behind a
  reverse proxy, set `TRUSTED_PROXIES` so the limit counts the real client
  and not the proxy. An unknown user name takes as long to refuse as a wrong
  password.
- A device token (`bks_` and 64 hex characters, 244 random bits) is shown
  once at sign-in. The server stores only its SHA-256. Tokens do not expire;
  each can be revoked from the device list, and changing a password revokes
  every other device.
- Sign-in by proxy header and single sign-on are off unless configured. The
  header is believed only from addresses in `TRUSTED_PROXIES`, and only for
  the sign-in itself.
- Whoever can run commands in the container can reset any password
  (`books-server reset-password`) and read the database. Access to the
  machine is access to the library.
- The OPDS catalogue (off unless `OPDS_ENABLED=true`) is the one place a
  password is sent with every request, because OPDS readers know no other
  way. It is read-only. Use it over HTTPS.
- KOReader progress sync (off unless `KOSYNC_ENABLED=true`) follows
  KOReader's protocol, in which the e-reader sends the MD5 of the password
  with every request. Whoever sees that value can use it to sync as that
  account (positions only, not the library), and MD5 of a weak password is
  easily reversed, so use it over HTTPS too. The server stores only a salted
  argon2 hash of it, and wrong values count toward the sign-in limit.
- First-run setup works once. If nobody has created the administrator yet,
  whoever reaches the server first can, so do it straight after installing
  (or set `ADMIN_USER` and `ADMIN_PASSWORD`).

## Tokens in addresses

Browsers cannot attach a header to the requests made by `<img>` and `<audio>`
elements or to a WebSocket, so `GET` and `HEAD` requests may carry the token
as `?access_token=`. That puts a long-lived secret in a URL. To limit where
it can end up:

- the server's own request log records the path only, never the query;
- every response carries `Referrer-Policy: no-referrer`;
- nothing that changes data accepts the token this way.

It can still appear in the access log of a reverse proxy in front of the
server. If that log is shared with anyone, turn off query logging for
`/api/` there. The native apps use the header only.

## Files

- Books are served by id; a client never names a path. The paths come from
  the library scan.
- Uploads are for administrators only, and can be turned off with
  `UPLOADS_ENABLED=false` (or by mounting the library read-only).
  The destination must be a relative path without `..`, hidden names or
  control characters, at most 8 folders deep, with an allowed file type. It
  is checked again after resolving links, so a link inside the library
  cannot lead outside. Files are limited to `UPLOAD_MAX_MB` and are written
  under a temporary hidden name until complete.
- Other request bodies are limited: 2 MB by default, more only for sync
  pushes and alignment maps, each with its own cap.
- Mount the library read-only (`:ro`) unless you use uploads. The server
  never writes to it otherwise.

## Browsers

- The API uses no cookies, so a page on another site cannot act as a
  signed-in user. Other origins may call the API only when listed in
  `CORS_ORIGINS`, and never with credentials.
- Responses carry `X-Content-Type-Options: nosniff`. The admin page has a
  Content-Security-Policy that allows scripts and requests to this server
  only, and forbids framing.
- Text from book files and from users is inserted as text, never as HTML, on
  the admin page.

## Outbound connections

When the library first holds a book together with its audiobook, the server
downloads a speech model (about 200 MB) from the sherpa-onnx project's
releases on GitHub. Nothing about you or your books is sent, the listening
happens on your machine, and `ALIGN=false` turns it off.

Otherwise it makes none by itself, with three opt-in exceptions: an AI service, if an
administrator sets one up, is sent the text of books somebody has prepared or
asks about (see [ai.md](ai.md); its key is stored in the database, and so in
the database backups too); single sign-on
talks to the provider you configure, and `METADATA_LOOKUP=openlibrary` sends
the title and first author of books that lack a description or cover to
openlibrary.org, and downloads cover pictures from there (which may redirect
to archive.org). Answers are size-limited, pictures are decoded and
re-encoded as JPEG before they are stored, and descriptions are shown as
text.

## Known limits

- No per-user library restrictions.
- Tokens do not expire by themselves.
- The web reader keeps its token in the browser's local storage.
- With single sign-on, the ID token's signature is not checked; the server
  relies on receiving it directly from the provider over TLS, which the
  OpenID Connect specification permits for this flow. Use an `https` issuer.
- Book files are trusted to be what they claim. A hostile EPUB is rendered
  by the reader apps inside their own sandboxed frames, not by the server.
