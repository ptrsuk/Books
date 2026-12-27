import BooksCore
import Foundation

// One title in two forms. Reading and listening keep the same place: the
// switch in the reader and the player goes to the same words, and a book
// opened from the library carries on from whichever form was used last.

extension AppModel {
    static let notInAudio = "This part of the book is not in the audiobook."
    static let notInBook = "This part of the audiobook is not in the book."
    private static let aboutHere = "About here. This book and its audiobook have not been lined up, so the place is a close guess."
    private static let otherWords = "About here. The audiobook does not say these very words, so the place is a close guess."
    private static let differentVersion = "A different version. This audiobook tells the book too differently to follow it, so "

    /// Shows a short message over whatever is open, for a few seconds.
    public func say(_ text: String) {
        notice = text
        noticeTask?.cancel()
        noticeTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(5))
            if !Task.isCancelled { self?.notice = nil }
        }
    }

    /// The other form of an edition: the one it is lined up with, or else the
    /// audiobook of the same title, or its book.
    public func counterpart(of edition: Edition) -> (work: Work, edition: Edition)? {
        let listed = edition.alignedWith ?? alignedWith[edition.id].map { [$0] } ?? []
        let wantAudio = edition.kind != .audio
        for work in snapshot.works {
            if let found = work.editions.first(where: { listed.contains($0.id) && $0.isUsable && ($0.kind == .audio) == wantAudio }) {
                return (work, found)
            }
        }
        guard let work = snapshot.works.first(where: { $0.editions.contains { $0.id == edition.id } }) else { return nil }
        let wanted: [EditionKind] = wantAudio ? [.audio] : [.epub, .pdf]
        for kind in wanted {
            if let found = work.editions.first(where: { $0.kind == kind && $0.isUsable }) { return (work, found) }
        }
        return nil
    }

    /// The stored copy of an edition's tracks and chapters when it is still
    /// right, so nothing waits for the network; asked for otherwise.
    func readyDetail(for edition: Edition) async -> Edition? {
        if let stored = try? db?.editionDetail(id: edition.id), stored.updatedAt == edition.updatedAt, stored.fileHash == edition.fileHash,
           stored.kind != .audio || !(stored.tracks ?? []).isEmpty {
            return stored
        }
        return await detail(for: edition)
    }

    /// Gets ready to switch, so that the switch itself takes no time.
    func warmPair(for edition: Edition) {
        Task { _ = await pair(for: edition) }
    }

    /// How the two forms of a title line up. Kept once found; nil when there is only one.
    func pair(for edition: Edition) async -> ReadListenPair? {
        guard let other = counterpart(of: edition) else { return nil }
        let (book, audio) = edition.kind == .audio ? (other.edition, edition) : (edition, other.edition)
        // Two versions of a book: no place in one is a place in the other.
        guard !differ(book, audio) else { return nil }
        let key = "\(book.id)-\(audio.id)"
        if let ready = pairs[key], ready.isExact || !mayBeLinedUp(book, audio) { return ready }
        var pair = ReadListenPair(bookID: book.id, audioID: audio.id, durationMs: audio.durationMs ?? 0)
        if mayBeLinedUp(book, audio) { pair.map = await alignmentMap(book: book.id, audio: audio.id) }
        if pair.map == nil, let spoken = await readyDetail(for: audio) {
            pair.durationMs = spoken.durationMs ?? pair.durationMs
            if book.kind == .epub, let written = await readyDetail(for: book) {
                pair.anchors = RoughMatch.anchors(book: written, audio: spoken)
            }
        }
        guard pair.isExact || pair.durationMs > 0 else { return nil }
        pairs[key] = pair
        return pair
    }

    /// Whether the server found the two to be different versions of the book.
    private func differ(_ one: Edition, _ other: Edition) -> Bool {
        one.differsFrom?.contains(other.id) == true || other.differsFrom?.contains(one.id) == true
    }

    /// The same, for an edition and its other form.
    func isDifferentVersion(_ edition: Edition) -> Bool {
        counterpart(of: edition).map { differ(edition, $0.edition) } ?? false
    }

    private func mayBeLinedUp(_ book: Edition, _ audio: Edition) -> Bool {
        // A current server says so in the library list; an older one has to be asked.
        guard let listed = book.alignedWith else { return alignedWith[book.id] == audio.id || !alignmentChecked.contains(book.id) }
        return listed.contains(audio.id)
    }

    /// The map of a pair: the copy on this device at once, with a newer one
    /// fetched behind it for next time, or from the server.
    private func alignmentMap(book: String, audio: String) async -> AlignmentMap? {
        let folder = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?.appendingPathComponent("alignments", isDirectory: true)
        let file = folder?.appendingPathComponent("\(book)-\(audio).json")
        let fetch = { [api] () async -> AlignmentMap? in
            guard let api, let map = try? await api.alignmentMap(ebook: book, audio: audio), map.isUsable else { return nil }
            if let folder, let file, let data = try? JSONEncoder().encode(map) {
                try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                try? data.write(to: file, options: .atomic)
            }
            return map
        }
        let stored = await Task.detached { () -> AlignmentMap? in
            guard let file, let data = try? Data(contentsOf: file) else { return nil }
            return try? JSONDecoder().decode(AlignmentMap.self, from: data)
        }.value
        guard let stored, stored.isUsable else { return await fetch() }
        Task { [weak self] in
            if let newer = await fetch(), newer != stored { self?.pairs["\(book)-\(audio)"]?.map = newer }
        }
        return stored
    }

    /// The words of a scanned PDF: the copy on this device, or from the server.
    func scanText(for edition: Edition) async -> ScanText? {
        let folder = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?.appendingPathComponent("scans", isDirectory: true)
        // Another file under the same name has other words.
        let file = folder?.appendingPathComponent("\(edition.id)-\(edition.fileHash ?? "").json")
        let stored = await Task.detached { () -> ScanText? in
            guard let file, let data = try? Data(contentsOf: file) else { return nil }
            return try? JSONDecoder().decode(ScanText.self, from: data)
        }.value
        if let stored { return stored }
        guard let api, let fresh = try? await api.scanText(editionID: edition.id) else { return nil }
        if let folder, let file, let data = try? JSONEncoder().encode(fresh) {
            try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try? data.write(to: file, options: .atomic)
        }
        return fresh
    }

    // MARK: The switch

    /// From the open book to its audiobook: where listening was left if that is
    /// on this page, else at the page's first sentence.
    /// - Parameters:
    ///   - progression: how far through the chapter's text the page begins.
    ///   - until: the same for the foot of the page.
    ///   - percent: how far through the whole book.
    public func switchToListening(from reading: Reading, href: String?, progression: Double, until: Double? = nil, percent: Double = 0) {
        guard !isSwitching, let other = counterpart(of: reading.edition) else { return }
        if differ(reading.edition, other.edition) {
            self.reading = nil
            listen(other.work, other.edition)
            return say(Self.differentVersion + "it opens where you left it.")
        }
        isSwitching = true
        Task {
            defer { isSwitching = false }
            guard let pair = await pair(for: reading.edition) else {
                say("Can't find the place in the audiobook. Check the connection and try again.")
                return
            }
            let heard = progress(other.edition).flatMap { $0.finished ? nil : AudioLocator.positionMs($0.locator) }
            guard let ms = pair.audioMs(at: BookPlace(href: href, progression: progression, percent: percent), until: until, heard: heard) else {
                say(Self.notInAudio)
                return
            }
            self.reading = nil
            keepPlace(audio: other.edition, ms: ms, durationMs: pair.durationMs)
            listen(other.work, other.edition, startAt: ms)
            if !pair.isExact { say(Self.aboutHere) } else if !pair.says(href: href, from: progression, until: until) { say(Self.otherWords) }
        }
    }

    /// Whether the two forms are lined up sentence by sentence, as far as is known here.
    func isLinedUp(_ edition: Edition) -> Bool {
        guard let other = counterpart(of: edition)?.edition else { return false }
        return edition.kind == .audio ? isListed(other, edition) : isListed(edition, other)
    }

    private func isListed(_ book: Edition, _ audio: Edition) -> Bool {
        !differ(book, audio) && (book.alignedWith?.contains(audio.id) == true || alignedWith[book.id] == audio.id || pairs["\(book.id)-\(audio.id)"]?.isExact == true)
    }

    /// Whether the open book is being read out by its audiobook.
    var isReadingAlong: Bool {
        guard player.isPlaying, let open = reading?.edition, let playing = player.book?.edition else { return false }
        return counterpart(of: open)?.edition.id == playing.id
    }

    /// Plays the audiobook over the open book, from the page on the screen.
    func readAlong(from reading: Reading, href: String?, progression: Double, until: Double?) {
        guard !isSwitching, let other = counterpart(of: reading.edition) else { return }
        isSwitching = true
        Task {
            defer { isSwitching = false }
            guard let pair = await pair(for: reading.edition), pair.isExact else {
                say("This book and its audiobook have not been lined up yet.")
                return
            }
            let heard = progress(other.edition).flatMap { $0.finished ? nil : AudioLocator.positionMs($0.locator) }
            guard let ms = pair.audioMs(at: BookPlace(href: href, progression: progression), until: until, heard: heard) else {
                say(Self.notInAudio)
                return
            }
            listen(other.work, other.edition, startAt: ms, show: false)
        }
    }

    /// "What did I miss?": the last minutes of listening, and where in the book they are.
    struct Missed {
        var passages: [Passage]
        var minutes: Int
        /// Where listening was left, to go on from.
        var endMs: Int64
    }

    /// Opens the book where the last few minutes began, with what was said since marked.
    func showMissed(minutes: Int) {
        guard !isSwitching, let book = player.book, let other = counterpart(of: book.edition) else { return }
        let end = player.positionMs
        isSwitching = true
        Task {
            defer { isSwitching = false }
            let start = max(0, end - Int64(minutes) * 60_000)
            guard let pair = await pair(for: book.edition), let passages = pair.map?.heard(from: start, to: end), let first = passages.first else {
                say(Self.notInBook)
                return
            }
            player.pause()
            showPlayer = false
            startMissed[other.edition.id] = Missed(passages: passages, minutes: max(1, Int(((end - start) + 30_000) / 60_000)), endMs: end)
            let chars = pair.map?.resourceIndex(first.href).map { pair.map!.resources[$0].chars } ?? 0
            open(other.work, other.edition, at: BookPlace(href: first.href, progression: chars > 0 ? min(1, Double(first.from) / chars) : 0, offset: first.from,
                                                          percent: pair.percent(href: first.href, ms: start)))
        }
    }

    /// Back to listening from where it was left before looking something up.
    func keepListening(_ missed: Missed, from reading: Reading) {
        guard let other = counterpart(of: reading.edition) else { return }
        self.reading = nil
        listen(other.work, other.edition, startAt: missed.endMs)
    }

    /// From the audiobook that is loaded to its book, at the sentence being spoken.
    /// - Parameter playingOn: the voice goes on over the book, which follows it.
    public func switchToReading(playingOn: Bool = false) {
        guard !isSwitching, let book = player.book, let other = counterpart(of: book.edition) else { return }
        if differ(book.edition, other.edition) {
            player.pause()
            showPlayer = false
            openBook(other.work, other.edition)
            return say(Self.differentVersion + "the book opens where you left it.")
        }
        let ms = player.positionMs
        isSwitching = true
        Task {
            defer { isSwitching = false }
            guard let pair = await pair(for: book.edition) else {
                say("Can't find the place in the book. Check the connection and try again.")
                return
            }
            guard let place = pair.bookPlace(ms: ms) else {
                say(Self.notInBook)
                return
            }
            if !playingOn { player.pause() } else if !player.isPlaying { player.play() }
            showPlayer = false
            open(other.work, other.edition, at: place)
            if !pair.isExact { say(Self.aboutHere) } else if !pair.isInBook(ms: ms) { say(Self.otherWords) }
        }
    }

    /// Opens a book at a place found in its audiobook.
    private func open(_ work: Work, _ edition: Edition, at place: BookPlace) {
        startPlaces[edition.id] = place
        if let db, let session, let locator = ReadListenPair.locator(place), let percent = place.percent {
            _ = try? db.recordLocalProgress(editionID: edition.id, locator: locator, percent: percent, finished: false, deviceID: session.deviceID)
            schedulePush()
        }
        // A book not yet on the device is fetched first, then opens at this place.
        openBook(work, edition)
    }

    /// Moves the audiobook's saved place, so it starts there here and on other devices.
    private func keepPlace(audio: Edition, ms: Int64, durationMs: Int64) {
        guard let db, let session else { return }
        let duration = audio.durationMs ?? durationMs
        _ = try? db.recordLocalProgress(editionID: audio.id, locator: AudioLocator.make(positionMs: ms, track: 0, trackPositionMs: ms),
                                        percent: duration > 0 ? min(1, Double(ms) / Double(duration)) : 0,
                                        finished: false, deviceID: session.deviceID)
        schedulePush()
    }

    /// The place a book should open at instead of the saved one, once.
    func takeStartPlace(editionID: String) -> BookPlace? { startPlaces.removeValue(forKey: editionID) }

    // MARK: Carrying on from the library

    /// How far through a title someone is, by whichever of its files they were in last.
    func sharedProgress(_ work: Work, _ edition: Edition) -> ProgressRow? {
        guard edition.kind != .audio else { return progress(edition) }
        return Shelf.newest(work.editions.filter { $0.kind != .audio }, snapshot.progress)?.row ?? progress(edition)
    }

    /// The place in one file of a book of a place in another; by how far through it is when the server cannot say.
    private func samePlace(in edition: Edition, as left: ProgressRow, of other: Edition) async -> (place: BookPlace, exact: Bool) {
        let place = ReadListenPair.place(left.locator, percent: left.percent)
        if let api, let found = await soon(seconds: 8, { try? await api.samePlace(in: edition.id, as: place, of: other.id) }) {
            return (found.place, found.exact)
        }
        return (BookPlace(href: nil, progression: 0, percent: left.percent), false)
    }

    /// Another file of the same book that was read since this one was.
    private func readSince(_ work: Work, _ edition: Edition) -> (edition: Edition, row: ProgressRow)? {
        guard edition.kind != .audio,
              let last = Shelf.newest(work.editions.filter { $0.kind != .audio && $0.id != edition.id }, snapshot.progress),
              !last.row.finished, last.row.percent > 0.001, last.row.updatedAt > (progress(edition)?.updatedAt ?? 0) + 30_000 else { return nil }
        return last
    }

    /// Opens an edition from the library. When another form of it was used more
    /// recently, it opens where that one was left: they are one book.
    public func carryOn(_ work: Work, _ edition: Edition) {
        let audio = edition.kind == .audio
        let open = { [self] in audio ? listen(work, edition) : openBook(work, edition) }
        if let last = readSince(work, edition), last.row.updatedAt >= (counterpart(of: edition).flatMap { progress($0.edition)?.updatedAt } ?? 0) {
            Task {
                let found = await samePlace(in: edition, as: last.row, of: last.edition)
                self.open(work, edition, at: found.place)
                say("Carrying on from the page you were reading in the \(last.edition.kind == .pdf ? "PDF" : "ebook")." + (found.exact ? "" : " The place is a close guess."))
            }
            return
        }
        // The audiobook goes with the ebook; the PDF, if that was read last, is a step further.
        if audio, let book = counterpart(of: edition), !differ(edition, book.edition), let last = readSince(book.work, book.edition),
           last.row.updatedAt > (progress(edition)?.updatedAt ?? 0) + 30_000 {
            Task {
                let found = await samePlace(in: book.edition, as: last.row, of: last.edition)
                guard let pair = await soon({ await self.pair(for: edition) }), let ms = pair.audioMs(at: found.place) else { return open() }
                keepPlace(audio: edition, ms: ms, durationMs: pair.durationMs)
                listen(work, edition, startAt: ms)
                say("Carrying on from the page you were reading." + (pair.isExact && found.exact ? "" : " The place is a close guess."))
            }
            return
        }
        guard let other = counterpart(of: edition)?.edition, !differ(edition, other), let left = progress(other), !left.finished, left.percent > 0.001,
              left.updatedAt > (progress(edition)?.updatedAt ?? 0) + 30_000 else { return open() }
        Task {
            guard let pair = await soon({ await self.pair(for: edition) }) else { return open() }
            if audio {
                guard let ms = pair.audioMs(at: ReadListenPair.place(left.locator, percent: left.percent)) else { return open() }
                keepPlace(audio: edition, ms: ms, durationMs: pair.durationMs)
                listen(work, edition, startAt: ms)
            } else {
                guard let ms = AudioLocator.positionMs(left.locator), let place = pair.bookPlace(ms: ms) else { return open() }
                self.open(work, edition, at: place)
            }
            say((audio ? "Carrying on from the page you were reading." : "Carrying on from where you were listening.")
                + (pair.isExact ? "" : " The place is a close guess."))
        }
    }

    /// The answer if it comes within a moment; opening a book does not wait for a slow server.
    private func soon<Answer: Sendable>(seconds: Double = 1.5, _ work: @escaping @MainActor () async -> Answer?) async -> Answer? {
        let first = FirstAnswer<Answer>()
        return await withCheckedContinuation { continuation in
            first.continuation = continuation
            Task { first.answer(await work()) }
            Task {
                try? await Task.sleep(for: .seconds(seconds))
                first.answer(nil)
            }
        }
    }

    @MainActor
    private final class FirstAnswer<Answer: Sendable> {
        var continuation: CheckedContinuation<Answer?, Never>?
        func answer(_ found: Answer?) {
            continuation?.resume(returning: found)
            continuation = nil
        }
    }

    // MARK: Bookmarks made in the other form

    /// A bookmark made in a title's other form, and where it is in this one.
    struct TwinMark: Identifiable {
        var row: AnnotationRow
        /// Set for a book: the page.
        var place: BookPlace?
        /// Set for an audiobook: the moment.
        var ms: Int64?
        var id: String { row.id }
    }

    /// Only for a pair that is lined up: a guess would send people to the wrong page.
    func twinMarks(for edition: Edition) async -> [TwinMark] {
        guard let other = counterpart(of: edition)?.edition, let pair = await pair(for: edition), pair.isExact,
              let rows = try? db?.annotations(editionID: other.id) else { return [] }
        let marks = rows.filter { $0.kind == AnnotationRow.bookmark && !$0.deleted }.compactMap { row -> TwinMark? in
            if edition.kind == .audio {
                return pair.audioMs(at: ReadListenPair.place(row.locator, percent: 0)).map { TwinMark(row: row, ms: $0) }
            }
            return AudioLocator.positionMs(row.locator).flatMap { pair.bookPlace(ms: $0) }.map { TwinMark(row: row, place: $0) }
        }
        func moment(_ mark: TwinMark) -> Int64 { mark.ms ?? AudioLocator.positionMs(mark.row.locator) ?? 0 }
        return marks.sorted { moment($0) < moment($1) }
    }
}
