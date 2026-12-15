# Books

A self-hosted reader for ebooks and audiobooks: one small server that owns
your library, and apps that download books, work fully offline and keep your
place in sync between devices.

- **Server** (`server/`): Rust, one binary in one Docker image. Scans a
  library folder for EPUB, PDF and audiobooks (M4B, MP3, M4A, FLAC, Opus),
  extracts metadata and covers, serves downloads and audio streams, and syncs
  reading and listening position, highlights, notes and bookmarks.
- **Web reader** (`web/`): served by the server at its own address. Library,
  EPUB reader with typography controls, PDF viewer and audiobook player, in
  any modern browser.
- **Apps**: a SwiftUI app for iPhone, iPad and Mac (in progress).

Nothing depends on a particular network or host. The server does its own
sign-in and runs anywhere Docker does: on a home LAN, behind Tailscale, or
behind a reverse proxy on the internet.

## Quick start

```sh
# 1. Point the two volume paths in docker-compose.yml at your library and
#    at a folder for the server's data, then:
docker compose up -d
```

Then open `http://<your-server>:8080` in a browser, or point an app at it, and
sign in. On a fresh server the web reader offers to create the administrator
itself. The admin page for users, devices and scans is at `/admin/`.

## Documentation

- [Deployment](docs/deployment.md): settings, HTTPS with Tailscale or Caddy, Unraid, backups.
- [Security](docs/security.md): how a library is kept private, and the known limits.
- [HTTP API](docs/api.md): everything the apps use.
- [Reading and listening in step](docs/alignment.md): how an ebook is lined up with its audiobook.
- [Web reader](web/README.md): development and how it works.
- [Server development](server/README.md): building, testing, layout.

## Status

Early development. The server covers library scanning, file serving,
accounts and sync, and the web reader covers reading, listening and position
sync; the apps are being built.
