<img src="web/public/icon.svg" alt="" width="72">

# Burrow

A self-hosted reader for ebooks and audiobooks. One small server owns your
library; the apps download books, work fully offline and keep your place,
highlights and notes in step between devices.

- **Read and listen**: EPUB, PDF, Kindle (MOBI, AZW3), FB2, plain text and
  comics (CBZ), and audiobooks in M4B, MP3, M4A, FLAC
  and Opus, with chapters.
- **Offline first**: download a book and it works with no connection. What
  you do offline syncs when you are back.
- **Everything syncs**: reading and listening position, highlights, notes,
  bookmarks, collections and handwritten notes on PDF pages.
- **Real pages**: EPUBs and PDFs turn a page at a time. Page numbers and
  bookmarks agree on every device, whatever the size of the text. Headings
  stay with the text they head, and a book or PDF with no contents list gets
  one from its headings.
- **One book, read or heard**: an ebook and its audiobook are one title with
  one Read and Listen switch. Lined up, the switch lands on the same
  sentence; otherwise it goes to the best guess and says so. The pages can
  follow the voice as it reads, and "What did I miss?" shows the last few
  minutes in the text. When the server is not sure two files are one book, it
  asks, and you can link any two yourself.
- **Read aloud**: a book with no audiobook is read out by a voice of the
  device itself, with the sentence marked and the pages turning along.
- **Who's this? What just happened?** Optional, with an AI service of your
  choosing, online or at home: who is who, the story so far and questions
  about the book, only up to the page you are on. See [the guide](docs/ai.md).
- **Search in every book at once**, down to the page that says it.
- **Your way of reading**: page colours, paper, fonts of your own, a ruler
  that dims the rest, pages that turn by themselves, or one word at a time.
- **Time left**: in the chapter and the book, from how fast you read.
- **Yours**: no accounts with anyone else, no telemetry, nothing sent
  anywhere unless you set that AI service up. Your files stay where they are and are never changed.

## What is here

| | |
| --- | --- |
| **Server** ([`server/`](server/)) | Rust, one binary in one Docker image. Scans the library, extracts metadata and covers, serves downloads and audio, does accounts and sync. Has a small admin page. |
| **Web reader** ([`web/`](web/)) | Served by the server at its own address. Library, EPUB reader with typography controls, PDF viewer and audiobook player in any modern browser; downloaded books work offline. |
| **Apple app** ([`app/`](app/)) | SwiftUI for iPhone, iPad and Mac. In progress. |
| **Aligner** ([`tools/align/`](tools/align/)) | Listens to audiobooks to line them up with their ebooks. Built into the server's image; can also run on another computer. |

Nothing depends on a particular network or host. The server does its own
sign-in and runs anywhere Docker does: on a home network, on Tailscale, or
behind a reverse proxy on the internet. Unraid, single sign-on and
Audiobookshelf-compatible progress sync are supported and optional.

## Quick start

```sh
# Put your two folders in docker-compose.yml (your books, and an empty
# folder for the server's data), then:
docker compose up -d
```

Open `http://<your-server>:8080`, create the administrator, and your library
appears as the first scan runs. The same address is what you enter in the
apps. The admin page for users, devices, scans and backups is at `/admin/`.

**[The install guide](docs/install.md)** has the full steps for Docker
Compose and Unraid, HTTPS with Tailscale or a reverse proxy, updating, and
what to check when something is wrong. On Unraid while the image is
private: **[step by step](docs/install-unraid.md)**, or the
ten-step [first evening](docs/tonight.md) checklist.

## Documentation

- [Install guide](docs/install.md): from nothing to reading.
- [An HTTPS address](docs/https.md): step by step with Tailscale Serve or Caddy, for offline reading in a browser.
- [Deployment reference](docs/deployment.md): every setting, library layout, sign-in options, backups and restoring, large libraries.
- [Security](docs/security.md): how a library is kept private, and the known limits.
- [HTTP API](docs/api.md): everything the apps use; enough to write another client.
- [Reading and listening in step](docs/alignment.md): how an ebook is lined up with its audiobook.
- [People, story and questions](docs/ai.md): setting up an AI service, what it costs and what is sent.
- Development: [server](server/README.md), [web reader](web/README.md), [end-to-end tests](e2e/README.md).

## Status

Burrow was called Books, and for a week Earmark, until December 2026. The repository, the Docker image
and the app's identifiers keep the old name, so nothing already installed
breaks.

In active development and not yet released. The server and the web reader
are usable day to day; the Apple app is being built. Expect changes.

## Licence

[PolyForm Noncommercial 1.0.0](LICENSE.md). You may use, change and share
Burrow for any purpose that is not commercial: personal use, study, hobby
projects, and use by charities, schools and public bodies are all allowed.
Selling it, or running it as part of a for-profit product or service, is
not. The source is open to read, but this is a source-available licence
rather than an open-source one in the strict sense.

Required Notice: Copyright 2026 ptrsuk and the Books contributors
(https://github.com/ptrsuk/Books)
