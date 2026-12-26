# Earmark app (iPhone, iPad, Mac)

A SwiftUI app for the Earmark server: browse the library, download books and
audiobooks, read and listen offline, and keep your place in sync between
devices.

## Layout

| Path | What it is |
| --- | --- |
| `BooksKit/Sources/BooksCore` | No UI: API client, local SQLite database (GRDB), sync engine, downloads, audio player. Builds and is tested on macOS as well as iOS. |
| `BooksKit/Sources/BooksUI` | Every screen. The EPUB reader uses the Readium Swift Toolkit and is compiled for iOS and iPadOS. |
| `Books/` | The app target: the `@main` entry point and assets. |
| `BooksWatch/` | The Apple Watch app: a remote for the audiobook on the phone. Built only with `project-watch.yml`. |
| `project.yml` | The Xcode project definition, for [XcodeGen](https://github.com/yonaskolb/XcodeGen). |
| `Config/` | Build settings. Your signing settings go in `Config/Signing.xcconfig`, which is not committed. |

## Build and run

You need Xcode 26 or later and XcodeGen (`brew install xcodegen`).

```sh
cd app
cp Config/Signing.xcconfig.template Config/Signing.xcconfig   # then edit it
xcodegen generate
open Books.xcodeproj
```

Pick an iPhone or iPad (or "My Mac (Designed for iPad)") and run. On first
launch the app asks for your server's address and a sign-in.

### In one command

With a `Signing.xcconfig` filled in once, plug in the iPad or iPhone, unlock
it, and run this in Terminal on the Mac. It fetches the newest version,
builds, signs, installs and opens it, without opening Xcode:

```sh
curl -fsSL https://raw.githubusercontent.com/ptrsuk/Books/main/app/scripts/install.sh | bash
```

Run it again to update, or when a free Apple account's seven days are up.

## Tests

```sh
cd app/BooksKit
swift test
```

This runs the unit tests, including the shared merge-rule vectors in
`shared/sync-vectors.json` (the test target keeps a copy; keep the two the
same). The end-to-end tests run only when pointed at a server whose library
has at least one EPUB and one audiobook:

```sh
BOOKS_TEST_SERVER=http://localhost:8080 BOOKS_TEST_USER=me BOOKS_TEST_PASSWORD=... swift test
```

`scripts/selftest.sh` builds the app and has it test itself against a server,
on the Mac or, with `BOOKS_TEST_SIMULATOR=iPhone` or `iPad`, in a simulator.
Without a Mac, the App workflow does the same on GitHub:
`gh workflow run app.yml --ref <branch> -f selftest=true`.

## How it works

- **Offline first.** Screens read from the local database. The library list,
  each book's chapters and your position are all stored on the device.
- **Sync.** A change is written locally and marked as waiting. When the
  server can be reached the app pushes what is waiting, then pulls everything
  after the last sequence number it saw. A WebSocket tells it when another
  device has changed something.
- **Downloads** use a background `URLSession`, so they continue when the app
  is closed. An audiobook downloads track by track.
- **Positions** are Readium locators for books and milliseconds from the
  start of the whole audiobook for audio, as in `docs/api.md`.

## Apple Watch

The Watch app is a remote for the audiobook on the iPhone: play and pause,
skip, change chapter, set the sleep timer, and carry on with another
audiobook. The iPhone has to be nearby; the watch keeps no books of its own.

It is left out of the usual build, because it needs an identifier of its own
from Apple and a free account gets only a few a week. To include it:

```sh
xcodegen generate --spec project-watch.yml
```

or, in one command, with the iPhone plugged in and its watch nearby:

```sh
curl -fsSL https://raw.githubusercontent.com/ptrsuk/Books/main/app/scripts/install.sh | EARMARK_WATCH=1 bash
```

If it does not appear on the watch, open the Watch app on the iPhone and
install Earmark under "Available Apps".

## CarPlay

`Books/CarPlay.swift` gives the car's screen a list of audiobooks in progress,
a list of all audiobooks and the system's Now Playing screen. iOS only starts
it for apps signed with the CarPlay audio entitlement, which Apple grants per
developer account:

1. Request "CarPlay Audio App" at <https://developer.apple.com/contact/carplay/>.
2. Once granted, add `com.apple.developer.carplay-audio: true` under the
   `Books` target's `entitlements.properties` in `project.yml` and run
   `xcodegen generate`.

Until then the app builds and runs as before and the car never sees it. With
the entitlement, the iOS Simulator's I/O > External Displays > CarPlay window
shows the screen without a car.

