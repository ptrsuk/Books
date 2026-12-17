import Foundation
import Testing
@testable import BooksCore

// End-to-end tests against a running books-server. They are skipped unless
// these are set:
//   BOOKS_TEST_SERVER=http://localhost:8080 BOOKS_TEST_USER=... BOOKS_TEST_PASSWORD=... swift test
// The server's library needs at least one EPUB and one audiobook.

private let env = ProcessInfo.processInfo.environment
private let liveServer: URL? = env["BOOKS_TEST_SERVER"].flatMap(URL.init(string:))

/// One signed-in app install: its own token, database and download folder.
private final class TestDevice {
    let api: APIClient
    let db: AppDatabase
    let sync: SyncEngine
    let files: LibraryFiles
    let downloads: DownloadManager
    let deviceID: String

    init(name: String) async throws {
        let tokens = InMemoryTokenStore()
        api = APIClient(baseURL: liveServer!, tokens: tokens)
        let login = try await api.login(username: env["BOOKS_TEST_USER"], password: env["BOOKS_TEST_PASSWORD"],
                                        deviceName: name, platform: "test")
        tokens.write(login.token)
        deviceID = login.deviceID
        db = try AppDatabase(path: nil)
        sync = SyncEngine(api: api, db: db, deviceID: deviceID)
        files = LibraryFiles(root: FileManager.default.temporaryDirectory.appendingPathComponent("books-test-\(UUID().uuidString)"))
        downloads = DownloadManager(api: api, db: db, files: files, background: false)
    }

    func waitForDownload(_ editionID: String, seconds: Double = 60) async throws -> DownloadSummary {
        let deadline = Date().addingTimeInterval(seconds)
        while Date() < deadline {
            if let summary = try db.download(editionID: editionID), summary.isComplete || summary.hasFailed { return summary }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        throw APIError.unexpected("download timed out")
    }

    func signOut() async {
        try? await api.clearOwnSessions() // reading time made by a test is not the user's
        try? await api.logout()
        try? FileManager.default.removeItem(at: files.root)
    }
}

@Suite(.enabled(if: liveServer != nil), .serialized)
struct LiveServerTests {
    @Test func signsInAndListsTheLibrary() async throws {
        let info = try await APIClient(baseURL: liveServer!, tokens: InMemoryTokenStore()).info()
        #expect(info.apiVersion == 1)
        let device = try await TestDevice(name: "test-library")
        let works = try await device.api.works()
        #expect(works.total == works.works.count)
        #expect(works.works.contains { $0.edition(.epub) != nil })
        #expect(works.works.contains { $0.edition(.audio) != nil })
        try device.db.replaceWorks(works.works, libraryVersion: works.libraryVersion)
        #expect(try device.db.works().map(\.id).sorted() == works.works.map(\.id).sorted())
        #expect(try device.db.int(.libraryVersion) == works.libraryVersion)

        let devices = try await device.api.devices()
        #expect(devices.contains { $0.id == device.deviceID && $0.current })
        await device.signOut()

        // The token is revoked after signing out.
        await #expect(throws: APIError.self) { try await device.api.works() }
    }

    @Test func wrongPasswordIsReportedPlainly() async throws {
        let api = APIClient(baseURL: liveServer!, tokens: InMemoryTokenStore())
        do {
            _ = try await api.login(username: env["BOOKS_TEST_USER"], password: "definitely-wrong", deviceName: "x", platform: "test")
            Issue.record("expected a refusal")
        } catch let error as APIError {
            guard case .server(401, "bad_credentials", _) = error else { Issue.record("got \(error)"); return }
            #expect(!error.isUnauthorized)
        }
    }

    @Test func downloadsABookAndEveryTrackOfAnAudiobook() async throws {
        let device = try await TestDevice(name: "test-downloads")
        let works = try await device.api.works().works

        let epub = try #require(works.compactMap { $0.edition(.epub) }.first)
        try await device.downloads.start(try await device.api.edition(id: epub.id))
        let book = try await device.waitForDownload(epub.id)
        #expect(book.isComplete, "\(book.firstError ?? "")")
        let bookFile = try #require(device.downloads.localFile(editionID: epub.id))
        #expect(bookFile.pathExtension == "epub")
        #expect(try Data(contentsOf: bookFile).count == Int(epub.size ?? -1))
        #expect(try Data(contentsOf: bookFile).prefix(2) == Data("PK".utf8))

        // The audiobook with the most tracks: one file per track.
        var details: [Edition] = []
        for edition in works.compactMap({ $0.edition(.audio) }) { details.append(try await device.api.edition(id: edition.id)) }
        let audio = try #require(details.max { ($0.tracks?.count ?? 0) < ($1.tracks?.count ?? 0) })
        let tracks = try #require(audio.tracks)
        #expect(!tracks.isEmpty)
        try await device.downloads.start(audio)
        let summary = try await device.waitForDownload(audio.id)
        #expect(summary.isComplete, "\(summary.firstError ?? "")")
        #expect(summary.parts.count == tracks.count)
        for track in tracks {
            let file = try #require(device.downloads.localFile(editionID: audio.id, part: track.index))
            let size = (try FileManager.default.attributesOfItem(atPath: file.path)[.size] as? NSNumber)?.int64Value
            #expect(size == track.size)
        }
        #expect(summary.bytesDone == tracks.reduce(0) { $0 + ($1.size ?? 0) })

        // Starting again changes nothing; removing deletes the files.
        try await device.downloads.start(audio)
        #expect(try device.db.download(editionID: audio.id)?.isComplete == true)
        try await device.downloads.remove(editionID: audio.id)
        #expect(device.downloads.localFile(editionID: audio.id, part: tracks[0].index) == nil)
        #expect(!FileManager.default.fileExists(atPath: device.files.folder(editionID: audio.id).path))
        await device.signOut()
    }

    @Test func aPositionFollowsFromOneDeviceToAnother() async throws {
        let phone = try await TestDevice(name: "test-phone")
        let pad = try await TestDevice(name: "test-pad")
        let edition = try #require(try await phone.api.works().works.compactMap { $0.edition(.epub) }.first)

        // Both start level with the server.
        await phone.sync.syncNow()
        await pad.sync.syncNow()

        // The phone reads on; a Readium-style locator must arrive untouched.
        let locator = try #require(JSON(text: #"{"href":"OEBPS/ch3.xhtml","type":"application/xhtml+xml","locations":{"progression":0.4,"totalProgression":0.21,"position":17},"text":{"highlight":"snake_case stays"}}"#))
        let written = try phone.db.recordLocalProgress(editionID: edition.id, locator: locator, percent: 0.21, finished: false, deviceID: phone.deviceID)
        await phone.sync.syncNow()
        #expect(try phone.db.dirtyProgress().isEmpty)

        var events = pad.sync.events.makeAsyncIterator()
        await pad.sync.syncNow()
        let onPad = try #require(try pad.db.progress(editionID: edition.id))
        #expect(onPad.locator == locator)
        #expect(onPad.percent == 0.21)
        #expect(onPad.updatedAt == written.updatedAt)
        #expect(onPad.deviceID == phone.deviceID)
        var sawRemote = false
        var finished = 0 // the stream still holds the first sync's end
        while finished < 2, let event = await events.next() {
            if case .remoteProgress(let row) = event { sawRemote = row.editionID == edition.id }
            if case .finished = event { finished += 1 }
        }
        #expect(sawRemote)

        // The pad was offline with an older position: the server keeps the
        // phone's, and the pad adopts it.
        let older = Date(millis: written.updatedAt - 60_000)
        try await pad.db.writer.write { db in try db.execute(sql: "DELETE FROM progress") }
        try pad.db.recordLocalProgress(editionID: edition.id, locator: .object(["href": .string("OEBPS/ch1.xhtml")]), percent: 0.05, finished: false, deviceID: pad.deviceID, now: older)
        await pad.sync.syncNow()
        #expect(try pad.db.progress(editionID: edition.id)?.percent == 0.21)
        #expect(try pad.db.dirtyProgress().isEmpty)

        // A newer position from the pad wins and reaches the phone.
        try pad.db.recordLocalProgress(editionID: edition.id, locator: locator, percent: 0.5, finished: false, deviceID: pad.deviceID)
        await pad.sync.syncNow()
        await phone.sync.syncNow()
        #expect(try phone.db.progress(editionID: edition.id)?.percent == 0.5)
        #expect(try phone.db.int(.syncSeq) == pad.db.int(.syncSeq))

        await phone.signOut()
        await pad.signOut()
    }

    @Test func theLiveSocketNudgesTheOtherDevice() async throws {
        let phone = try await TestDevice(name: "test-live-phone")
        let pad = try await TestDevice(name: "test-live-pad")
        let edition = try #require(try await phone.api.works().works.compactMap { $0.edition(.audio) }.first)
        await pad.sync.syncNow()
        await pad.sync.startLive()
        try await Task.sleep(nanoseconds: 1_000_000_000) // let the socket connect

        let locator = AudioLocator.make(positionMs: 123_456, track: 0, trackPositionMs: 123_456)
        try phone.db.recordLocalProgress(editionID: edition.id, locator: locator, percent: 0.3, finished: false, deviceID: phone.deviceID)
        await phone.sync.syncNow()

        // No pull is asked for here: the pad hears about it over the socket.
        var arrived: ProgressRow?
        for _ in 0..<50 {
            if let row = try pad.db.progress(editionID: edition.id), row.deviceID == phone.deviceID { arrived = row; break }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        #expect(arrived.flatMap { AudioLocator.positionMs($0.locator) } == 123_456)
        await pad.sync.stopLive()
        await phone.signOut()
        await pad.signOut()
    }

    @Test func aHighlightAndItsDeletionReachTheOtherDevice() async throws {
        let phone = try await TestDevice(name: "test-notes-phone")
        let pad = try await TestDevice(name: "test-notes-pad")
        let edition = try #require(try await phone.api.works().works.compactMap { $0.edition(.epub) }.first)
        let locator = try #require(JSON(text: #"{"href":"OEBPS/ch2.xhtml","type":"application/xhtml+xml","locations":{"progression":0.3},"text":{"highlight":"a truth universally acknowledged"}}"#))

        let now = Date().millis
        var made = AnnotationRow(editionID: edition.id, kind: AnnotationRow.highlight, locator: locator,
                                 text: "Opening line", color: "yellow", createdAt: now, updatedAt: now)
        made = try phone.db.saveLocalAnnotation(made, deviceID: phone.deviceID)
        #expect(try phone.db.dirtyAnnotations().contains { $0.id == made.id })
        await phone.sync.syncNow()
        #expect(try phone.db.dirtyAnnotations().isEmpty)

        await pad.sync.syncNow()
        let onPad = try #require(try pad.db.annotations(editionID: edition.id).first { $0.id == made.id })
        #expect(onPad.locator == locator)
        #expect(onPad.text == "Opening line")
        #expect(onPad.color == "yellow")
        #expect(onPad.createdAt == made.createdAt)

        // The iPad edits the note; the phone deletes it later. The deletion wins everywhere.
        var edited = onPad
        edited.text = "Opening line, edited"
        edited = try pad.db.saveLocalAnnotation(edited, deviceID: pad.deviceID)
        await pad.sync.syncNow()
        await phone.sync.syncNow()
        #expect(try phone.db.annotations(editionID: edition.id).first { $0.id == made.id }?.text == "Opening line, edited")

        var gone = try #require(try phone.db.annotations(editionID: edition.id).first { $0.id == made.id })
        gone.deleted = true
        try phone.db.saveLocalAnnotation(gone, deviceID: phone.deviceID, now: Date(millis: edited.updatedAt + 5))
        await phone.sync.syncNow()
        await pad.sync.syncNow()
        #expect(try pad.db.annotations(editionID: edition.id).contains { $0.id == made.id } == false)
        #expect(try phone.db.annotations(editionID: edition.id).contains { $0.id == made.id } == false)
        await phone.signOut()
        await pad.signOut()
    }

    @Test func aHighlightMadeUnderAWrongClockWaitsAndThenGoes() async throws {
        let phone = try await TestDevice(name: "test-clock-phone")
        let edition = try #require(try await phone.api.works().works.compactMap { $0.edition(.epub) }.first)
        let locator = try #require(JSON(text: #"{"href":"OEBPS/ch2.xhtml","type":"application/xhtml+xml","locations":{"progression":0.4}}"#))
        // This device believes it is three days from now.
        let wrong: @Sendable () -> Date = { Date().addingTimeInterval(3 * 86_400) }
        let made = try phone.db.saveLocalAnnotation(
            AnnotationRow(editionID: edition.id, kind: AnnotationRow.highlight, locator: locator, createdAt: wrong().millis, updatedAt: wrong().millis),
            deviceID: phone.deviceID, now: wrong())
        let misled = SyncEngine(api: phone.api, db: phone.db, deviceID: phone.deviceID, now: wrong)
        let said = Task { () -> String? in
            for await event in misled.events { if case .finished(let error) = event { return error } }
            return nil
        }
        await misled.syncNow()
        #expect(await said.value == SyncEngine.clockAheadMessage)
        // Refused, and kept for later.
        #expect(try phone.db.dirtyAnnotations().map(\.id) == [made.id])

        // The clock is put right: the highlight is dated now and goes.
        await phone.sync.syncNow()
        #expect(try phone.db.dirtyAnnotations().isEmpty)
        let pad = try await TestDevice(name: "test-clock-pad")
        await pad.sync.syncNow()
        let onPad = try #require(try pad.db.annotations(editionID: edition.id).first { $0.id == made.id })
        #expect(abs(onPad.updatedAt - Date().millis) < 60_000)

        var gone = onPad
        gone.deleted = true
        try pad.db.saveLocalAnnotation(gone, deviceID: pad.deviceID)
        await pad.sync.syncNow()
        await phone.signOut()
        await pad.signOut()
    }

    @Test func aChangedHistoryMakesTheDeviceOfferEverythingAgain() async throws {
        let phone = try await TestDevice(name: "test-restore-phone")
        let edition = try #require(try await phone.api.works().works.compactMap { $0.edition(.epub) }.first)
        let locator = try #require(JSON(text: #"{"href":"OEBPS/ch2.xhtml","type":"application/xhtml+xml","locations":{"progression":0.5}}"#))
        let now = Date().millis
        var made = try phone.db.saveLocalAnnotation(
            AnnotationRow(editionID: edition.id, kind: AnnotationRow.highlight, locator: locator, createdAt: now, updatedAt: now),
            deviceID: phone.deviceID)
        await phone.sync.syncNow()
        let history = try #require(try phone.db.string(.syncHistory))
        let seq = try phone.db.int(.syncSeq)
        #expect(seq > 0)
        #expect(try phone.db.waitingCount() == 0)

        // As if the server had been restored since: the history this device knows is another one.
        try phone.db.setString(.syncHistory, "an-earlier-history")
        await phone.sync.syncNow()
        #expect(try phone.db.string(.syncHistory) == history)
        #expect(try phone.db.int(.syncSeq) >= seq)
        // Everything was offered again and the server, which has it all, said so.
        #expect(try phone.db.waitingCount() == 0)
        #expect(try phone.db.annotations(editionID: edition.id).contains { $0.id == made.id })

        made.deleted = true
        try phone.db.saveLocalAnnotation(made, deviceID: phone.deviceID)
        await phone.sync.syncNow()
        await phone.signOut()
    }

    @Test func aShelfAndItsChangesReachTheOtherDevice() async throws {
        let phone = try await TestDevice(name: "test-shelf-phone")
        let pad = try await TestDevice(name: "test-shelf-pad")
        let works = try await phone.api.works().works
        let now = Date().millis
        var shelf = CollectionRow(name: "To read \(now)", workIDs: [works[0].id], createdAt: now, updatedAt: now)
        shelf = try phone.db.saveLocalCollection(shelf, deviceID: phone.deviceID)
        await phone.sync.syncNow()
        #expect(try phone.db.dirtyCollections().isEmpty)

        await pad.sync.syncNow()
        var onPad = try #require(try pad.db.collections().first { $0.id == shelf.id })
        #expect(onPad.name == shelf.name)
        #expect(onPad.workIDs == [works[0].id])

        // The iPad adds a second book in front; the order is kept as sent.
        onPad.workIDs.insert(works[1].id, at: 0)
        onPad = try pad.db.saveLocalCollection(onPad, deviceID: pad.deviceID)
        await pad.sync.syncNow()
        await phone.sync.syncNow()
        #expect(try phone.db.collections().first { $0.id == shelf.id }?.workIDs == [works[1].id, works[0].id])

        var gone = onPad
        gone.deleted = true
        try pad.db.saveLocalCollection(gone, deviceID: pad.deviceID)
        await pad.sync.syncNow()
        await phone.sync.syncNow()
        #expect(try phone.db.collections().contains { $0.id == shelf.id } == false)
        await phone.signOut()
        await pad.signOut()
    }

    @Test func aDrawingOnAPDFPageReachesTheOtherDevice() async throws {
        let phone = try await TestDevice(name: "test-ink-phone")
        let pad = try await TestDevice(name: "test-ink-pad")
        let edition = try #require(try await pad.api.works().works.compactMap { $0.edition(.pdf) }.first)
        let page = Int.random(in: 100...100_000) // a page of its own, so reruns start clean
        let drawing = Data((0..<5000).map { UInt8(truncatingIfNeeded: $0 &* 31) })

        try pad.db.saveLocalInk(editionID: edition.id, page: page, data: drawing)
        await pad.sync.syncNow()
        #expect(try pad.db.dirtyInk().isEmpty)

        await phone.sync.syncNow()
        #expect(try phone.db.ink(editionID: edition.id, page: page) == drawing)
        #expect(try phone.db.inkNeedingFetch().isEmpty)

        // A newer drawing replaces it; erasing the page clears it everywhere.
        let second = Data(drawing.reversed())
        try phone.db.saveLocalInk(editionID: edition.id, page: page, data: second)
        await phone.sync.syncNow()
        await pad.sync.syncNow()
        #expect(try pad.db.ink(editionID: edition.id, page: page) == second)

        try pad.db.saveLocalInk(editionID: edition.id, page: page, data: nil)
        await pad.sync.syncNow()
        await phone.sync.syncNow()
        #expect(try phone.db.ink(editionID: edition.id, page: page) == nil)
        await phone.signOut()
        await pad.signOut()
    }

    @Test func drawingsOnSeveralPagesArriveInOneAnswer() async throws {
        let phone = try await TestDevice(name: "test-inkmany-phone")
        let pad = try await TestDevice(name: "test-inkmany-pad")
        let edition = try #require(try await pad.api.works().works.compactMap { $0.edition(.pdf) }.first)
        let first = Int.random(in: 200_000...900_000)
        let pages = (0..<12).map { first + $0 }
        func drawing(_ page: Int) -> Data { Data((0..<3000).map { UInt8(truncatingIfNeeded: $0 &* 7 &+ page) }) }

        for page in pages { try pad.db.saveLocalInk(editionID: edition.id, page: page, data: drawing(page)) }
        // The push sends eight at a time.
        await pad.sync.syncNow()
        await pad.sync.syncNow()
        #expect(try pad.db.dirtyInk().isEmpty)

        // The server's batch answer has the shape the app expects.
        let batch = try await phone.api.ink(editionID: edition.id, pages: pages + [first + 500])
        #expect(Set(batch.pages.map(\.page)) == Set(pages))
        #expect(batch.pages.allSatisfy { $0.data.flatMap { Data(base64Encoded: $0) } == drawing($0.page) })

        await phone.sync.syncNow()
        for page in pages { #expect(try phone.db.ink(editionID: edition.id, page: page) == drawing(page)) }
        #expect(try phone.db.inkNeedingFetch().isEmpty)

        for page in pages { try pad.db.saveLocalInk(editionID: edition.id, page: page, data: nil) }
        await pad.sync.syncNow()
        await pad.sync.syncNow()
        await phone.signOut()
        await pad.signOut()
    }

    @MainActor @Test func timeSpentReadingAndListeningIsCountedByTheServer() async throws {
        let phone = try await TestDevice(name: "test-stats-phone")
        let works = try await phone.api.works().works
        let book = try #require(works.compactMap { $0.edition(.epub) }.first)
        let audio = try #require(works.compactMap { $0.edition(.audio) }.first)
        let tracker = SessionTracker(db: phone.db)
        // A day of its own far in the past, so reruns and real use do not mix in.
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        let dayNumber = Int.random(in: 1000...9000)
        let start = Date(timeIntervalSince1970: Double(dayNumber) * 86_400 + 9 * 3600)
        let day = SessionTracker.dayText(start, calendar: calendar)

        // Ten minutes of page turns a minute apart, a long break, then five more.
        for minute in 0...10 { tracker.activity(editionID: book.id, kind: "read", now: start + Double(minute) * 60, calendar: calendar) }
        for minute in 30...35 { tracker.activity(editionID: book.id, kind: "read", now: start + Double(minute) * 60, calendar: calendar) }
        // Twenty minutes of listening, ticking every half second.
        for tick in 0...2400 { tracker.activity(editionID: audio.id, kind: "listen", now: start + 3600 + Double(tick) * 0.5, calendar: calendar) }
        tracker.flush(now: start + 3600 + 1200)
        #expect(try phone.db.dirtySessions(limit: 10).count == 3)
        await phone.sync.syncNow()
        #expect(try phone.db.dirtySessions(limit: 10).isEmpty)

        let stats = try await phone.api.stats(from: day, to: day, today: day)
        #expect(stats.total.readMs == 15 * 60_000)
        #expect(stats.total.listenMs == 20 * 60_000)
        #expect(stats.days.map(\.day) == [day])
        #expect(stats.books.isEmpty == false)

        await phone.signOut()
    }

    @Test func aShelfAndARatingReachTheOtherDevice() async throws {
        let phone = try await TestDevice(name: "test-state-phone")
        let pad = try await TestDevice(name: "test-state-pad")
        let work = try #require(try await pad.api.works().works.last)
        let now = Date().millis

        try pad.db.saveLocalState(StateRow(workID: work.id, status: "want", rating: 4.5, updatedAt: now))
        await pad.sync.syncNow()
        #expect(try pad.db.dirtyStates(limit: 10).isEmpty)
        await phone.sync.syncNow()
        #expect(try phone.db.state(workID: work.id)?.status == "want")
        #expect(try phone.db.state(workID: work.id)?.rating == 4.5)

        // Clearing sends nulls, and the other device sees no shelf and no rating.
        try phone.db.saveLocalState(StateRow(workID: work.id, status: nil, rating: nil, updatedAt: now + 10))
        await phone.sync.syncNow()
        await pad.sync.syncNow()
        let cleared = try #require(try pad.db.state(workID: work.id))
        #expect(cleared.status == nil && cleared.rating == nil)
        await phone.signOut()
        await pad.signOut()
    }

    @Test func searchFindsWordBeginningsInEveryField() throws {
        func work(_ title: String, _ author: String, series: String? = nil, narrator: String? = nil, about: String? = nil) throws -> Work {
            var edition: [String: Any] = ["id": "e-" + title, "work_id": title, "kind": "audio"]
            if let narrator { edition["narrators"] = [narrator] }
            var json: [String: Any] = ["id": title, "title": title, "authors": [author], "editions": [edition]]
            json["series"] = series
            json["description"] = about
            return try JSONDecoder().decode(Work.self, from: JSONSerialization.data(withJSONObject: json))
        }
        let works = [
            try work("Moby-Dick", "Herman Melville", about: "A whale and a captain."),
            try work("Germinal", "Émile Zola", series: "Les Rougon-Macquart"),
            try work("The Whale Road", "A. Writer", narrator: "Dick Hill"),
        ]
        func titles(_ query: String) -> [String] { LibrarySearch.search(works, for: query).map(\.work.title) }
        #expect(titles("mob dic") == ["Moby-Dick"])
        #expect(titles("emile zola") == ["Germinal"])
        #expect(titles("rougon") == ["Germinal"])
        // Title beats description; a narrator is found too.
        #expect(titles("whale") == ["The Whale Road", "Moby-Dick"])
        #expect(titles("dick") == ["Moby-Dick", "The Whale Road"])
        #expect(titles("oby") == [])
        #expect(LibrarySearch.search(works, for: "captain").first?.matched == ["description"])
        #expect(titles("  ").count == 3)
    }

    @Test func theShelfRuleMatchesTheDocument() {
        func position(_ percent: Double, finished: Bool = false, at: Millis) -> ProgressRow {
            ProgressRow(editionID: "e", locator: .null, percent: percent, finished: finished, updatedAt: at)
        }
        func state(_ status: String?, at: Millis) -> StateRow { StateRow(workID: "w", status: status, updatedAt: at) }
        #expect(Shelf.of(state: nil, positions: []) == nil)
        #expect(Shelf.of(state: nil, positions: [position(0.2, at: 1)]) == .reading)
        #expect(Shelf.of(state: nil, positions: [position(0.2, at: 1), position(1, finished: true, at: 2)]) == .finished)
        #expect(Shelf.of(state: state(nil, at: 9), positions: [position(0.2, at: 1)]) == .reading)
        #expect(Shelf.of(state: state("finished", at: 1), positions: [position(0.1, at: 5)]) == .finished)
        #expect(Shelf.of(state: state("want", at: 5), positions: [position(0.1, at: 1)]) == .want)
        #expect(Shelf.of(state: state("want", at: 5), positions: [position(0.1, at: 9)]) == .reading)
        #expect(Shelf.of(state: state("dropped", at: 5), positions: [position(0.1, at: 9)]) == .reading)
        #expect(Shelf.of(state: state("dropped", at: 5), positions: [position(0.1, at: 1)]) == .dropped)
        #expect(Shelf.of(state: state("reading", at: 5), positions: [position(1, finished: true, at: 9)]) == .finished)
        #expect(Shelf.of(state: state("reading", at: 5), positions: [position(1, finished: true, at: 1)]) == .reading)
    }

    @Test func aDeviceCanBeSignedOutFromAnother() async throws {
        let phone = try await TestDevice(name: "test-devices-phone")
        let pad = try await TestDevice(name: "test-devices-pad")
        let seen = try await phone.api.devices()
        #expect(seen.first { $0.current }?.id == phone.deviceID)
        #expect(seen.contains { $0.id == pad.deviceID && !$0.current })
        try await phone.api.removeDevice(id: pad.deviceID)
        #expect(try await phone.api.devices().contains { $0.id == pad.deviceID } == false)
        // The signed-out device's token no longer works.
        do {
            _ = try await pad.api.devices()
            Issue.record("the removed device could still ask")
        } catch let error as APIError {
            #expect(error.isUnauthorized)
        }
        await phone.signOut()
    }

    /// Two devices both change the same things with no connection, then
    /// come back in either order: the later change wins on both, and nothing
    /// is left waiting.
    @Test func changesMadeOfflineOnTwoDevicesSettleTheSameWay() async throws {
        let phone = try await TestDevice(name: "test-offline-phone")
        let pad = try await TestDevice(name: "test-offline-pad")
        let edition = try #require(try await pad.api.works().works.compactMap { $0.edition(.epub) }.first)
        let base = Date()

        // A highlight both devices know about.
        var mark = AnnotationRow(editionID: edition.id, kind: AnnotationRow.highlight,
                                 locator: .object(["href": .string("c1.xhtml")]), text: nil, color: "yellow",
                                 createdAt: base.millis, updatedAt: base.millis)
        mark = try phone.db.saveLocalAnnotation(mark, deviceID: phone.deviceID, now: base)
        await phone.sync.syncNow()
        await pad.sync.syncNow()
        #expect(try pad.db.annotations(editionID: edition.id).contains { $0.id == mark.id })

        // Offline: the phone recolours it and reads on; later, the pad deletes it and reads further.
        var onPhone = mark
        onPhone.color = "green"
        try phone.db.saveLocalAnnotation(onPhone, deviceID: phone.deviceID, now: base.addingTimeInterval(10))
        try phone.db.recordLocalProgress(editionID: edition.id, locator: .object(["n": .number(1)]), percent: 0.31,
                                         finished: false, deviceID: phone.deviceID, now: base.addingTimeInterval(10))
        var onPad = mark
        onPad.deleted = true
        try pad.db.saveLocalAnnotation(onPad, deviceID: pad.deviceID, now: base.addingTimeInterval(20))
        try pad.db.recordLocalProgress(editionID: edition.id, locator: .object(["n": .number(2)]), percent: 0.47,
                                       finished: false, deviceID: pad.deviceID, now: base.addingTimeInterval(20))
        #expect(try pad.db.waitingCount() == 2)

        // The later writer comes back first; the earlier one must not undo it.
        await pad.sync.syncNow()
        await phone.sync.syncNow()
        await pad.sync.syncNow()

        for device in [phone, pad] {
            #expect(try device.db.waitingCount() == 0)
            #expect(try device.db.annotations(editionID: edition.id).contains { $0.id == mark.id } == false)
            #expect(try device.db.progress(editionID: edition.id)?.percent == 0.47)
        }
        await phone.signOut()
        await pad.signOut()
    }

    /// A download cut off partway carries on from what it had.
    @Test func anInterruptedDownloadIsPickedUpAgain() async throws {
        let device = try await TestDevice(name: "test-resume")
        let work = try #require(try await device.api.works().works.first { $0.edition(.audio) != nil })
        let edition = try await device.api.edition(id: try #require(work.edition(.audio)).id)
        try await device.downloads.start(edition)
        // Stand in for a dropped connection: the transfers stop and are marked failed.
        try await Task.sleep(nanoseconds: 30_000_000)
        await device.downloads.interruptForTesting()
        let before = try #require(try device.db.download(editionID: edition.id))
        await device.downloads.retryInterrupted()
        var summary = before
        for _ in 0..<200 {
            summary = try #require(try device.db.download(editionID: edition.id))
            if summary.parts.allSatisfy({ $0.state == .done }) { break }
            try await Task.sleep(nanoseconds: 50_000_000)
        }
        #expect(summary.parts.allSatisfy { $0.state == .done })
        for part in summary.parts {
            #expect(device.downloads.localFile(editionID: edition.id, part: part.part) != nil)
        }
        try await device.downloads.remove(editionID: edition.id)
        await device.signOut()
    }

    /// Needs a server where some EPUB and audiobook are lined up; passes quietly where none are.
    @Test func aPlaceInTheBookAndAMomentInTheAudioFindEachOther() async throws {
        let device = try await TestDevice(name: "test-jump")
        var pair: AlignmentSummary?
        for work in try await device.api.works().works {
            guard let book = work.edition(.epub), work.edition(.audio) != nil else { continue }
            if let found = try await device.api.alignments(editionID: book.id).first { pair = found; break }
        }
        if let pair {
            let spoken = try await device.api.bookPlace(ebook: pair.ebookEditionID, audio: pair.audioEditionID, audioMs: 120_000)
            #expect(spoken.matched)
            let href = try #require(spoken.href)
            let progression = try #require(spoken.progression)
            #expect(spoken.bookLocator?["locations"]?["progression"]?.doubleValue == progression)
            // And back again: the same sentence starts at the same moment.
            let back = try await device.api.audioPlace(ebook: pair.ebookEditionID, audio: pair.audioEditionID,
                                                       href: href, progression: progression)
            #expect(back.matched)
            #expect(abs((back.audioMs ?? 0) - (spoken.audioMs ?? -99_999)) < 5_000)
        }
        await device.signOut()
    }

    @Test func aRevokedTokenIsReportedAsSignedOut() async throws {
        let device = try await TestDevice(name: "test-revoked")
        try await device.api.logout()
        var events = device.sync.events.makeAsyncIterator()
        await device.sync.syncNow()
        var sawUnauthorized = false
        while let event = await events.next() {
            if case .unauthorized = event { sawUnauthorized = true }
            if case .finished = event { break }
        }
        #expect(sawUnauthorized)
    }

    /// Needs uploads on (UPLOADS_ENABLED=true) and an administrator.
    @Test func aBookTakenOutOfTheLibraryIsGoneFromTheList() async throws {
        let device = try await TestDevice(name: "test-remove")
        guard try await device.api.info().uploads == true else { await device.signOut(); return }
        let before = try await device.api.works().works
        let source = try #require(before.compactMap { $0.edition(.epub) }.first)
        let (bytes, _) = try await URLSession.shared.data(for: device.api.fileRequest(editionID: source.id))
        let copy = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).epub")
        try bytes.write(to: copy)
        defer { try? FileManager.default.removeItem(at: copy) }
        _ = try await device.api.upload(file: copy, to: "Removal test/\(copy.lastPathComponent)")

        let known = Set(before.flatMap { $0.editions.map(\.id) })
        var added: String?
        for _ in 0..<100 where added == nil {
            try await Task.sleep(nanoseconds: 200_000_000)
            added = try await device.api.works().works.flatMap { $0.editions.map(\.id) }.first { !known.contains($0) }
        }
        let id = try #require(added)
        try await device.api.removeEdition(id: id)
        let after = try await device.api.works().works.flatMap { $0.editions.map(\.id) }
        #expect(!after.contains(id))
        #expect(after.contains(source.id))
        await device.signOut()
    }
}
