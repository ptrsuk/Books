#if DEBUG && canImport(UIKit)
import BooksCore
import BooksUI
import SwiftUI
import UIKit

/// A development aid: when the app is launched with BOOKS_SELFTEST_DIR set,
/// it signs in to the given test server, walks through its own screens and
/// saves a picture of each into that folder, then quits. It lets the screens
/// be checked without anyone at the device.
///
///   BOOKS_SELFTEST_DIR=/tmp/shots BOOKS_SELFTEST_SERVER=http://localhost:8080 \
///   BOOKS_SELFTEST_USER=me BOOKS_SELFTEST_PASSWORD=... Books.app/Contents/MacOS/Books
@MainActor
enum SelfTest {
    private static let env = ProcessInfo.processInfo.environment
    static var folder: URL? { env["BOOKS_SELFTEST_DIR"].map { URL(fileURLWithPath: $0, isDirectory: true) } }
    static var isActive: Bool { folder != nil }

    /// A model that keeps nothing outside the test folder.
    static func makeModel() -> AppModel {
        let root = folder!.appendingPathComponent("storage", isDirectory: true)
        try? FileManager.default.removeItem(at: root)
        return AppModel(tokens: InMemoryTokenStore(), backgroundDownloads: false, storageRoot: root)
    }

    private static var log: [String] = []

    private static func note(_ line: String) {
        log.append(line)
        try? log.joined(separator: "\n").write(to: folder!.appendingPathComponent("log.txt"), atomically: true, encoding: .utf8)
    }

    private static func pause(_ seconds: Double) async {
        try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
    }

    private static func shot(_ name: String) {
        let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
            .filter { !$0.isHidden && $0.bounds.width > 100 }
        guard !windows.isEmpty else { return note("no window for \(name)") }
        // One picture of every window, back to front (a sheet may live in its own window).
        let bounds = windows[0].bounds
        let image = UIGraphicsImageRenderer(bounds: bounds).image { _ in
            for window in windows.sorted(by: { $0.windowLevel < $1.windowLevel }) {
                window.drawHierarchy(in: window.frame, afterScreenUpdates: true)
            }
        }
        try? image.pngData()?.write(to: folder!.appendingPathComponent("\(name).png"))
        var top = windows[0].rootViewController
        while let next = top?.presentedViewController { top = next }
        let presented = windows[0].rootViewController?.presentedViewController != nil
        if presented, let view = top?.view, view.bounds.width > 0 {
            // A sheet is not always part of the window's own picture: save it too.
            let sheet = UIGraphicsImageRenderer(bounds: view.bounds).image { _ in
                view.drawHierarchy(in: view.bounds, afterScreenUpdates: true)
            }
            try? sheet.pngData()?.write(to: folder!.appendingPathComponent("\(name)-sheet.png"))
        }
        note("shot \(name) \(Int(bounds.width))x\(Int(bounds.height)) windows=\(windows.count) presenting=\(presented)")
    }

    private static func wait(_ what: String, seconds: Double = 20, until done: () -> Bool) async -> Bool {
        let deadline = Date().addingTimeInterval(seconds)
        while Date() < deadline {
            if done() { return true }
            await pause(0.2)
        }
        note("TIMED OUT waiting for \(what)")
        return false
    }

    static func run(_ model: AppModel) async {
        try? FileManager.default.createDirectory(at: folder!, withIntermediateDirectories: true)
        note("started")
        await pause(1.5)
        shot("01-connect")
        guard let server = env["BOOKS_SELFTEST_SERVER"] else { return finish() }
        do {
            let (url, _) = try await model.findServer(server)
            try await model.signIn(server: url, username: env["BOOKS_SELFTEST_USER"], password: env["BOOKS_SELFTEST_PASSWORD"])
        } catch {
            note("sign-in failed: \(error.localizedDescription)")
            return finish()
        }
        _ = await wait("library") { !model.snapshot.works.isEmpty }
        await pause(1.5)
        shot("02-library")

        let works = model.snapshot.works
        note("works: \(works.map(\.title))")
        if let work = works.first(where: { $0.edition(.epub) != nil && $0.edition(.audio) != nil }) ?? works.first {
            model.libraryPath = [work.id]
            await pause(1.5)
            shot("03-detail")
        }

        // Download and open a book.
        if let work = works.first(where: { $0.edition(.epub) != nil }), let edition = work.edition(.epub) {
            model.libraryPath = [work.id]
            model.startDownload(edition)
            if await wait("epub download", until: { model.download(edition)?.isComplete == true }) {
                await pause(1)
                shot("04-detail-downloaded")
                model.openBook(work, edition)
                _ = await wait("reader to open", seconds: 15) { ReaderDebug.isOpen }
                await pause(2)
                shot("05-reader")
                note("contents entries: \(ReaderDebug.contentsCount)")

                // Typography: sepia, larger, own line spacing, a named typeface.
                ReaderDebug.change { $0.theme = .sepia; $0.fontSize = 1.4; $0.fontFamily = "Georgia"; $0.publisherStyles = false; $0.lineHeight = 1.8; $0.justify = true; $0.pageMargins = 1.6 }
                ReaderDebug.setControls(false)
                await pause(2.5)
                shot("05b-reader-sepia-large")

                // Go somewhere, close, reopen: it must come back to the same place.
                ReaderDebug.go(fraction: 0.62)
                await pause(2.5)
                let before = ReaderDebug.percent
                model.reading = nil
                await pause(2)
                let savedRow = model.snapshot.progress[edition.id]
                note("closed at \(before); saved \(savedRow?.percent ?? -1) \(savedRow?.locator.text ?? "")")
                model.openBook(work, edition)
                _ = await wait("reader to reopen", seconds: 15) { ReaderDebug.isOpen }
                await pause(3)
                note("reopened at \(ReaderDebug.percent) (\(abs(ReaderDebug.percent - before) < 0.02 ? "SAME PLACE" : "MOVED"))")
                ReaderDebug.setControls(true)
                await pause(1)
                shot("05c-reader-reopened")
                ReaderDebug.goToContentsEntry(1)
                await pause(2)
                note("after contents entry 1: \(ReaderDebug.percent)")
                // Search, highlight, note, bookmark.
                ReaderDebug.search("chapter")
                _ = await wait("search to finish", seconds: 20) { !ReaderDebug.isSearching }
                note("search hits for 'chapter': \(ReaderDebug.hitCount)")
                ReaderDebug.goToHit(3)
                await pause(2)
                shot("05d-reader-search-hit")
                let countBefore = ReaderDebug.annotationCount
                ReaderDebug.highlightHit(3, color: "yellow")
                ReaderDebug.highlightHit(4, color: "blue", note: "A note written by the self-test.")
                ReaderDebug.toggleBookmark()
                await pause(2)
                note("annotations: \(countBefore) before, \(ReaderDebug.annotationCount) now; bookmark on this page: \(ReaderDebug.hasBookmarkHere)")
                ReaderDebug.clearSearch()
                ReaderDebug.setControls(true)
                await pause(1)
                shot("05e-reader-highlights")
                ReaderDebug.editFirstHighlight()
                await pause(1.5)
                shot("05f-highlight-editor")
                ReaderDebug.change { $0 = ReaderSettings() }
                model.reading = nil
                await pause(1.5)
            } else {
                note("download state: \(String(describing: model.download(edition)))")
            }
        }

        // Download and open a PDF, move through it, bookmark, search, reopen.
        if let work = works.first(where: { $0.edition(.pdf) != nil }), let edition = work.edition(.pdf) {
            model.libraryPath = [work.id]
            model.startDownload(edition)
            if await wait("pdf download", until: { model.download(edition)?.isComplete == true }) {
                model.openBook(work, edition)
                _ = await wait("pdf to open", seconds: 15) { ReaderDebug.isOpen }
                await pause(2)
                ReaderDebug.setControls(true)
                await pause(1)
                shot("05g-pdf")
                ReaderDebug.go(fraction: 0.6)
                await pause(2)
                let place = ReaderDebug.percent
                if !ReaderDebug.hasBookmarkHere { ReaderDebug.toggleBookmark() }
                ReaderDebug.search("willows")
                _ = await wait("pdf search", seconds: 20) { !ReaderDebug.isSearching }
                await pause(1)
                note("pdf: at \(place), bookmark here=\(ReaderDebug.hasBookmarkHere), search hits for 'willows'=\(ReaderDebug.hitCount)")
                shot("05h-pdf-later-page")
                model.reading = nil
                await pause(2)
                note("pdf saved: \(model.snapshot.progress[edition.id].map { "\($0.percent) \($0.locator.text)" } ?? "nothing")")
                model.openBook(work, edition)
                _ = await wait("pdf to reopen", seconds: 15) { ReaderDebug.isOpen }
                await pause(1)
                note("pdf one second after reopening: \(ReaderDebug.percent)")
                await pause(4)
                let inkBefore = ReaderDebug.pagesWithInk
                let drew = ReaderDebug.drawTestStroke(page: 4)
                await pause(1.5)
                let stored = (try? model.db?.ink(editionID: edition.id, page: 4))??.count ?? 0
                note("pdf ink: pages with ink before=\(inkBefore), drew on page 5=\(drew), stored bytes=\(stored), pages with ink now=\(ReaderDebug.pagesWithInk)")
                let marksBefore = ReaderDebug.highlightCount
                let marked = marksBefore < 2 ? ReaderDebug.highlightPDF("quietly past the willows", color: "green") : true
                await pause(1.5)
                note("pdf highlights: before=\(marksBefore) made=\(marked) now=\(ReaderDebug.highlightCount)")
                ReaderDebug.setDrawing(true)
                await pause(1.5)
                shot("05i-pdf-ink")
                ReaderDebug.setDrawing(false)
                note("pdf reopened at \(ReaderDebug.percent) (\(abs(ReaderDebug.percent - place) < 0.13 ? "SAME PAGE" : "MOVED"))")
                model.reading = nil
                await pause(1.5)
            }
        }

        // Play every audiobook: chapters, track boundaries, the end of the book.
        var audioIndex = 0
        for work in works {
            guard let edition = work.edition(.audio) else { continue }
            audioIndex += 1
            let tag = "06\(["a", "b", "c", "d"][min(audioIndex - 1, 3)])"
            model.player.isMuted = true // nobody wants a test reading aloud
            model.listen(work, edition)
            _ = await wait("player to load") { model.player.book?.edition.id == edition.id }
            _ = await wait("playback to start", seconds: 15) { model.player.isPlaying }
            await pause(4)
            shot("\(tag)-player")
            let player = model.player
            note("player \(work.title): playing=\(player.isPlaying) position=\(player.positionMs) duration=\(player.durationMs) chapters=\(player.chapters.map { $0.title ?? "?" }) current=\(player.currentChapter?.title ?? "none") error=\(player.errorMessage ?? "none")")
            player.skip(seconds: 30)
            await pause(2)
            note("after skip: position=\(player.positionMs)")
            if player.chapters.count > 1 {
                let second = player.chapters[1]
                let start = second.startMs ?? 0
                player.seek(to: start - 3000)
                await pause(7)
                note("across the boundary into \(second.title ?? "?"): position=\(player.positionMs) start=\(start) playing=\(player.isPlaying) current=\(player.currentChapter?.title ?? "none") \(player.isPlaying && player.positionMs > start ? "CROSSED" : "STUCK")")
                player.nextChapter()
                await pause(2)
                note("next chapter: \(player.currentChapter?.title ?? "none") at \(player.positionMs)")
                player.previousChapter()
                await pause(2)
                note("previous chapter: \(player.currentChapter?.title ?? "none") at \(player.positionMs)")
                shot("\(tag)-player-chapters")
            }
            let marked = model.bookmarkPlayerMoment()
            let again = model.bookmarkPlayerMoment()
            await pause(1)
            let marks = ((try? model.db?.annotations(editionID: edition.id)) ?? []).filter { $0.kind == AnnotationRow.bookmark }
            note("player bookmark: added=\(marked) second press ignored=\(!again) bookmarks now=\(marks.count) last=\(marks.last?.text ?? "?") at \(marks.last.flatMap { AudioLocator.positionMs($0.locator) } ?? -1)")
            player.seek(to: player.durationMs - 3000)
            await pause(7)
            note("at the end: position=\(player.positionMs) of \(player.durationMs) playing=\(player.isPlaying) saved=\(String(describing: model.snapshot.progress[edition.id].map { "\($0.percent) finished=\($0.finished)" }))")
            player.seek(to: player.durationMs / 3)
            player.pause()
            await pause(1)
        }
        model.showPlayer = false
        await pause(1.5)
        shot("07-library-with-mini-player")

        // A shelf with two books on it.
        if model.snapshot.collections.isEmpty, let shelf = model.createCollection(named: "To read", containing: works.first?.id),
           works.count > 1 {
            await pause(0.5)
            if let fresh = model.snapshot.collections.first(where: { $0.id == shelf.id }) { model.toggle(workID: works[1].id, in: fresh) }
        }
        await pause(1)
        note("collections: \(model.snapshot.collections.map { "\($0.name) (\($0.workIDs.count))" })")
        model.libraryPath = []
        await pause(1.5)
        shot("07b-library-series")
        if let series = model.snapshot.works.compactMap(\.series).first {
            model.libraryPath = ["series:" + series]
            await pause(1.5)
            shot("07c-series")
            note("series page: \(series), \(model.snapshot.works.filter { $0.series == series }.count) books")
            model.libraryPath = []
        }
        model.tab = .downloads
        await pause(1.5)
        shot("08-downloads")
        model.tab = .settings
        await pause(4)
        shot("09-settings")
        note("sync error: \(model.syncError ?? "none"), last sync: \(model.snapshot.lastSyncAt)")
        finish()
    }

    private static func finish() {
        note("finished")
        exit(0)
    }
}
#endif
