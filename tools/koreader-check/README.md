# Checking against KOReader itself

Three small scripts that run KOReader's own code, without a screen, against
an Earmark server. They are how the OPDS catalogue and KOReader progress sync
were checked, and are worth running again after changing `server/src/opds.rs`,
`server/src/kosync.rs` or `server/src/epubnav.rs`. They are not part of the
automated tests: they need a copy of KOReader.

## Set up

Download KOReader for Linux (`koreader-linux-x86_64-<version>.tar.xz` from
its releases page; 2025.10 was used), unpack it, and work from the
`lib/koreader` folder inside. Start an Earmark server with `OPDS_ENABLED=true`
and `KOSYNC_ENABLED=true`; the sample library from
[`tools/demo-library`](../demo-library/README.md) is a good one to point it at.

```sh
cd koreader/lib/koreader
CHECK=/path/to/Books/tools/koreader-check
export BOOKS_USER=admin BOOKS_PASSWORD='your password'
```

## The catalogue

```sh
./luajit $CHECK/opds.lua http://localhost:8080/opds "$BOOKS_USER" "$BOOKS_PASSWORD"
```

Prints every feed KOReader can reach from the root, the books it finds in
each with their type and whether it found a cover, the search address, and
the file name it would save each download under.

## Progress sync

The book must be the same file the server holds.

```sh
./luajit $CHECK/sync.lua /library/Moby-Dick.epub http://localhost:8080/kosync push 400
./luajit $CHECK/sync.lua /library/Moby-Dick.epub http://localhost:8080/kosync pull
```

`push` signs in with KOReader's sync client, opens the book at page 400 in
KOReader's engine and sends that place; the Earmark apps should then show the
same chapter. `pull` fetches the place for the book (after reading somewhere
else in an Earmark app, it comes from the device "Books") and shows the page
the engine lands on.

## Places in a book

```sh
./luajit $CHECK/engine.lua /library/Moby-Dick.epub
./luajit $CHECK/engine.lua /library/Moby-Dick.epub '/body/DocFragment[57]/body/section/p[2]/text().919'
```

The first form lists the place at the top of a sample of pages, in the form
KOReader sends. The second says how far down the book a place is. A place
the engine cannot follow comes back as 0, the start of the book, which is
why the paths the server makes have to be right.
