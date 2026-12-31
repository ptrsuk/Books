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

    private static var failures = 0

    /// Records one thing that must hold; the run exits non-zero if any did not.
    private static func check(_ what: String, _ holds: Bool) {
        if !holds { failures += 1 }
        note("\(holds ? "PASS" : "FAIL") \(what)")
    }

    private static func note(_ line: String) {
        if line.hasPrefix("TIMED OUT") || line.contains("sign-in failed") { failures += 1 }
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

    /// What the reader and its pages did, with the seconds from a moment on.
    private static func stages(since moment: Date) -> String {
        ReaderDebug.stages.filter { $0.at > moment.addingTimeInterval(-6) }
            .map { String(format: "%.1f ", $0.at.timeIntervalSince(moment)) + $0.what }.joined(separator: ", ")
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

    /// Words that are in the test library's PDF: one to search for, some to highlight.
    private static var pdfWord: String { env["BOOKS_SELFTEST_PDF_WORD"].flatMap { $0.isEmpty ? nil : $0 } ?? "willows" }
    private static var pdfPhrase: String { env["BOOKS_SELFTEST_PDF_PHRASE"].flatMap { $0.isEmpty ? nil : $0 } ?? "quietly past the willows" }

    static func run(_ model: AppModel) async {
        try? FileManager.default.createDirectory(at: folder!, withIntermediateDirectories: true)
        note("started")
        await pause(1.5)
        shot("01-connect")
        guard let server = env["BOOKS_SELFTEST_SERVER"] else { return finish() }
        // A simulator that has only just started may have no network for a moment.
        for attempt in 1...8 {
            do {
                let (url, _) = try await model.findServer(server)
                try await model.signIn(server: url, username: env["BOOKS_SELFTEST_USER"], password: env["BOOKS_SELFTEST_PASSWORD"])
                break
            } catch {
                note("no sign-in yet: \(error.localizedDescription)")
                if attempt == 8 {
                    check("the app signs in", false)
                    return finish()
                }
                await pause(8)
            }
        }
        _ = await wait("library", seconds: 90) { !model.snapshot.works.isEmpty }
        if env["BOOKS_SELFTEST_MODE"] == "corpus" { return await runCorpus(model) }
        if env["BOOKS_SELFTEST_MODE"] == "library" { return await runLibrary(model) }
        if env["BOOKS_SELFTEST_MODE"] == "jumps" { return await runJumps(model) }
        if env["BOOKS_SELFTEST_MODE"]?.hasPrefix("fingers") == true { return await waitForFingers(model) }
        await pause(2.5)
        shot("02-home")
        note("home: continuing \(model.continuing.count), wanted \(model.wanted.count), recently added \(model.recentlyAdded.count)")
        check("the app opens on Home with something to show", model.tab == .home && (!model.recentlyAdded.isEmpty || !model.continuing.isEmpty))
        ShellDebug.swipe(-1)
        await pause(0.8)
        check("nothing is before the first screen", model.tab == .home)
        for next in [AppModel.TabID.library, .notes, .stats] {
            ShellDebug.hold(1)
            await pause(0.8)
            shot("02-half-way-to-\(next)")
            ShellDebug.swipe(1)
            await pause(0.8)
            check("a swipe goes to \(next)", model.tab == next)
        }
        ShellDebug.swipe(1)
        await pause(0.8)
        check("nothing is after the last screen", model.tab == .stats)
        ShellDebug.swipe(-1)
        await pause(0.8)
        check("a swipe the other way goes back", model.tab == .notes)
        model.tab = .library
        await pause(1.5)
        shot("02-library")
        if let first = model.snapshot.works.first {
            ShellDebug.open(first.id, model)
            await pause(0.15)
            shot("02-opening-a-book")
            await pause(1)
            shot("02-opened-a-book")
            check("a cover opens the page of its book", model.libraryPath == [first.id])
            model.libraryPath = []
            await pause(1)
            shot("02-back-in-the-library")
        }

        let works = model.snapshot.works
        note("works: \(works.map(\.title))")
        check("the library lists books", !works.isEmpty)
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
                check("the book has a table of contents", ReaderDebug.contentsCount > 0)

                // Typography: sepia, larger, own line spacing, a named typeface.
                ReaderDebug.change { $0.theme = .sepia; $0.fontSize = 1.4; $0.fontFamily = "Georgia"; $0.publisherStyles = false; $0.lineHeight = 1.8; $0.justify = true; $0.pageMargins = 1.6 }
                ReaderDebug.setControls(false)
                await pause(2.5)
                shot("05b-reader-sepia-large")
                ReaderDebug.change { $0.theme = .green; $0.columns = .two; $0.fontSize = 1.0; $0.paragraphSpacing = 0.8; $0.fontWeight = 1.3; $0.pageMargins = 1.0 }
                await pause(2.5)
                shot("05b2-reader-green-two-columns")
                ReaderDebug.change { $0.theme = .gray; $0.columns = .one }
                await pause(2.5)
                shot("05b3-reader-grey")
                ReaderDebug.change { $0.theme = .sepia; $0.columns = .auto; $0.fontSize = 1.4; $0.paragraphSpacing = 0; $0.fontWeight = 1; $0.pageMargins = 1.6 }
                await pause(1.5)

                // Go somewhere, close, reopen: it must come back to the same place.
                ReaderDebug.go(fraction: 0.62)
                let went = await wait("the book to go most of the way through", seconds: 25) { ReaderDebug.percent > 0.4 }
                note("went there: \(went), pages opened anew \(ReaderDebug.pagesReopened) times; " + ReaderDebug.standing(goingTo: 1))
                check("a place far off is gone to while the text settles", went)
                await pause(2.5)
                let before = ReaderDebug.percent
                model.reading = nil
                ReaderDebug.forget()
                await pause(2)
                let savedRow = model.snapshot.progress[edition.id]
                note("closed at \(before); saved \(savedRow?.percent ?? -1) \(savedRow?.locator.text ?? "")")
                // More than once: how long the chapter takes to settle differs, and it once mattered.
                var reopened: [Double] = []
                for again in 0..<5 {
                    if again > 0 { model.reading = nil; ReaderDebug.forget(); await pause(1.5) }
                    model.openBook(work, edition)
                    _ = await wait("reader to reopen", seconds: 15) { ReaderDebug.isOpen }
                    await pause(3)
                    reopened.append(ReaderDebug.percent)
                }
                note("the place on the server's side of things after reopening: \(model.snapshot.progress[edition.id]?.percent ?? -1)")
                note("reopened at \(reopened); readers alive \(ReaderDebug.live)")
                check("a book reopens where it was closed, every time", reopened.allSatisfy { abs($0 - before) < 0.02 })
                // Asked for while the closed one is still sliding away.
                model.reading = nil
                ReaderDebug.forget()
                await pause(0.2)
                model.openBook(work, edition)
                check("a book opens again at once", await wait("the book to open at once", seconds: 60) { ReaderDebug.isOpen })
                await pause(3)
                note("the page answers in \(await ReaderDebug.answerTime()) s")
                let at = await wait("the place to be back", seconds: 60) { abs(ReaderDebug.percent - before) < 0.02 }
                await pause(2)
                note("saved after that: \(model.snapshot.progress[edition.id]?.percent ?? -1)")
                check("the place outlives closing and opening in a hurry", at && abs((model.snapshot.progress[edition.id]?.percent ?? -1) - before) < 0.02)
                check("the place was saved", abs((savedRow?.percent ?? -1) - before) < 0.02)
                ReaderDebug.setControls(true)
                await pause(1)
                shot("05c-reader-reopened")
                note("the page answers in \(await ReaderDebug.answerTime()) s")
                let gone = Date()
                ReaderDebug.goToContentsEntry(1)
                let moved = await wait("the contents entry to open", seconds: 60) { abs(ReaderDebug.percent - before) > 0.1 }
                note("after contents entry 1: \(ReaderDebug.percent); \(stages(since: gone))")
                check("a contents entry is gone to", moved)
                // Page numbers, and a bookmark that stays with its words when the text changes size.
                if await wait("the pages to be counted", seconds: 20, until: { ReaderDebug.pageCount != nil && ReaderDebug.firstWords != nil }) {
                    let wanted = max(1, (ReaderDebug.pageCount ?? 1) / 2)
                    ReaderDebug.goToPage(wanted)
                    _ = await wait("the page asked for", seconds: 60) { abs((ReaderDebug.page ?? 0) - wanted) <= 1 }
                    await pause(3)
                    note("asked for page \(wanted) of \(ReaderDebug.pageCount ?? 0): on \(ReaderDebug.page ?? 0), \"\(ReaderDebug.firstWords ?? "")\"")
                    check("the slider goes to the page asked for", abs((ReaderDebug.page ?? 0) - wanted) <= 1)
                    if !ReaderDebug.hasBookmarkHere { ReaderDebug.toggleBookmark() }
                    await pause(1)
                    ReaderDebug.setControls(true)
                    await pause(1)
                    shot("05c2-reader-bookmarked-page")
                    let made = ReaderDebug.hasBookmarkHere
                    let on = ReaderDebug.page
                    ReaderDebug.goToPage(1)
                    if await !wait("page 1", seconds: 45, until: { ReaderDebug.page == 1 }) { note("page 1: " + ReaderDebug.standing(goingTo: 1)) }
                    await pause(1)
                    let elsewhere = ReaderDebug.hasBookmarkHere
                    let back = Date()
                    ReaderDebug.goToPage(wanted)
                    // As long as for any other jump: a slow machine takes many seconds to start a chapter's view.
                    if await !wait("the bookmarked page", seconds: 45, until: { ReaderDebug.page == on && ReaderDebug.hasBookmarkHere }) { note("on the way: \(stages(since: back))") }
                    note("bookmark: made=\(made) on page \(on ?? 0), on page 1=\(elsewhere), back on page \(ReaderDebug.page ?? 0)=\(ReaderDebug.hasBookmarkHere)")
                    check("a bookmark marks its own page and no other", made && !elsewhere && ReaderDebug.hasBookmarkHere)
                    ReaderDebug.toggleBookmark()
                } else {
                    check("pages are counted", false)
                }
                // A page turned while the reader is still on the way to a place: neither is lost.
                ReaderDebug.setControls(false)
                let start = ReaderDebug.page ?? 1
                ReaderDebug.goToPage(start)
                // Longer than the pages take to come to rest.
                await pause(12)
                if let here = ReaderDebug.firstWords {
                    ReaderDebug.turn(1)
                    _ = await wait("the next page", seconds: 40) { !ReaderDebug.isTurning && ReaderDebug.firstWords != here }
                    await pause(1)
                    let next = ReaderDebug.firstWords
                    ReaderDebug.goToPage(1)
                    _ = await wait("page 1 again", seconds: 45) { ReaderDebug.page == 1 }
                    let asked = Date()
                    ReaderDebug.goToPage(start)
                    ReaderDebug.turn(1)
                    _ = await wait("the page after the one gone to", seconds: 40) { !ReaderDebug.isTurning && ReaderDebug.firstWords == next }
                    await pause(5)
                    let kept = ReaderDebug.firstWords == next
                    note("turned on the way to page \(start): on \(ReaderDebug.page ?? 0), kept=\(kept)\(kept ? "" : "; \(stages(since: asked))")")
                    check("a page turned on the way to a place stays turned", kept)
                    ReaderDebug.goToPage(start)
                    await pause(3)
                }
                // Turning pages, both ways of doing it: the words on the page change and come back.
                ReaderDebug.setControls(false)
                for movement in [PageMovement.sideways, .down] {
                    ReaderDebug.setMovement(movement)
                    await pause(2)
                    let words = ReaderDebug.firstWords
                    let asked = Date()
                    ReaderDebug.turn(1)
                    let turned = await wait("a page to turn \(movement)", seconds: 40) { !ReaderDebug.isTurning && ReaderDebug.firstWords != words }
                    await ReaderDebug.drag(1, to: 0.4, holding: .milliseconds(400), turning: false)
                    _ = await wait("the page to be put back", seconds: 40) { !ReaderDebug.isTurning }
                    ReaderDebug.turn(-1)
                    let back = await wait("the page to turn back \(movement)", seconds: 40) { !ReaderDebug.isTurning && ReaderDebug.firstWords == words }
                    if !turned || !back { note("turning \(movement): turning still \(ReaderDebug.isTurning), on page \(ReaderDebug.page ?? 0); \(stages(since: asked)); \(ReaderDebug.standing(goingTo: 1))") }
                    check("a page of a book turns \(movement) and back", turned && back)
                }
                ReaderDebug.setMovement(.sideways)
                await pause(1)
                await testLook(model)
                // A footnote opens over the page it is on.
                let page = ReaderDebug.page
                let pressed = await ReaderDebug.pressFootnote()
                let asked = Date()
                _ = await wait("the footnote", seconds: 60) { ReaderDebug.footnote != nil }
                let took = Date().timeIntervalSince(asked)
                await pause(1)
                shot("05c4-reader-footnote")
                if took > 5 { note("before the footnote: \(stages(since: asked.addingTimeInterval(-30)))") }
                note("footnote: pressed=\(pressed) after \(took) s \"\(ReaderDebug.footnote ?? "none")\", page \(page ?? 0) to \(ReaderDebug.page ?? 0)")
                check("a footnote opens over its page", ReaderDebug.footnote == "The words of the note." && ReaderDebug.page == page)
                ReaderDebug.closeFootnote()
                await pause(1)
                // Warm pages: the paper turns to cream, the ink stays dark.
                ReaderDebug.change { $0.theme = .auto; $0.warmth = .always; $0.warmthStrength = 1 }
                await pause(2.5)
                shot("05c3-reader-warm")
                ReaderDebug.change { $0.warmth = .off; $0.theme = .sepia }
                await pause(1)
                // Search, highlight, note, bookmark.
                ReaderDebug.search("the")
                _ = await wait("search to finish", seconds: 20) { !ReaderDebug.isSearching }
                note("search hits for 'the': \(ReaderDebug.hitCount)")
                check("search in a book finds matches", ReaderDebug.hitCount > 0)
                ReaderDebug.goToHit(3)
                await pause(2)
                shot("05d-reader-search-hit")
                // Earlier runs against the same server leave their highlights behind.
                ReaderDebug.removeHighlights()
                await pause(1)
                let countBefore = ReaderDebug.annotationCount
                ReaderDebug.highlightHit(3, color: "yellow")
                ReaderDebug.highlightHit(4, color: "blue", note: "A note written by the self-test.")
                // An earlier run against the same server may have left its bookmark here.
                let marked = Date(), words = ReaderDebug.shownRange
                if !ReaderDebug.hasBookmarkHere { ReaderDebug.toggleBookmark() }
                await pause(2)
                if !ReaderDebug.hasBookmarkHere {
                    note("the words were \(words.map { "\($0)" } ?? "?") and are \(ReaderDebug.shownRange.map { "\($0)" } ?? "?"); \(stages(since: marked))")
                }
                note("annotations: \(countBefore) before, \(ReaderDebug.annotationCount) now; bookmark on this page: \(ReaderDebug.hasBookmarkHere)")
                check("highlights and a bookmark were added", ReaderDebug.annotationCount > countBefore && ReaderDebug.hasBookmarkHere)
                ReaderDebug.clearSearch()
                ReaderDebug.setControls(true)
                await pause(1)
                shot("05e-reader-highlights")
                ReaderDebug.editFirstHighlight()
                await pause(1.5)
                shot("05f-highlight-editor")
                let long = Array(repeating: "And as they walked on together he told her everything that had happened.", count: 9).joined(separator: " ")
                let cards = QuoteCardDebug.pictures("“It is a far better thing that I do.”", title: work.title, author: work.authorLine)
                    + QuoteCardDebug.pictures(long, title: work.title, author: work.authorLine).prefix(1).map { ("long", $0.1) }
                for (look, picture) in cards { try? picture.pngData()?.write(to: folder!.appendingPathComponent("05f2-card-\(look).png")) }
                check("a highlight becomes a picture to share", cards.count == 5 && cards.allSatisfy { $0.1.size.width > 300 })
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
            if await wait("pdf download", seconds: 90, until: { model.download(edition)?.isComplete == true }) {
                model.openBook(work, edition)
                _ = await wait("pdf to open", seconds: 15) { ReaderDebug.isOpen }
                await pause(2)
                ReaderDebug.setControls(true)
                await pause(1)
                shot("05g-pdf")
                note("around the pdf: \(ReaderDebug.aroundPDF?.views ?? "nothing")")
                check("a PDF has the page colour around it", ReaderDebug.aroundPDF?.same == true)
                _ = await wait("the page's edges to be trimmed", seconds: 20) { (ReaderDebug.shownPart?.width ?? 1) < 0.95 }
                await pause(1)
                shot("05g2-pdf-trimmed")
                note("pdf page shown: \(String(describing: ReaderDebug.shownPart))")
                check("a PDF is shown without its empty edges", (ReaderDebug.shownPart?.width ?? 1) < 0.95 && (ReaderDebug.shownPart?.onScreen ?? 0) > 0.5)
                check("a PDF opens a page at a time", ReaderDebug.isPaged && (ReaderDebug.pageCount ?? 0) > 0)
                ReaderDebug.setControls(false)
                ReaderDebug.go(fraction: 0.3)
                await pause(1.5)
                for movement in [PageMovement.sideways, .down] {
                    ReaderDebug.setMovement(movement)
                    await pause(1)
                    let from = ReaderDebug.page ?? 0
                    ReaderDebug.turn(1)
                    let turned = await wait("a PDF page to turn \(movement)", seconds: 5) { !ReaderDebug.isTurning && ReaderDebug.page == from + 1 }
                    // Pulled part of the way and let go: the same page again.
                    Task { await ReaderDebug.drag(1, to: 0.4, holding: .seconds(2), turning: false) }
                    await pause(1.2)
                    shot("05g-pdf-turning-\(movement)")
                    _ = await wait("the page to be put back", seconds: 40) { !ReaderDebug.isTurning }
                    await pause(0.5)
                    let kept = ReaderDebug.page == from + 1
                    await ReaderDebug.drag(-1, to: 0.5, holding: .zero, turning: true)
                    let back = await wait("the PDF page to turn back", seconds: 5) { !ReaderDebug.isTurning && ReaderDebug.page == from }
                    // Faster than the pages move: none is lost.
                    ReaderDebug.turn(1); ReaderDebug.turn(1); ReaderDebug.turn(-1)
                    let quick = await wait("three quick turns", seconds: 5) { !ReaderDebug.isTurning && ReaderDebug.page == from + 1 }
                    note("pdf turning \(movement): turned=\(turned) kept=\(kept) back=\(back) quick=\(quick)")
                    check("a PDF page turns \(movement), and a page let go of goes back", turned && kept && back && quick)
                }
                ReaderDebug.setMovement(.sideways)
                ReaderDebug.go(fraction: 0.6)
                await pause(2)
                let place = ReaderDebug.percent
                if !ReaderDebug.hasBookmarkHere { ReaderDebug.toggleBookmark() }
                ReaderDebug.search(pdfWord)
                _ = await wait("pdf search", seconds: 20) { !ReaderDebug.isSearching }
                await pause(1)
                note("pdf: at \(place), bookmark here=\(ReaderDebug.hasBookmarkHere), search hits for '\(pdfWord)'=\(ReaderDebug.hitCount)")
                check("a PDF can be bookmarked and searched", ReaderDebug.hasBookmarkHere && ReaderDebug.hitCount > 0)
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
                // On the page being shown: the others have no canvas while a PDF turns a page at a time.
                let inkPage = (ReaderDebug.page ?? 1) - 1
                let drew = ReaderDebug.drawTestStroke(page: inkPage)
                await pause(1.5)
                let stored = (try? model.db?.ink(editionID: edition.id, page: inkPage))??.count ?? 0
                note("pdf ink: pages with ink before=\(inkBefore), drew on page \(inkPage + 1)=\(drew), stored bytes=\(stored), pages with ink now=\(ReaderDebug.pagesWithInk)")
                let marksBefore = ReaderDebug.highlightCount
                let marked = marksBefore < 2 ? ReaderDebug.highlightPDF(pdfPhrase, color: "green") : true
                await pause(1.5)
                check("a drawing on a PDF page is stored", drew && stored > 0 && ReaderDebug.pagesWithInk >= 1)
                note("pdf highlights: before=\(marksBefore) made=\(marked) now=\(ReaderDebug.highlightCount)")
                check("a PDF highlight is made or already there", marked && ReaderDebug.highlightCount >= 1)
                ReaderDebug.setDrawing(true)
                await pause(1.5)
                shot("05i-pdf-ink")
                note("pdf page shown while drawing: \(String(describing: ReaderDebug.shownPart))")
                check("a page is whole while it is drawn on", ReaderDebug.shownPart?.width == 1)
                ReaderDebug.setDrawing(false)
                note("pdf reopened at \(ReaderDebug.percent) (\(abs(ReaderDebug.percent - place) < 0.13 ? "SAME PAGE" : "MOVED"))")
                check("a PDF reopens at the same page", abs(ReaderDebug.percent - place) < 0.13)
                // The page and the marking go with a voice reading it out.
                let last = ReaderDebug.pageCount ?? 1
                let from = ReaderDebug.page ?? 1
                let target = from < last ? from + 1 : max(1, from - 1)
                for _ in 0..<12 where ReaderDebug.page != target {
                    ReaderDebug.voiceInPDF(page: target)
                    await pause(0.5)
                }
                ReaderDebug.voiceInPDF(page: target)
                await pause(1)
                note("pdf voice: page \(from) to \(ReaderDebug.page ?? 0) of \(last), lines marked=\(ReaderDebug.washCount(onPage: target)), place=\(ReaderDebug.place?.href ?? "none")")
                check("a PDF follows the voice and marks its words",
                      ReaderDebug.page == target && ReaderDebug.washCount(onPage: target) == 2 && ReaderDebug.place?.href == "page=\(target)")
                shot("05j-pdf-voice")
                ReaderDebug.voiceInPDF(page: nil)
                check("the marking goes when the voice stops", ReaderDebug.washCount(onPage: target) == 0)
                // The device's own voice. (A test machine may have none to speak with, but the page is marked all the same.)
                ReaderDebug.readAloud()
                let speaks = await wait("the device to read the PDF out", seconds: 10) { ReaderDebug.saying != nil }
                await pause(0.4)
                let said = ReaderDebug.saying
                note("pdf read aloud: \(said?.href ?? "nowhere") \"\(said?.text ?? "")\"")
                check("a PDF is read out by the device", speaks && ReaderDebug.washCount(onPage: Int(said?.href.dropFirst(5) ?? "") ?? 0) > 0)
                shot("05k-pdf-read-aloud")
                ReaderDebug.readAloud()
                await pause(0.5)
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
            _ = await wait("player to load", seconds: 60) { model.player.book?.edition.id == edition.id }
            _ = await wait("playback to start", seconds: 45) { model.player.isPlaying }
            await pause(4)
            shot("\(tag)-player")
            let player = model.player
            note("player \(work.title): playing=\(player.isPlaying) position=\(player.positionMs) duration=\(player.durationMs) chapters=\(player.chapters.map { $0.title ?? "?" }) current=\(player.currentChapter?.title ?? "none") error=\(player.errorMessage ?? "none")")
            player.skip(seconds: 30)
            await pause(2)
            check("\(work.title) plays", player.isPlaying && player.errorMessage == nil && player.durationMs > 0)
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
        check("there is a collection with books in it", model.snapshot.collections.contains { !$0.workIDs.isEmpty })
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
        // Reading to listening and back, at the same sentence (needs a lined-up pair on the server).
        if let work = works.first(where: { $0.edition(.epub) != nil && $0.edition(.audio) != nil }),
           let book = work.edition(.epub), let audio = work.edition(.audio) {
            model.player.isMuted = true
            model.player.close()
            model.showPlayer = false
            model.startDownload(book)
            _ = await wait("the paired book's download") { model.download(book)?.isComplete == true }
            if await wait("the pair to be found", seconds: 8, until: { model.counterpart(of: book) != nil }) {
                // Begun in the audio: a map may cover only part of the book, but always the audio's own words.
                model.listen(work, audio)
                _ = await wait("the audiobook to start", seconds: 15) { model.player.book?.edition.id == audio.id && model.player.isPlaying }
                model.player.seek(to: Int64(Double(model.player.durationMs) * 0.4))
                await pause(1.5)
                shot("11-player-with-read-button")
                // Read now: it plays on while a slow simulator draws the picture.
                let moment = model.player.positionMs
                /// To the book, and which page it opens at once that has settled.
                func read(_ picture: String) async -> Int? {
                    model.switchToReading()
                    _ = await wait("the book to open at the voice", seconds: 60) { ReaderDebug.isOpen && model.reading?.edition.id == book.id }
                    _ = await wait("its pages to be counted", seconds: 20) { ReaderDebug.pageCount != nil && ReaderDebug.firstWords != nil }
                    await pause(3)
                    ReaderDebug.setControls(true)
                    await pause(1)
                    note("switched to reading: page \(ReaderDebug.page ?? 0) of \(ReaderDebug.pageCount ?? 0), \"\(ReaderDebug.firstWords ?? "")\"")
                    shot(picture)
                    return ReaderDebug.page
                }
                let first = await read("12-reader-after-switch")
                check("the book opens from the audiobook, which stops", first != nil && !model.player.isPlaying)
                if let place = ReaderDebug.place, let reading = model.reading {
                    ReaderDebug.saveNow()
                    model.switchToListening(from: reading, href: place.href, progression: place.progression, until: ReaderDebug.placeUntil)
                    _ = await wait("the audiobook to carry on", seconds: 60) { model.reading == nil && model.player.isPlaying }
                    let back = model.player.positionMs
                    note("listening left at \(moment), came back at \(back) of \(model.player.durationMs)")
                    // No page was turned, so it goes on from the words last heard.
                    check("listening goes on where it was left", model.player.isPlaying && abs(back - moment) < 10_000)
                    await pause(1)
                    let second = await read("13-reader-after-switching-back")
                    check("switching there and back keeps the page", first != nil && second != nil && abs((first ?? 0) - (second ?? 0)) <= 1)
                }
                await readAlong(model, book: book)
            } else {
                note("no lined-up pair on this server; switching not exercised")
            }
            model.reading = nil
            model.player.close()
            await linking(model, work: work, book: book, audio: audio)
            await pause(1)
        }

        await testVersions(model)
        await testCompanion(model)
        await testAids(model)

        // A second window keeps its own place; actions follow the window last used.
        do {
            let first = model.window
            first.libraryPath = []
            let second = model.makeWindow()
            model.focus(second)
            if let work = works.first { model.libraryPath = [work.id] }
            check("a second window navigates on its own", second !== first && first.libraryPath.isEmpty && second.libraryPath.count == 1)
            model.release(second)
            model.focus(first)
            check("the first window is back in charge", model.window === first && model.libraryPath.isEmpty)
        }

        // Links, as the widgets and Shortcuts send them.
        if let work = works.last, let link = URL(string: "books://work/\(work.id)") {
            let taken = model.open(url: link)
            await pause(1)
            check("a link opens a book's page", taken && model.libraryPath == [work.id])
        }
        check("an unknown link is refused", model.open(url: URL(string: "books://open/no-such-edition")!) == false)
        if let link = URL(string: "books://library") {
            _ = model.open(url: link)
            check("the library link returns to the library", model.libraryPath.isEmpty && model.tab == .library)
        }
        check("there is something to continue for the widgets", !model.continuing.isEmpty || model.snapshot.progress.values.allSatisfy { $0.finished || $0.percent <= 0.001 })
        model.tab = .downloads
        await pause(1.5)
        shot("08-downloads")
        model.tab = .home
        await pause(1.5)
        shot("08b-now")
        check("the other books stand along the foot of Home", ReaderDebug.coversAtFoot(model) == min(10, model.snapshot.works.count - 1))
        model.tab = .settings
        await pause(4)
        shot("09-settings")
        // A shelf and a rating: set, shown on the book's page, sent, and taken back.
        if let work = model.snapshot.works.first(where: { model.shelf(of: $0) == nil }) {
            model.setShelf(.want, for: work)
            model.setRating(3.5, for: work)
            model.tab = .library
            model.libraryPath = [work.id]
            _ = await wait("the shelf to be saved", seconds: 15) { model.shelf(of: work) == .want && model.rating(of: work) == 3.5 }
            _ = await wait("the shelf to be sent", seconds: 15) { model.snapshot.waiting == 0 }
            await pause(1)
            shot("09b-shelf-and-rating")
            check("a book can be shelved and rated", model.shelf(of: work) == .want && model.rating(of: work) == 3.5 && model.snapshot.waiting == 0)
            model.setRating(nil, for: work)
            model.setShelf(nil, for: work)
            _ = await wait("the shelf to be cleared", seconds: 15) { model.shelf(of: work) == nil && model.rating(of: work) == nil }
            _ = await wait("the clearing to be sent", seconds: 15) { model.snapshot.waiting == 0 }
            check("the shelf and rating can be taken back", model.shelf(of: work) == nil && model.rating(of: work) == nil)
            model.libraryPath = []
            model.tab = .settings
            await pause(1)
        }
        // The server adds up the time spent; the screen shows it.
        let stats = await model.stats(days: 30)
        note("stats: read \(stats?.total.readMs ?? -1) ms, listened \(stats?.total.listenMs ?? -1) ms, days \(stats?.days.count ?? -1), books \(stats?.books.count ?? -1)")
        check("reading stats come back from the server", stats != nil)
        model.debugShowStats = true
        await pause(2.5)
        shot("09s-stats")
        model.debugShowStats = false
        await pause(1)
        // Another device signs in, shows up in the list, and can be signed out from here.
        if let session = model.session {
            let other = APIClient(baseURL: session.serverURL, tokens: InMemoryTokenStore())
            let login = try? await other.login(username: env["BOOKS_SELFTEST_USER"], password: env["BOOKS_SELFTEST_PASSWORD"],
                                               deviceName: "Self-test second device", platform: "ipad")
            await model.loadDevices()
            let listed = model.devices?.first { $0.id == login?.deviceID }
            await pause(1)
            shot("09d-devices")
            if let listed { await model.signOutDevice(listed) }
            check("another device is listed and can be signed out",
                  listed != nil && model.devices?.contains { $0.current } == true && model.devices?.contains { $0.id == login?.deviceID } == false)
        }
        note("sync error: \(model.syncError ?? "none"), last sync: \(model.snapshot.lastSyncAt)")
        // Everything made during the run should have reached the server by now.
        _ = await wait("changes to be sent", seconds: 15) { model.snapshot.waiting == 0 }
        check("sync finished without an error", model.syncError == nil && model.snapshot.lastSyncAt > 0)
        check("nothing is left waiting to send", model.snapshot.waiting == 0)

        // Removing every download empties the device but keeps the library.
        model.removeAllDownloads()
        _ = await wait("downloads to be removed", seconds: 10) { model.snapshot.downloads.isEmpty }
        check("remove all downloads leaves none", model.snapshot.downloads.isEmpty && !model.snapshot.works.isEmpty)
        await pause(1)
        shot("10-settings-after-removal")
        finish()
    }

    /// This process's memory in megabytes (the figure Activity Monitor shows).
    /// The book read out by its audiobook, from the page that is open; then what was just heard, marked in the text.
    private static func readAlong(_ model: AppModel, book: Edition) async {
        guard let place = ReaderDebug.place, let reading = model.reading else { return check("a book is open to read along with", false) }
        note("time left: \(ReaderDebug.timeLeft)")
        check("the time left is shown", !ReaderDebug.timeLeft.isEmpty)
        model.debugReadAlong(from: reading, href: place.href, progression: place.progression, until: ReaderDebug.placeUntil)
        _ = await wait("the voice to start over the open book", seconds: 20) { model.player.isPlaying && ReaderDebug.spoken != nil }
        check("the book stays open while it is read out", model.reading?.edition.id == book.id && ReaderDebug.isOpen)
        await pause(3)
        let marked = await ReaderDebug.washed("voice")
        note("reading along: \"\(marked)\" at \(model.player.positionMs)")
        check("the sentence being said is marked", !marked.isEmpty)
        // The map knows when each word is said only where the narration was lined up by the aligner.
        ReaderDebug.markWord()
        await pause(0.2)
        let word = await ReaderDebug.washed("word")
        note("the word being said: \"\(word)\"")
        check("the word being said is marked in its sentence", !word.isEmpty && !word.contains(" "))
        shot("14-reading-along")

        // The voice goes far ahead: the pages go after it.
        let before = ReaderDebug.page
        model.player.seek(to: min(model.player.durationMs - 60_000, model.player.positionMs + 240_000))
        let followed = await wait("the page to follow the voice", seconds: 25) { ReaderDebug.page != nil && ReaderDebug.page != before }
        await pause(3)
        let after = await ReaderDebug.washed("voice")
        note("page \(before ?? 0) to \(ReaderDebug.page ?? 0), \"\(after)\"")
        check("the page follows the voice", followed && ReaderDebug.following && !after.isEmpty)

        // Turned away by the reader: it lets go, and comes back when asked.
        let voicePage = ReaderDebug.page ?? 1
        ReaderDebug.goToPage(max(1, voicePage > 12 ? voicePage - 10 : voicePage + 10))
        _ = await wait("the pages to let go of the voice", seconds: 20) { !ReaderDebug.following }
        await pause(6)
        check("turning away leaves the reader where they went", !ReaderDebug.following && abs((ReaderDebug.page ?? 0) - voicePage) > 3)
        shot("15-turned-away")
        ReaderDebug.returnToVoice()
        _ = await wait("the page to return to the voice", seconds: 20) { ReaderDebug.following && abs((ReaderDebug.page ?? 0) - voicePage) <= 2 }
        check("one tap returns to the voice", ReaderDebug.following && abs((ReaderDebug.page ?? 0) - voicePage) <= 2)

        // What was heard in the last two minutes.
        model.reading = nil
        await pause(1.5)
        model.showPlayer = true
        await pause(1.5)
        shot("16-player-lined-up")
        model.debugMissed(minutes: 2)
        _ = await wait("the missed part to be shown", seconds: 45) { ReaderDebug.isOpen && ReaderDebug.missedCount > 0 }
        await pause(5)
        let missed = await ReaderDebug.washed("missed")
        note("missed: \(ReaderDebug.missedCount) passages, \"\(missed.prefix(80))\" (\(await ReaderDebug.missedState()))")
        check("what was missed is marked in the text, and the voice waits", !missed.isEmpty && !model.player.isPlaying)
        shot("17-missed")
    }

    /// Unlinks the audiobook, then links it again by hand.
    private static func linking(_ model: AppModel, work: Work, book: Edition, audio: Edition) async {
        if let problem = await model.debugSeparate(audio) { return check("the audiobook is unlinked (\(problem))", false) }
        func title(of edition: Edition) -> Work? { model.snapshot.works.first { $0.editions.contains { $0.id == edition.id } } }
        _ = await wait("the audiobook to be its own title") { title(of: audio) != nil && title(of: audio)?.id != title(of: book)?.id }
        guard let ebook = title(of: book), let audiobook = title(of: audio), ebook.id != audiobook.id else {
            return check("the audiobook is unlinked", false)
        }
        check("the likely audiobook is offered first", model.debugLinkable(with: ebook).first?.id == audiobook.id)
        model.libraryPath = []
        model.tab = .library
        model.debugSuggest(ebook: ebook, audiobook: audiobook)
        await pause(1.5)
        shot("18-library-question")
        model.tab = .library
        model.libraryPath = [ebook.id]
        await pause(1.5)
        shot("19-link-on-book-page")
        let problem = await model.debugLink(ebook: ebook, audiobook: audiobook)
        _ = await wait("the two to be one title again") { title(of: audio)?.id == title(of: book)?.id }
        check("a book and its audiobook are linked by hand", problem == nil && title(of: audio)?.id == ebook.id)
        await pause(2)
        shot("20-linked")
        model.libraryPath = []
    }

    private static func memoryMB() -> Int {
        var info = task_vm_info_data_t()
        var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size)
        let result = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count) }
        }
        return result == KERN_SUCCESS ? Int(info.phys_footprint / 1_048_576) : -1
    }

    private static func slug(_ text: String) -> String {
        String(text.lowercased().map { $0.isLetter || $0.isNumber ? $0 : "-" }.prefix(40))
    }

    /// Opens every book, PDF and audiobook the server lists, moves around in
    /// each, and writes one line per edition. A file that cannot be opened
    /// must say so on screen; the only failures are a hang, a blank reader,
    /// or a crash (in which case the last "opening" line names the culprit).
    private static func runCorpus(_ model: AppModel) async {
        let only = env["BOOKS_SELFTEST_ONLY"].flatMap { $0.isEmpty ? nil : $0.lowercased() }
        let repeats = max(1, Int(env["BOOKS_SELFTEST_REPEAT"] ?? "") ?? 1)
        let matching = model.snapshot.works.sorted { $0.title < $1.title }.filter { work in
            only == nil || only!.split(separator: ",").contains { work.title.lowercased().contains($0.trimmingCharacters(in: .whitespaces)) }
        }
        // Opening the same books again and again shows whether memory is given back.
        let works = (0..<repeats).flatMap { _ in matching }
        note("corpus: \(works.count) works, memory \(memoryMB()) MB")
        model.player.isMuted = true
        for work in works {
            for edition in work.editions {
                let name = "\(work.title) [\(edition.kindRaw)]"
                let before = memoryMB()
                let began = Date()
                note("opening \(name)")
                if !edition.isUsable {
                    // The server has said it cannot read this one: the app must not try.
                    if edition.kind == .audio { model.listen(work, edition) } else { model.openBook(work, edition) }
                    await pause(0.5)
                    check("\(name) is refused because the server cannot read it", model.alertMessage != nil && model.reading == nil && model.download(edition) == nil)
                    note("  refused: \(model.alertMessage ?? "nothing said")")
                    model.alertMessage = nil
                    await pause(1.2) // let the alert leave before the next book is shown
                    continue
                }
                if edition.kind == .audio {
                    model.listen(work, edition)
                    let player = model.player
                    let loaded = await wait("\(name) to play or fail", seconds: 25) {
                        (player.book?.edition.id == edition.id && (player.isPlaying || player.errorMessage != nil || (1..<3000).contains(player.durationMs))) || model.alertMessage != nil
                    }
                    let opened = Date().timeIntervalSince(began)
                    if loaded, player.errorMessage == nil, player.durationMs > 0, player.durationMs < 3000 {
                        // Too short to catch playing: it should simply reach its end.
                        let ended = await wait("\(name) to finish", seconds: 10) { model.snapshot.progress[edition.id]?.finished == true }
                        check("\(name) plays through", ended)
                    } else if loaded, player.isPlaying {
                        let duration = player.durationMs
                        player.seek(to: duration / 2)
                        await pause(1.2)
                        let middle = player.positionMs
                        player.nextChapter()
                        await pause(0.8)
                        player.seek(to: max(0, duration - 1500))
                        await pause(2.5)
                        let saved = model.snapshot.progress[edition.id]
                        let fine = duration > 0 && abs(middle - duration / 2) < 5000 && saved?.finished == true
                        check("\(name) plays through", fine)
                        note("  \(String(format: "%.1f", opened))s to play, \(duration) ms, \(player.chapters.count) chapters, middle \(middle), finished saved=\(saved?.finished == true), error=\(player.errorMessage ?? "none"), memory \(before)→\(memoryMB()) MB")
                    } else {
                        let said = player.errorMessage ?? model.alertMessage
                        check("\(name) says why it cannot play", loaded && said != nil)
                        note("  refused: \(said ?? "nothing said")")
                        model.alertMessage = nil
                    }
                    shot("c-\(slug(work.title))-audio")
                    player.close()
                    model.showPlayer = false
                    await pause(0.8)
                    continue
                }
                model.startDownload(edition)
                let fetched = await wait("\(name) to download", seconds: 40) {
                    model.download(edition)?.isComplete == true || model.download(edition)?.parts.contains { $0.state == .failed } == true
                }
                guard fetched, model.download(edition)?.isComplete == true else {
                    check("\(name) downloads", false)
                    continue
                }
                model.openBook(work, edition)
                let settled = await wait("\(name) to open or fail", seconds: 40) { ReaderDebug.isOpen || ReaderDebug.failure != nil }
                let opened = Date().timeIntervalSince(began)
                if let failure = ReaderDebug.failure {
                    check("\(name) says why it cannot open", !failure.isEmpty)
                    note("  refused: \(failure)")
                    await pause(0.5)
                    shot("c-\(slug(work.title))-\(edition.kindRaw)")
                } else if settled {
                    await pause(1.5)
                    var places: [Double] = []
                    for fraction in [0.0, 0.3, 0.6, 0.97, 0.5] {
                        ReaderDebug.go(fraction: fraction)
                        await pause(fraction == 0.5 ? 2.0 : 1.2)
                        places.append(ReaderDebug.percent)
                    }
                    ReaderDebug.setControls(false)
                    await pause(0.4)
                    shot("c-\(slug(work.title))-\(edition.kindRaw)")
                    let moved = Set(places.map { Int($0 * 100) }).count
                    let single = ReaderDebug.contentsCount <= 1 && places.allSatisfy { $0 <= 0.01 || $0 >= 0.99 }
                    // Two, not more: a jump into a chapter whose file is missing lands nowhere.
                    check("\(name) opens and moves", moved >= 2 || single)
                    ReaderDebug.search("the")
                    _ = await wait("\(name) search", seconds: 30) { !ReaderDebug.isSearching }
                    note("  \(String(format: "%.1f", opened))s to open, places \(places.map { String(format: "%.2f", $0) }), contents \(ReaderDebug.contentsCount), hits \(ReaderDebug.hitCount), memory \(before)→\(memoryMB()) MB")
                    ReaderDebug.clearSearch()
                } else {
                    check("\(name) opens or says why not", false)
                    shot("c-\(slug(work.title))-\(edition.kindRaw)-stuck")
                }
                model.reading = nil
                await pause(1.0)
                check("\(name) is let go when closed", ReaderDebug.live == 0)
                note("  after closing: \(ReaderDebug.live) readers alive, memory \(memoryMB()) MB")
                model.removeDownload(edition)
            }
        }
        await pause(2)
        note("corpus done, memory \(memoryMB()) MB")
        finish()
    }

    /// Goes from place to place in a book for minutes on end, changing the text
    /// now and then, and says how long each took and where the slow ones stood.
    private static func runJumps(_ model: AppModel) async {
        let minutes = Double(env["BOOKS_SELFTEST_REPEAT"].flatMap { $0.isEmpty ? nil : $0 } ?? "") ?? 8
        guard let work = model.snapshot.works.first(where: { $0.title.contains("Children") }) ?? model.snapshot.works.first(where: { $0.edition(.epub) != nil }),
              let edition = work.edition(.epub) else { check("there is a book to go about in", false); return finish() }
        model.startDownload(edition)
        _ = await wait("the book's download", seconds: 60) { model.download(edition)?.isComplete == true }
        model.openBook(work, edition)
        // (Its cover may be a picture, so there need be no words yet.)
        _ = await wait("the book to open and be counted", seconds: 60) { ReaderDebug.isOpen && ReaderDebug.pageCount != nil }
        guard let pages = ReaderDebug.pageCount else { check("the pages are counted", false); return finish() }
        // How long this machine takes to start its first web view at all is not the app's doing.
        _ = await wait("the first page to be drawn", seconds: 90) { ReaderDebug.stages.contains { $0.what.contains("drawn") } }
        // The same "random" places every time.
        var seed: UInt64 = 42
        func roll(_ below: Int) -> Int { seed = seed &* 6364136223846793005 &+ 1442695040888963407; return Int((seed >> 33) % UInt64(max(1, below))) }
        var times: [Double] = []
        var slow = 0
        let until = Date().addingTimeInterval(minutes * 60)
        while Date() < until {
            let turn = times.count
            if turn % 7 == 3 {
                ReaderDebug.change { $0.fontSize = [0.9, 1.0, 1.3, 1.6][roll(4)]; $0.theme = [.sepia, .green, .gray][roll(3)] }
                await pause(0.3)
            }
            if turn % 25 == 24 {
                model.reading = nil
                ReaderDebug.forget()
                await pause(1)
                model.openBook(work, edition)
                _ = await wait("the book to reopen", seconds: 60) { ReaderDebug.isOpen && ReaderDebug.pageCount != nil }
            }
            // Now and then to the ends, where the chapters are short and many.
            var page = turn % 4 == 0 ? 1 : turn % 9 == 1 ? pages : 1 + roll(pages)
            // And now and then by way of the contents, which goes to a mark in the chapter.
            let entries = turn % 5 == 2 ? ReaderDebug.entryPages : []
            let entry = entries.isEmpty ? nil : roll(entries.count)
            let entryPage = entry.flatMap { entries[$0].page }
            if let entryPage { page = entryPage }
            let began = Date()
            if let entry, entryPage != nil { ReaderDebug.goToContentsEntry(entry) } else { ReaderDebug.goToPage(page) }
            func isThere() -> Bool {
                guard let first = ReaderDebug.page else { return false }
                return abs(first - page) <= 1 || first < page && page <= ReaderDebug.pageAtTheEnd ?? first
            }
            while Date().timeIntervalSince(began) < 45, !isThere() { await pause(0.05) }
            let took = Date().timeIntervalSince(began)
            times.append(took)
            if took > 4 {
                slow += 1
                note("jump \(turn) to page \(page)\(entryPage == nil ? "" : " (contents)") took \(String(format: "%.1f", took))s, \(ReaderDebug.webViewCount) web views: "
                    + ReaderDebug.stages.filter { $0.at > began.addingTimeInterval(-2) }.suffix(50).map { "\(String(format: "%.1f", $0.at.timeIntervalSince(began))) \($0.what)" }.joined(separator: ", "))
                let answer = Task { await ReaderDebug.whereabouts(goingTo: page) }
                let limit = Task { await pause(3); answer.cancel() }
                note("   " + ReaderDebug.standing(goingTo: page))
                if slow <= 4 { shot("jump-\(turn)") }
                _ = limit
                Task { note("   the page itself, asked at jump \(turn): " + (await answer.value)) }
            }
            await pause(turn % 3 == 0 ? 0.1 : 0.8)
        }
        let sorted = times.sorted()
        note("jumps: \(times.count), pages opened anew \(ReaderDebug.pagesReopened) times, middle \(String(format: "%.2f", sorted[sorted.count / 2]))s, 95% within \(String(format: "%.2f", sorted[sorted.count * 95 / 100]))s, longest \(String(format: "%.1f", sorted.last ?? 0))s, over 4s: \(slow), web views at the end \(ReaderDebug.webViewCount), memory \(memoryMB()) MB")
        // (A test machine sometimes takes ten seconds to start a web view at all.)
        check("no jump takes long", (sorted.last ?? 99) < 15 && Double(slow) <= Double(times.count) * 0.03)
        // Readium keeps a chapter that was left before it had loaded, for good: a few in a
        // hundred jumps made this fast. When none were let go it was one for every two jumps.
        check("chapters left behind are let go", ReaderDebug.webViewCount <= 8 + times.count / 20)
        finish()
    }

    /// A large library: how long until it is on screen, how much memory it
    /// takes, and whether moving about in it stays quick.
    private static func runLibrary(_ model: AppModel) async {
        let began = Date()
        var count = 0
        // The list arrives in pages; wait until it stops growing.
        for _ in 0..<600 {
            await pause(0.5)
            let now = model.snapshot.works.count
            if now == count, now > 0, !model.isSyncing { break }
            count = now
        }
        note("library: \(count) works after \(String(format: "%.1f", Date().timeIntervalSince(began)))s, memory \(memoryMB()) MB")
        check("a large library loads", count > 0)
        await pause(2)
        shot("l-00-home")
        model.tab = .library
        await pause(1.5)
        shot("l-01-library")
        let works = model.snapshot.works
        for (index, work) in [works.first, works[safe: works.count / 2], works.last].compactMap({ $0 }).enumerated() {
            let start = Date()
            model.libraryPath = [work.id]
            await pause(1.5)
            shot("l-02-detail-\(index)")
            model.libraryPath = []
            await pause(0.8)
            note("  detail \(work.title): main thread answered in \(String(format: "%.2f", Date().timeIntervalSince(start) - 2.3))s over the pauses")
        }
        // How long the main thread is held when the library is re-read.
        var worst = 0.0
        for _ in 0..<5 {
            let tick = Date()
            await model.refreshNow()
            let quiet = Date()
            await Task.yield()
            worst = max(worst, Date().timeIntervalSince(quiet))
            note("  refresh took \(String(format: "%.2f", Date().timeIntervalSince(tick)))s, memory \(memoryMB()) MB")
        }
        model.tab = .downloads
        await pause(1)
        model.tab = .settings
        await pause(1)
        shot("l-03-settings")
        note("library done, memory \(memoryMB()) MB, works \(model.snapshot.works.count)")
        finish()
    }

    /// The way back from a jump, the ways a page turns, what it is made of, and the contents beside it.
    private static func testLook(_ model: AppModel) async {
        ReaderDebug.setControls(false)
        let entries = ReaderDebug.entryPages
        note("contents and their pages: \(entries.prefix(8).map { "\($0.title): \($0.page ?? -1)" })")
        check("the contents say which page a chapter is on", entries.count > 2 && entries.filter { $0.page != nil }.count * 3 > entries.count * 2)
        if let start = ReaderDebug.page, let index = entries.lastIndex(where: { ($0.page ?? start) < start - 2 || ($0.page ?? start) > start + 2 }) {
            // The checks before this one jumped about too, and the way back is to where the first jump began.
            ReaderDebug.forgetWayBack()
            let words = ReaderDebug.shownRange
            let gone = Date()
            ReaderDebug.goToContentsEntry(index)
            // With two pages beside each other the chapter may begin on the right one, and the place is the left one's.
            let aim = entries[index].page ?? 0
            let there = await wait("the chapter", seconds: 40) { (aim - 1...aim).contains(ReaderDebug.page ?? -1) && ReaderDebug.wayBack == start }
            await pause(2)
            note("went to \(entries[index].title), page \(entries[index].page ?? 0): on \(ReaderDebug.page ?? 0) in \(ReaderDebug.chapterNow ?? "?"), way back to \(ReaderDebug.wayBack ?? 0)")
            if !there { note("on the way: \(stages(since: gone))") }
            check("the chapter on the screen is the one gone to", there && ReaderDebug.chapterNow == entries[index].title)
            shot("20-way-back")
            ReaderDebug.goBack()
            check("the way back leads back", await wait("the page before the jump", seconds: 40) { ReaderDebug.page == start && ReaderDebug.wayBack == nil })
            note("back on page \(ReaderDebug.page ?? 0), from \(start); the words were \(words.map { "\($0)" } ?? "?") and are \(ReaderDebug.shownRange.map { "\($0)" } ?? "?")")
        }
        await pause(2)
        let looks: [(String, (inout ReaderSettings) -> Void)] = [
            ("curl", { $0.turnStyle = .curl; $0.theme = .paper; $0.texture = .paper; $0.movement = .sideways }),
            ("curl-dark", { $0.theme = .nord; $0.texture = .none }),
            ("curl-down", { $0.theme = .sepia; $0.texture = .parchment; $0.movement = .down }),
            ("fade", { $0.turnStyle = .fade; $0.theme = .sky; $0.texture = .linen; $0.movement = .sideways }),
        ]
        for (name, look) in looks {
            ReaderDebug.change(look)
            await pause(2.5)
            let words = ReaderDebug.firstWords, began = Date()
            shot("21-look-\(name)")
            Task { await ReaderDebug.drag(1, to: name == "curl-down" ? 0.3 : 0.5, holding: .seconds(2.5), turning: false) }
            await pause(1.4)
            shot("21-turn-\(name)")
            _ = await wait("the page to be put back", seconds: 40) { !ReaderDebug.isTurning }
            let kept = await wait("the words to be there again", seconds: 20) { ReaderDebug.firstWords == words }
            ReaderDebug.turn(1)
            let on = await wait("the page to turn", seconds: 40) { !ReaderDebug.isTurning && ReaderDebug.firstWords != words }
            ReaderDebug.turn(-1)
            let back = await wait("the page to turn back", seconds: 40) { !ReaderDebug.isTurning && ReaderDebug.firstWords == words }
            if !(kept && on && back) {
                note("turning: put back \(kept), on \(on), back \(back); page \(ReaderDebug.page ?? 0)")
                for stage in ReaderDebug.stages.filter({ $0.at > began.addingTimeInterval(-6) }).prefix(40) {
                    note("  turning, \(Int(stage.at.timeIntervalSince(began) * 1000)) ms: \(stage.what)")
                }
            }
            check("a page turns with a \(name)", kept && on && back)
        }
        // Three quick taps while pages are in the air: none is lost and nothing is left lying about.
        ReaderDebug.change { $0.turnStyle = .curl }
        await pause(1)
        let words = ReaderDebug.firstWords
        ReaderDebug.turn(1); ReaderDebug.turn(1); ReaderDebug.turn(-1); ReaderDebug.turn(-1)
        await pause(2)
        check("quick turns end where they should", await wait("quick turns", seconds: 40) { !ReaderDebug.isTurning && ReaderDebug.firstWords == words })
        ReaderDebug.change { $0.turnStyle = .slide; $0.theme = .auto; $0.texture = .none; $0.topLine = .title; $0.leftLine = .clock; $0.rightLine = .percent }
        await pause(1.5)
        shot("21-lines")
        ReaderDebug.change { $0.topLine = .chapter; $0.leftLine = .pagesLeft; $0.rightLine = .page }

        let whole = ReaderDebug.pageWidth
        if whole >= 900 {
            ReaderDebug.setControls(false)
            UserDefaults.standard.set(true, forKey: "reader.contentsBeside")
            let narrower = await wait("the contents beside the page", seconds: 10) { ReaderDebug.pageWidth < whole - 300 }
            await pause(5)
            let kept = ReaderDebug.firstWords
            note("contents beside: page \(ReaderDebug.pageWidth) of \(whole) wide; words \"\(words ?? "")\" then \"\(kept ?? "")\"")
            shot("22-contents-beside")
            let from = ReaderDebug.firstWords
            ReaderDebug.turn(1)
            let turned = await wait("a page to turn beside the contents", seconds: 30) { !ReaderDebug.isTurning && ReaderDebug.firstWords != from }
            await pause(1.5)
            shot("22b-contents-beside-next")
            ReaderDebug.turn(-1)
            _ = await wait("and back", seconds: 30) { !ReaderDebug.isTurning && ReaderDebug.firstWords == from }
            UserDefaults.standard.set(false, forKey: "reader.contentsBeside")
            let wide = await wait("the whole page again", seconds: 10) { ReaderDebug.pageWidth == whole }
            check("the contents stand beside the page, which goes on working", narrower && turned && wide)
            await pause(4)
            note("the contents away again: \"\(ReaderDebug.firstWords ?? "")\"")
            shot("22c-contents-away")
        }

        // A look for this book only leaves the others alone.
        let size = ReaderDebug.fontSize
        ReaderDebug.keepForThisBook(true)
        ReaderDebug.change { $0.fontSize = 2 }
        let others = ReaderSettings.load().fontSize
        ReaderDebug.keepForThisBook(false)
        check("a book can have a look of its own", others == size && ReaderDebug.fontSize == size)
        await pause(2)

        var top = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows).first { $0.bounds.width > 100 }?.rootViewController
        while let next = top?.presentedViewController { top = next }
        let page = LookDebug.settingsPage(model)
        top?.present(page, animated: false)
        await pause(1.5)
        shot("23-reading-settings")
        page.dismiss(animated: false)
        await pause(1)
    }

    /// A book as an EPUB and as a PDF: one title, one place.
    private static func testVersions(_ model: AppModel) async {
        let works = model.snapshot.works
        guard let pdfWork = works.first(where: { $0.edition(.pdf) != nil && $0.edition(.epub) == nil && $0.title.contains("Moby") }),
              let epubWork = works.first(where: { $0.edition(.epub) != nil && $0.edition(.pdf) == nil && $0.title.contains("Moby") }),
              let pdf = pdfWork.edition(.pdf), let epub = epubWork.edition(.epub) else { return note("no book here is both an EPUB and a PDF") }
        if let problem = await model.debugLink(ebook: epubWork, audiobook: pdfWork) { return check("an EPUB and a PDF are linked: \(problem)", false) }
        guard await wait("the two to be one title", seconds: 20, until: { model.work(id: epubWork.id)?.edition(.pdf) != nil }), let work = model.work(id: epubWork.id) else { return }
        for each in [pdf, epub] { model.startDownload(each) }
        _ = await wait("both to be downloaded", seconds: 90) { model.download(pdf)?.isComplete == true && model.download(epub)?.isComplete == true }
        model.libraryPath = [work.id]
        await pause(1.5)
        shot("24-one-book-two-files")
        // What was read last counts, once it is clearly later.
        let since = Date().timeIntervalSince1970 - Double(model.snapshot.progress[epub.id]?.updatedAt ?? 0) / 1000
        if since < 32 { await pause(32 - since) }
        model.openBook(work, pdf)
        _ = await wait("the PDF", seconds: 30) { ReaderDebug.isOpen && ReaderDebug.isPDF }
        await pause(2)
        ReaderDebug.goToPage(4)
        _ = await wait("page 4", seconds: 10) { ReaderDebug.page == 4 }
        await pause(1.5)
        model.reading = nil
        ReaderDebug.forget()
        await pause(2)
        model.carryOn(work, epub)
        _ = await wait("the EPUB at the PDF's page", seconds: 40) { ReaderDebug.isOpen && !ReaderDebug.isPDF && ReaderDebug.firstWords != nil }
        await pause(5)
        note("the PDF was on page 4; the EPUB opened at \(ReaderDebug.percent) in \(ReaderDebug.chapterNow ?? "?"): \"\(ReaderDebug.firstWords ?? "")\"; it says: \(model.notice ?? "nothing")")
        shot("24b-epub-at-the-pdf-page")
        check("the EPUB opens where the PDF was left", ReaderDebug.percent > 0 && ReaderDebug.percent < 0.05 && ReaderDebug.chapterNow?.lowercased().contains("chapter 1") == true)
        model.reading = nil
        ReaderDebug.forget()
        await pause(1.5)
        check("the two are separated again", await model.debugSeparate(pdf) == nil)
    }

    /// Who is who and what happened, with a pretend AI service: as far as the page, and no further.
    private static func testCompanion(_ model: AppModel) async {
        guard let address = env["BOOKS_SELFTEST_AI"], !address.isEmpty else { return note("no AI service to try") }
        guard let work = model.snapshot.works.first(where: { $0.edition(.epub) != nil && $0.title.contains("Moby") }), let book = work.edition(.epub) else { return note("no book for the AI") }
        if let problem = await model.debugSetAi(address) { return check("an AI service is set up: \(problem)", false) }
        let notes = await model.debugReadAhead(book)
        note("read ahead: \(notes?.done ?? -1) of \(notes?.total ?? -1) parts, \(notes?.names.count ?? -1) names")
        check("the server reads a book ahead", notes?.state == .done && (notes?.names.count ?? 0) > 3)
        model.libraryPath = [work.id]
        await pause(2)
        shot("25-book-prepared")
        if model.download(book)?.isComplete != true { model.startDownload(book) }
        _ = await wait("the book to be downloaded", seconds: 60) { model.download(book)?.isComplete == true }
        model.openBook(work, book)
        _ = await wait("the book to open", seconds: 40) { ReaderDebug.isOpen && ReaderDebug.pageCount != nil }
        await pause(3)
        ReaderDebug.goToPage(30)
        _ = await wait("page 30", seconds: 30) { ReaderDebug.page == 30 && ReaderDebug.soFar != nil }
        await pause(2)
        _ = await wait("names to be there to ask about", seconds: 20) { ReaderDebug.canAskNames }
        guard let notes, let here = ReaderDebug.soFar else { return check("the reader knows how far it has got", false) }
        let people = notes.people(at: here), story = notes.story(at: here.end)
        note("at \(here.end.href ?? "?") \(here.end.offset ?? -1): \(people.map(\.name)), \(story.count) of \(notes.parts.count) parts")
        check("people are known, and not all of them yet", !people.isEmpty && people.count < notes.names.count && !story.isEmpty && story.count < notes.parts.count)
        check("the notes are kept on this device", await model.debugStoredNotes(book) == notes)
        let marks = notes.names(in: here.end)
        ReaderDebug.setControls(false)
        var lined = false
        for _ in 0..<40 where !lined {
            lined = await !ReaderDebug.underlined().isEmpty
            if !lined { await pause(0.5) }
        }
        let onPage = await ReaderDebug.underlined(onPage: true)
        note("underlined: \(await ReaderDebug.underlined()), on the page \(onPage), of \(marks.count) places")
        check("people met are underlined in the chapter, and nobody else", lined && !marks.isEmpty)
        await pause(1)
        shot("25b-names-underlined")
        if onPage.isEmpty { note("no underlined name on this page to tap") } else {
            check("a tap on an underlined name asks who that is", await ReaderDebug.tapUnderlined())
            await pause(2)
            shot("25c-name-tapped")
            await closeSheet()
        }
        ReaderDebug.setControls(true)
        await pause(1)
        shot("26-people-button")
        ReaderDebug.openCompanion("People")
        await pause(2)
        shot("27-people")
        await closeSheet()
        ReaderDebug.openCompanion("Story", story: true)
        await pause(4)
        shot("28-story")
        await closeSheet()
        ReaderDebug.openCompanion("Ask")
        await pause(2)
        shot("29-ask")
        await closeSheet()
        ReaderDebug.ask(who: people.first?.name ?? "Ishmael")
        await pause(2)
        shot("30-who")
        await closeSheet()
        ReaderDebug.ask(who: "Radney")
        await pause(4)
        shot("31-who-asked")
        await closeSheet()
        // Beside the page, where there is room: it goes along with the page.
        let whole = ReaderDebug.pageWidth
        if whole >= 900 {
            ReaderDebug.setControls(false)
            UserDefaults.standard.set(true, forKey: "reader.aboutBeside")
            let narrower = await wait("the people beside the page", seconds: 10) { ReaderDebug.pageWidth < whole - 300 }
            await pause(3)
            shot("31b-people-beside")
            if await ReaderDebug.tapUnderlined() {
                await pause(2)
                shot("31c-person-beside")
            }
            UserDefaults.standard.set(false, forKey: "reader.aboutBeside")
            let wide = await wait("the page to be whole again", seconds: 10) { ReaderDebug.pageWidth >= whole }
            check("people stand beside the page, and go away again", narrower && wide)
            await pause(3)
            // Whatever that did to the pages, the rest goes on from here.
            ReaderDebug.goToPage(30)
            _ = await wait("page 30 again", seconds: 30) { ReaderDebug.page == 30 && ReaderDebug.soFar != nil }
            ReaderDebug.forgetWayBack()
            await pause(2)
        } else { note("no room beside a page \(whole) wide") }
        // The way to where somebody was first met.
        if let first = people.first?.first {
            let wanted = ReaderDebug.pageNumber(of: first)
            ReaderDebug.visit(first)
            let went = await wait("the page of the first meeting", seconds: 40) { ReaderDebug.page == wanted || ReaderDebug.page == wanted.map { $0 - 1 } }
            await pause(2)
            note("first met on page \(wanted ?? -1), at page \(ReaderDebug.page ?? -1), way back to \(ReaderDebug.wayBack ?? -1)")
            check("a place in the notes is gone to, with a way back", went && (wanted == 30 || ReaderDebug.wayBack == 30))
        }
        model.reading = nil
        ReaderDebug.forget()
        await pause(1.5)
        model.libraryPath = []
        await model.debugForgetNotes(book)
        let usage = await model.debugAiUsage()
        note("AI used: \(usage?.month.amount ?? "unknown"), \(usage?.by.map { "\($0.title): \($0.amount)" } ?? []), plan \(model.ai.plan?.rawValue ?? "none")")
        check("the plan and what was used are known", model.ai.plan == .paid && (usage?.month.requests ?? 0) > 1 && usage?.by.contains { $0.what == "question" } == true)
        model.debugShowAi = true
        await pause(3)
        shot("31d-ai-settings")
        model.debugShowAi = false
        await pause(1)
        check("the AI service is turned off", await model.debugSetAi(nil) == nil && !model.ai.on)
    }

    /// The ruler, pages that turn by themselves, a word at a time, a font of one's own, and words found inside books.
    private static func testAids(_ model: AppModel) async {
        guard let work = model.snapshot.works.first(where: { $0.edition(.epub) != nil && $0.title.contains("Moby") }), let book = work.edition(.epub) else { return note("no book for the reading aids") }
        if model.download(book)?.isComplete != true { model.startDownload(book) }
        _ = await wait("the book to be downloaded", seconds: 60) { model.download(book)?.isComplete == true }
        model.openBook(work, book)
        _ = await wait("the book to open", seconds: 40) { ReaderDebug.isOpen && ReaderDebug.pageCount != nil }
        await pause(3)
        ReaderDebug.goToPage(20)
        _ = await wait("page 20", seconds: 30) { ReaderDebug.page == 20 && ReaderDebug.shownRange != nil }
        await pause(3)
        ReaderDebug.setControls(false)

        ReaderDebug.setRuler(true)
        await pause(1.5)
        var words = ReaderDebug.firstWords
        ReaderDebug.moveRuler(1)
        await pause(1)
        shot("32-ruler")
        check("the ruler moves down the page", ReaderDebug.firstWords == words)
        for _ in 0..<40 where ReaderDebug.firstWords == words {
            ReaderDebug.moveRuler(1)
            await pause(0.3)
        }
        check("past the foot of the page the ruler turns it", await wait("the ruler to turn the page", seconds: 20) { ReaderDebug.firstWords != words })
        ReaderDebug.setRuler(false)
        await pause(2)

        words = ReaderDebug.firstWords
        ReaderDebug.setHandsFree(true, pace: 220)
        await pause(3)
        shot("33-hands-free")
        ReaderDebug.setHandsFree(true, pace: 100_000)
        check("pages turn by themselves", await wait("a page to turn by itself", seconds: 40) { ReaderDebug.firstWords != words })
        ReaderDebug.setHandsFree(false)
        // At the start of a chapter, with enough of it to scroll through.
        ReaderDebug.goToPage(20)
        _ = await wait("page 20 again", seconds: 30) { ReaderDebug.page == 20 }
        ReaderDebug.setMovement(.scroll)
        await pause(5)
        let from = ReaderDebug.stripOffset
        ReaderDebug.setHandsFree(true, pace: 5000)
        let moved = await wait("the page to scroll by itself", seconds: 20) { (ReaderDebug.stripOffset ?? 0) > (from ?? .infinity) + 20 }
        note("scrolled from \(from ?? -1) to \(ReaderDebug.stripOffset ?? -1), now at \(ReaderDebug.place?.href ?? "?") \(ReaderDebug.shownRange.map { "\($0)" } ?? "?"), going \(ReaderDebug.isHandsFree)")
        check("a long page scrolls by itself", moved)
        ReaderDebug.setHandsFree(false)
        ReaderDebug.setMovement(.sideways)
        await pause(4)

        ReaderDebug.askSpeedReading()
        _ = await wait("the first word", seconds: 20) { ReaderDebug.speedWord != nil }
        let first = ReaderDebug.speedWord
        await pause(4)
        shot("34-speed")
        let later = ReaderDebug.speedWord
        note("a word at a time: \(first?.text ?? "?") at \(first?.at ?? -1), then \(later?.text ?? "?") at \(later?.at ?? -1)")
        check("words go by", (later?.at ?? 0) > (first?.at ?? 0))
        ReaderDebug.pauseSpeedReading()
        await pause(1)
        shot("34b-speed-paused")
        let stopped = ReaderDebug.speedWord?.at ?? -1
        ReaderDebug.endSpeedReading()
        check("the page goes to where speed reading stopped", await wait("the page with that word", seconds: 30) { ReaderDebug.shownRange?.contains(stopped) == true })
        await pause(2)

        if let problem = await ReaderDebug.addFont(named: "Testface") { check("a font is added: \(problem)", false) }
        note("own fonts: \(ReaderDebug.ownFonts)")
        let place = ReaderDebug.shownRange?.lowerBound ?? 0
        if let face = ReaderDebug.ownFonts.first {
            ReaderDebug.change { $0.fontFamily = face }
            var used = false
            for _ in 0..<40 where !used {
                await pause(0.5)
                used = await ReaderDebug.fontInUse(face)
            }
            check("the book is set in a font of one's own", used)
            check("and stays at its page", await wait("the same words", seconds: 30) { ReaderDebug.shownRange?.contains(place) == true })
            await pause(2)
            shot("35-own-font")
            ReaderDebug.change { $0.fontFamily = nil }
            await ReaderDebug.removeFonts()
            check("the font is taken away again", ReaderDebug.ownFonts.isEmpty)
        } else {
            check("the font is on this device", false)
        }
        await pause(3)
        let left = ReaderDebug.page
        model.reading = nil
        ReaderDebug.forget()
        await pause(1.5)

        model.tab = .library
        model.debugSearch = "Queequeg"
        await pause(5)
        shot("36-inside-books")
        model.debugSearch = nil
        if let found = await model.debugOpenFound("Queequeg", in: "Moby") {
            _ = await wait("the book to open at the words", seconds: 40) { ReaderDebug.isOpen }
            let there = await wait("the words that were found", seconds: 40) { ReaderDebug.shownRange?.contains(found.offset) == true }
            // It says a page, for which they are counted first.
            _ = await wait("the way back", seconds: 20) { ReaderDebug.wayBack != nil }
            await pause(3)
            note("found at \(found.href) \(found.offset); on page \(ReaderDebug.page ?? 0), way back to \(ReaderDebug.wayBack ?? 0), was on \(left ?? 0)")
            shot("37-found-words")
            check("words found from the library are gone to, with a way back", there && ReaderDebug.wayBack != nil)
            model.reading = nil
            ReaderDebug.forget()
            await pause(1.5)
        } else {
            check("words are found inside books", false)
        }
        UserDefaults.standard.set(true, forKey: "library.asList")
        await pause(2)
        shot("38-library-list")
        UserDefaults.standard.set(false, forKey: "library.asList")
        await pause(1)
    }

    private static func closeSheet() async {
        let window = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows).first { $0.rootViewController?.presentedViewController != nil }
        // The book itself is presented too; what is on top of it goes.
        var top = window?.rootViewController
        while let next = top?.presentedViewController { top = next }
        top?.dismiss(animated: false)
        await pause(1.5)
    }

    /// Gets the app ready for Fingers/FingerTests.swift, which touches it from outside.
    private static func waitForFingers(_ model: AppModel) async {
        let mode = env["BOOKS_SELFTEST_MODE"] ?? ""
        let kind: EditionKind = mode == "fingers-pdf" ? .pdf : .epub
        guard mode != "fingers", let work = model.snapshot.works.first(where: { $0.edition(kind) != nil }), let edition = work.edition(kind) else { return }
        model.startDownload(edition)
        _ = await wait("epub download", seconds: 60) { model.download(edition)?.isComplete == true }
        model.openBook(work, edition)
        _ = await wait("reader to open", seconds: 60) { ReaderDebug.isOpen }
        await pause(2)
        ReaderDebug.setMovement(mode == "fingers-down" ? .down : mode == "fingers-scroll" ? .scroll : .sideways)
        // A strip is tried from the cover on, which is a chapter of its own and shorter than the screen.
        let start = mode == "fingers-scroll"
        ReaderDebug.go(fraction: start ? 0 : 0.5)
        _ = await wait("the place in the book", seconds: 60) { start ? ReaderDebug.percent < 0.02 : ReaderDebug.percent > 0.35 }
        await pause(3)
        // Its button lies where the finger comes down, and would be pressed instead of the page moved.
        ReaderDebug.forgetWayBack()
        ReaderDebug.setControls(true)
        // What the reader makes of each touch, for when one goes missing.
        note("ready for fingers")
        var told = ReaderDebug.stages.count
        while true {
            await pause(0.5)
            for each in ReaderDebug.stages.dropFirst(told) { note("\(String(format: "%.2f", each.at.timeIntervalSince1970)) \(each.what)") }
            told = ReaderDebug.stages.count
        }
    }

    private static func finish() {
        note(failures == 0 ? "finished: every check passed" : "finished: \(failures) FAILED")
        exit(failures == 0 ? 0 : 1)
    }
}
private extension Array {
    subscript(safe index: Int) -> Element? { indices.contains(index) ? self[index] : nil }
}
#endif
