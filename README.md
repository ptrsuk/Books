# Books

A self-hosted reader for ebooks and audiobooks: one small server that owns
your library, and apps that download books, work fully offline and keep your
place in sync between devices.

- **Server** (`server/`): Rust, one binary in one Docker image. Scans a
  library folder for EPUB, PDF and audiobooks (M4B, MP3, M4A, FLAC, Opus),
  extracts metadata and covers, serves downloads and audio streams, and syncs
  reading and listening position, highlights, notes and bookmarks.
- **Apps**: a SwiftUI app for iPhone, iPad and Mac, and a web reader (in
  progress).

Nothing depends on a particular network or host. The server does its own
sign-in and runs anywhere Docker does: on a home LAN, behind Tailscale, or
behind a reverse proxy on the internet.

## Quick start

```sh
# 1. Point the two volume paths in docker-compose.yml at your library and
#    at a folder for the server's data, then:
docker compose up -d

# 2. Create the administrator (first run only):
curl -X POST http://localhost:8080/api/setup \
  -H 'content-type: application/json' \
  -d '{"username": "me", "password": "a long password"}'
```

Then point an app at `http://<your-server>:8080` and sign in.

## Documentation

- [Deployment](docs/deployment.md): settings, HTTPS with Tailscale or Caddy, Unraid, backups.
- [HTTP API](docs/api.md): everything the apps use.
- [Server development](server/README.md): building, testing, layout.

## Status

Early development. The server covers library scanning, file serving,
accounts and sync; the apps are being built.
