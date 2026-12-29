import Foundation
import Testing
@testable import BooksCore

struct Vectors: Decodable {
    struct Case: Decodable {
        var name: String
        var stored_updated_at: Int64?
        var incoming_updated_at: Int64
        var now: Int64
        var expect: String
        var reason: String?
    }
    var max_future_ms: Int64
    var cases: [Case]
}

@Test func mergeRuleMatchesSharedVectors() throws {
    let url = try #require(Bundle.module.url(forResource: "sync-vectors", withExtension: "json"))
    let vectors = try JSONDecoder().decode(Vectors.self, from: Data(contentsOf: url))
    #expect(vectors.max_future_ms == MergeRule.maxFutureMs)
    #expect(vectors.cases.count >= 10)
    for c in vectors.cases {
        let decision = MergeRule.decide(storedUpdatedAt: c.stored_updated_at, incomingUpdatedAt: c.incoming_updated_at, now: c.now)
        switch c.expect {
        case "applied": #expect(decision == .applied, "\(c.name)")
        case "stale": #expect(decision == .stale, "\(c.name)")
        case "rejected": #expect(decision == .rejected(reason: c.reason ?? ""), "\(c.name)")
        default: Issue.record("unknown expectation in \(c.name)")
        }
    }
}

@Test func locatorsSurviveARoundTripUntouched() throws {
    let text = #"{"href":"OEBPS/ch3.xhtml","locations":{"progression":0.4,"totalProgression":0.21,"position":12},"text":{"before":"a_b"},"type":"application/xhtml+xml"}"#
    let json = try #require(JSON(text: text))
    #expect(json["locations"]?["totalProgression"]?.doubleValue == 0.21)
    #expect(JSON(text: json.text) == json)
    // Whole numbers stay integers, keys keep their spelling.
    #expect(json.text.contains(#""position":12"#))
    #expect(json.text.contains("totalProgression"))

    let audio = AudioLocator.make(positionMs: 3_600_500, track: 2, trackPositionMs: 500)
    #expect(audio.text.contains(#""position_ms":3600500"#))
    #expect(AudioLocator.positionMs(audio) == 3_600_500)
}

@Test func decodesTheDocumentedWorkShape() throws {
    let body = """
    {"total":1,"library_version":12,"works":[{"id":"w1","title":"The Hobbit","sort_title":"hobbit",
    "authors":["J.R.R. Tolkien"],"series":"Middle-earth","series_index":1.0,"description":"...","language":"en",
    "cover_edition_id":"e1","created_at":1765763000000,"updated_at":1765763000000,
    "editions":[{"id":"e1","work_id":"w1","kind":"audio","mime":"audio/mp4","size":312000000,"file_hash":"6ac6",
    "duration_ms":39600000,"narrators":["Andy Serkis"],"publisher":null,"published":"2020","identifier":null,
    "has_cover":true,"added_at":1765763000000,"updated_at":1765763000000}]}]}
    """
    let decoded = try JSONDecoder().decode(WorksResponse.self, from: Data(body.utf8))
    #expect(decoded.libraryVersion == 12)
    #expect(decoded.works[0].edition(.audio)?.durationMs == 39_600_000)
    #expect(decoded.works[0].edition(.epub) == nil)
}

@Test func typedServerAddressesBecomeCandidateURLs() {
    #expect(APIClient.candidateURLs(for: " nas.local:8080/ ").map(\.absoluteString) == ["https://nas.local:8080", "http://nas.local:8080"])
    #expect(APIClient.candidateURLs(for: "http://10.0.0.5:8080").map(\.absoluteString) == ["http://10.0.0.5:8080"])
    #expect(APIClient.candidateURLs(for: "https://books.example.com/books/api/").map(\.absoluteString) == ["https://books.example.com/books"])
    #expect(APIClient.candidateURLs(for: "  ").isEmpty)
    let api = APIClient(baseURL: URL(string: "https://example.com/books")!, tokens: InMemoryTokenStore("t"))
    #expect(api.url("/works").absoluteString == "https://example.com/books/api/works")
    #expect(api.liveSocket().currentRequest?.url?.absoluteString == "wss://example.com/books/api/sync/ws")
}

@Test func localProgressIsQueuedAndSettled() throws {
    let db = try AppDatabase(path: nil)
    let t0 = Date(millis: 1_700_000_000_000)
    let first = try db.recordLocalProgress(editionID: "e1", locator: .object(["a": .number(1)]), percent: 0.2, finished: false, deviceID: "me", now: t0)
    #expect(try db.dirtyProgress().map(\.editionID) == ["e1"])

    // A second write in the same millisecond still gets a later timestamp.
    let second = try db.recordLocalProgress(editionID: "e1", locator: .object(["a": .number(2)]), percent: 0.3, finished: false, deviceID: "me", now: t0)
    #expect(second.updatedAt > first.updatedAt)

    // The answer to the first push must not clear the newer, unsent write.
    try db.settlePushedProgress(sent: first, status: .applied, current: first)
    #expect(try db.dirtyProgress().count == 1)
    try db.settlePushedProgress(sent: second, status: .applied, current: second)
    #expect(try db.dirtyProgress().isEmpty)
    #expect(try db.progress(editionID: "e1")?.percent == 0.3)
}

@Test func staleAnswerAdoptsTheServersRow() throws {
    let db = try AppDatabase(path: nil)
    let mine = try db.recordLocalProgress(editionID: "e1", locator: .object([:]), percent: 0.1, finished: false, deviceID: "me", now: Date(millis: 1000))
    let theirs = ProgressRow(editionID: "e1", locator: .object(["x": .bool(true)]), percent: 0.6, finished: false, updatedAt: 5000, deviceID: "ipad")
    let replaced = try db.settlePushedProgress(sent: mine, status: .stale, current: theirs)
    #expect(replaced)
    #expect(try db.progress(editionID: "e1") == theirs)
    #expect(try db.dirtyProgress().isEmpty)
}

@Test func pulledRowsFollowTheMergeRule() throws {
    let db = try AppDatabase(path: nil)
    try db.recordLocalProgress(editionID: "e1", locator: .object([:]), percent: 0.5, finished: false, deviceID: "me", now: Date(millis: 5000))
    let older = ProgressRow(editionID: "e1", locator: .object([:]), percent: 0.1, finished: false, updatedAt: 4000, deviceID: "ipad")
    let other = ProgressRow(editionID: "e2", locator: .object([:]), percent: 0.9, finished: false, updatedAt: 4000, deviceID: "ipad")
    let applied = try db.applyPulled(progress: [older, other], annotations: [], seq: 7)
    #expect(applied == [other])
    #expect(try db.progress(editionID: "e1")?.percent == 0.5)
    #expect(try db.dirtyProgress().count == 1)   // the local row is still waiting to be pushed
    #expect(try db.int(.syncSeq) == 7)

    let newer = ProgressRow(editionID: "e1", locator: .object([:]), percent: 0.7, finished: false, updatedAt: 9000, deviceID: "ipad")
    #expect(try db.applyPulled(progress: [newer], annotations: [], seq: 8) == [newer])
    #expect(try db.dirtyProgress().isEmpty)
}

@Test func downloadSummaryAddsUpItsParts() throws {
    let db = try AppDatabase(path: nil)
    try db.saveDownloadParts([
        DownloadPart(editionID: "a", part: 0, state: .done, bytesDone: 100, bytesTotal: 100, fileName: "track-000.mp3", fileHash: "h", error: nil),
        DownloadPart(editionID: "a", part: 1, state: .downloading, bytesDone: 50, bytesTotal: 300, fileName: "track-001.mp3", fileHash: "h", error: nil),
    ])
    let summary = try #require(try db.download(editionID: "a"))
    #expect(!summary.isComplete && summary.isActive)
    #expect(summary.fraction == 150.0 / 400.0)
    try db.updateDownloadPart(editionID: "a", part: 1) { $0.state = .done }
    #expect(try db.download(editionID: "a")?.isComplete == true)
    #expect(LibraryFiles.fileName(part: 3, mime: "audio/mpeg", kind: .audio) == "track-003.mp3")
    #expect(LibraryFiles.fileName(part: DownloadPart.wholeFile, mime: "application/epub+zip", kind: .epub) == "book.epub")
}

@Test func clockText() {
    #expect(Int64(3_723_000).clockText == "1:02:03")
    #expect(Int64(83_000).clockText == "1:23")
    #expect(Int64(5_400_000).durationText == "1 hr 30 min")
}

@Test func importedFilesGetAFolderOfTheirOwn() {
    #expect(BookImport.libraryPath(forFileNamed: "Emma.epub") == "Imported/Emma/Emma.epub")
    #expect(BookImport.libraryPath(forFileNamed: "..hidden/odd:name.m4b") == "Imported/hidden-odd-name/hidden-odd-name.m4b")
    #expect(BookImport.isImportable("Book.EPUB"))
    #expect(BookImport.isImportable("talk.m4b"))
    #expect(BookImport.isImportable("Emma.AZW3"))
    #expect(BookImport.isImportable("Walden.txt"))
    #expect(!BookImport.isImportable("notes.docx"))
}

@Test func serverInfoReadsTheUploadsFlag() throws {
    let on = Data(#"{"name":"s","version":"1","api_version":1,"needs_setup":false,"auth":{"password":true,"trusted_header":false},"uploads":true}"#.utf8)
    let old = Data(#"{"name":"s","version":"1","api_version":1,"needs_setup":false,"auth":{"password":true,"trusted_header":false}}"#.utf8)
    #expect(try JSONDecoder().decode(ServerInfo.self, from: on).uploads == true)
    #expect(try JSONDecoder().decode(ServerInfo.self, from: old).uploads == nil)
}

private func seriesWork(_ id: String, _ series: String?, _ index: Double?) -> Work {
    Work(id: id, title: id, sortTitle: nil, authors: ["A"], series: series, seriesIndex: index, description: "Old",
         language: nil, coverEditionID: nil, locked: nil, coverVersion: nil, createdAt: nil, updatedAt: nil, editions: [])
}

@Test func nextInSeriesFollowsTheLastFinishedBook() {
    let works = [seriesWork("one", "Saga", 1), seriesWork("two", "Saga", 2), seriesWork("three", "Saga", 3),
                 seriesWork("lone", nil, nil), seriesWork("other", "Unread", 1)]
    #expect(SeriesOrder.next(in: works) { $0.id == "one" ? .finished : nil }.map(\.id) == ["two"])
    #expect(SeriesOrder.next(in: works) { ["one", "two"].contains($0.id) ? .finished : nil }.map(\.id) == ["three"])
    // Nothing is offered while a book of the series is being read, or when all are done.
    #expect(SeriesOrder.next(in: works) { $0.id == "one" ? .finished : $0.id == "two" ? .reading : nil }.isEmpty)
    #expect(SeriesOrder.next(in: works) { $0.series == "Saga" ? .finished : nil }.isEmpty)
}

@Test func detailCorrectionsSendOnlyWhatChanged() throws {
    var work = seriesWork("Emma", "Saga", 2)
    work.title = "Emma"
    let same = WorkPatch.changes(from: work, title: "Emma", authors: "A", series: "Saga", seriesIndex: "2", description: "Old")
    #expect(same.isEmpty)
    let patch = WorkPatch.changes(from: work, title: " Emma! ", authors: "Jane Austen, B", series: "", seriesIndex: "2", description: "")
    let json = String(decoding: try JSONEncoder().encode(patch), as: UTF8.self)
    #expect(patch.title == "Emma!")
    #expect(patch.authors == ["Jane Austen", "B"])
    #expect(json.contains(#""series":null"#))
    #expect(json.contains(#""series_index":null"#))
    #expect(json.contains(#""description":null"#))
    #expect(!json.contains("locked"))
}

@Test func longPausesAreAnnouncedOnceAndEndWithSound() {
    var quiet = 0.0
    var announced = false
    // Short gaps between words are left alone.
    #expect(SilenceWatcher.step(peak: 0.001, seconds: 0.2, quietSeconds: &quiet, announced: &announced) == nil)
    #expect(SilenceWatcher.step(peak: 0.3, seconds: 0.1, quietSeconds: &quiet, announced: &announced) == nil)
    // A long one is announced once, then ended by the first sound.
    #expect(SilenceWatcher.step(peak: 0.001, seconds: 0.3, quietSeconds: &quiet, announced: &announced) == nil)
    #expect(SilenceWatcher.step(peak: 0.001, seconds: 0.3, quietSeconds: &quiet, announced: &announced) == true)
    #expect(SilenceWatcher.step(peak: 0.001, seconds: 0.3, quietSeconds: &quiet, announced: &announced) == nil)
    #expect(SilenceWatcher.step(peak: 0.2, seconds: 0.1, quietSeconds: &quiet, announced: &announced) == false)
    #expect(SilenceWatcher.step(peak: 0.2, seconds: 0.1, quietSeconds: &quiet, announced: &announced) == nil)
}

#if os(macOS)
import AVFoundation

/// Plays a spoken file with a three second pause in it, muted, and checks
/// the watcher hears the pause begin and end. Needs the Mac's `say`.
@Test func aRealPauseIsHeardWhilePlaying() async throws {
    let say = URL(fileURLWithPath: "/usr/bin/say")
    guard FileManager.default.isExecutableFile(atPath: say.path) else { return }
    let file = FileManager.default.temporaryDirectory.appendingPathComponent("pause-\(UUID().uuidString).m4a")
    defer { try? FileManager.default.removeItem(at: file) }
    let process = Process()
    process.executableURL = say
    process.arguments = ["-o", file.path, "--data-format=aac", "One two three. [[slnc 3000]] Four five six."]
    try process.run()
    process.waitUntilExit()
    guard process.terminationStatus == 0, FileManager.default.fileExists(atPath: file.path) else { return }

    final class Heard: @unchecked Sendable {
        let lock = NSLock()
        var changes: [Bool] = []
        func add(_ change: Bool) { lock.lock(); changes.append(change); lock.unlock() }
        var all: [Bool] { lock.lock(); defer { lock.unlock() }; return changes }
    }
    let heard = Heard()
    let watcher = SilenceWatcher { heard.add($0) }
    let asset = AVURLAsset(url: file)
    let item = AVPlayerItem(asset: asset)
    let mix = await watcher.mix(for: asset)
    #expect(mix != nil)
    item.audioMix = mix
    let player = AVPlayer(playerItem: item)
    player.volume = 0
    player.play()
    for _ in 0..<80 where heard.all.count < 2 {
        try await Task.sleep(nanoseconds: 100_000_000)
    }
    player.pause()
    #expect(Array(heard.all.prefix(2)) == [true, false])
}

/// Chapters that are files of their own, listed by the server: "End of
/// chapter" stops where one file ends, and a timer that ran out during a
/// pause does not stop the next play.
@MainActor @Test func theSleepTimerStopsWhereAFileEndsAndNotAfterAPause() async throws {
    let say = URL(fileURLWithPath: "/usr/bin/say")
    guard FileManager.default.isExecutableFile(atPath: say.path) else { return }
    let file = FileManager.default.temporaryDirectory.appendingPathComponent("chapter-\(UUID().uuidString).m4a")
    defer { try? FileManager.default.removeItem(at: file) }
    let process = Process()
    process.executableURL = say
    process.arguments = ["-o", file.path, "--data-format=aac", "One two three four five six seven eight."]
    try process.run()
    process.waitUntilExit()
    guard process.terminationStatus == 0 else { return }
    let length = Int(try await AVURLAsset(url: file).load(.duration).seconds * 1000)

    let json = #"{"id":"w","title":"Test","authors":[],"editions":[{"id":"e","work_id":"w","kind":"audio","duration_ms":\#(length * 2),"tracks":[{"index":0,"duration_ms":\#(length)},{"index":1,"duration_ms":\#(length)}],"chapters":[{"index":0,"title":"One","level":0,"start_ms":0},{"index":1,"title":"Two","level":0,"start_ms":\#(length)}]}]}"#
    let work = try JSONDecoder().decode(Work.self, from: Data(json.utf8))
    let player = AudioPlayer()
    player.volume = 0
    player.assetSource = { _, _ in AVURLAsset(url: file) }
    player.load(.init(work: work, edition: work.editions[0]), at: 0, autoplay: false)
    player.setSleepTimer(.until(Date(timeIntervalSinceNow: -5)))
    player.play()
    #expect(player.sleepTimer == nil)
    player.setSleepTimer(.endOfChapter)
    for _ in 0..<150 where player.sleepTimer != nil { try await Task.sleep(nanoseconds: 100_000_000) }
    try await Task.sleep(nanoseconds: 800_000_000)
    #expect(player.sleepTimer == nil && !player.isPlaying)
    #expect(abs(player.positionMs - Int64(length)) < 300, "stopped at \(player.positionMs) of \(length)")
    player.close()
}

/// The player itself, muted, with Skip silence on: a file with a five second
/// pause must take clearly less than its length to play, and say what it saved.
@MainActor @Test func thePlayerHurriesThroughAPause() async throws {
    let say = URL(fileURLWithPath: "/usr/bin/say")
    guard FileManager.default.isExecutableFile(atPath: say.path) else { return }
    let file = FileManager.default.temporaryDirectory.appendingPathComponent("pause-\(UUID().uuidString).m4a")
    defer { try? FileManager.default.removeItem(at: file) }
    let process = Process()
    process.executableURL = say
    process.arguments = ["-o", file.path, "--data-format=aac", "One two three. [[slnc 5000]] Four five six seven eight nine ten."]
    try process.run()
    process.waitUntilExit()
    guard process.terminationStatus == 0 else { return }
    let length = try await AVURLAsset(url: file).load(.duration).seconds
    #expect(length > 6)

    let json = #"{"id":"w","title":"Test","authors":[],"editions":[{"id":"e","work_id":"w","kind":"audio","duration_ms":\#(Int(length * 1000))}]}"#
    let work = try JSONDecoder().decode(Work.self, from: Data(json.utf8))
    let player = AudioPlayer()
    let wasOn = player.skipSilence
    defer { player.skipSilence = wasOn }
    player.volume = 0
    player.rate = 1
    player.skipSilence = true
    player.assetSource = { _, _ in AVURLAsset(url: file) }
    player.load(.init(work: work, edition: work.editions[0]), at: 0, autoplay: true)
    let started = Date()
    // Until it has passed the pause and reached the closing words.
    while player.positionMs < Int64((length - 1) * 1000), Date().timeIntervalSince(started) < length + 4 {
        try await Task.sleep(nanoseconds: 100_000_000)
    }
    let took = Date().timeIntervalSince(started)
    player.pause()
    #expect(took < length - 2, "took \(took) s for \(length) s of audio")
    #expect(player.silenceSavedMs > 1500, "saved \(player.silenceSavedMs) ms")
}
#endif

@Test func aJumpOfferListensToStayHereAndWaitsWhileOutOfSight() {
    var gate = JumpOfferGate()
    let start = Date(timeIntervalSince1970: 1_000_000)
    func row(_ device: String, _ percent: Double) -> ProgressRow {
        ProgressRow(editionID: "e", locator: .null, percent: percent, finished: false, updatedAt: 1, deviceID: device)
    }
    #expect(gate.offer(row("phone", 0.5), active: true, now: start) == .ask)
    gate.decline(device: "phone", now: start)
    #expect(gate.offer(row("phone", 0.6), active: true, now: start + 60) == .declined)
    // Another device is still listened to.
    #expect(gate.offer(row("kobo", 0.6), active: true, now: start + 60) == .ask)
    #expect(gate.offer(row("phone", 0.7), active: true, now: start + JumpOfferGate.quietAfterNo + 1) == .ask)

    // Out of sight: the newest move waits and is handed over once.
    #expect(gate.offer(row("kobo", 0.7), active: false, now: start) == .hidden)
    #expect(gate.offer(row("kobo", 0.8), active: false, now: start) == .hidden)
    #expect(gate.takeHeld(now: start)?.percent == 0.8)
    #expect(gate.takeHeld(now: start) == nil)
    // A move that waited is dropped if its device was told no meanwhile.
    #expect(gate.offer(row("kobo", 0.9), active: false, now: start) == .hidden)
    gate.decline(device: "kobo", now: start)
    #expect(gate.takeHeld(now: start + 1) == nil)

    #expect(JumpOfferGate.detail(ahead: true, listening: true) == "You listened further on another device.")
    #expect(JumpOfferGate.detail(ahead: false, listening: false) == "Another device is at an earlier place.")
}

@Test func rowsWrittenUnderAWrongClockAreDatedAgainOnceItIsRight() throws {
    let db = try AppDatabase(path: nil)
    let day: Int64 = 86_400_000
    let now = Date(millis: 1_700_000_000_000)
    let wrong = Date(millis: now.millis + 3 * day)
    // Written while the clock was three days ahead.
    try db.recordLocalProgress(editionID: "e1", locator: .object([:]), percent: 0.4, finished: false, deviceID: "me", now: wrong)
    let note = try db.saveLocalAnnotation(AnnotationRow(editionID: "e1", kind: AnnotationRow.highlight, locator: .object([:]), createdAt: 1, updatedAt: 1), deviceID: "me", now: wrong)
    // While the clock is still wrong there is nothing to tell them by.
    #expect(try db.redateWaiting(now: wrong) == 0)
    // Once it is right they are dated now, and still waiting to be sent.
    #expect(try db.redateWaiting(now: now) == 2)
    #expect(try db.dirtyProgress().map(\.updatedAt) == [now.millis])
    #expect(try db.dirtyAnnotations().map(\.updatedAt) == [now.millis])
    #expect(try db.dirtyAnnotations().first?.id == note.id)
    #expect(try db.redateWaiting(now: now) == 0)
}

@Test func aSettledRowFromTheFutureDoesNotBlockTheServers() throws {
    let db = try AppDatabase(path: nil)
    let now = Date(millis: 1_700_000_000_000)
    let future = now.millis + 3 * 86_400_000
    // Not waiting, yet dated in this device's future: it never reached the server.
    let ghost = ProgressRow(editionID: "e1", locator: .object([:]), percent: 0.9, finished: false, updatedAt: future, deviceID: "me")
    _ = try db.applyPulled(progress: [ghost], annotations: [], seq: 1, now: Date(millis: future))
    let real = ProgressRow(editionID: "e1", locator: .object([:]), percent: 0.3, finished: false, updatedAt: now.millis - 1000, deviceID: "ipad")
    #expect(try db.applyPulled(progress: [real], annotations: [], seq: 2, now: now) == [real])
    #expect(MergeRule.standing(updatedAt: future, waiting: true, now: now.millis) == future)
}

@Test func afterARestoreEverythingHeldIsOfferedAgain() throws {
    let db = try AppDatabase(path: nil)
    let mine = try db.recordLocalProgress(editionID: "e1", locator: .object([:]), percent: 0.5, finished: false, deviceID: "me", now: Date(millis: 5000))
    try db.settlePushedProgress(sent: mine, status: .applied, current: mine)
    var note = try db.saveLocalAnnotation(AnnotationRow(editionID: "e1", kind: AnnotationRow.highlight, locator: .object([:]), createdAt: 1, updatedAt: 1), deviceID: "me", now: Date(millis: 5000))
    note.deleted = true
    note = try db.saveLocalAnnotation(note, deviceID: "me", now: Date(millis: 6000))
    try db.settlePushedAnnotation(sent: note, current: nil)
    _ = try db.applyPulled(progress: [], annotations: [], seq: 40, history: "a")
    #expect(try db.dirtyProgress().isEmpty)
    #expect(try db.dirtyAnnotations().isEmpty)

    try db.startAgainAfterRestore(history: "b")
    #expect(try db.int(.syncSeq) == 0)
    #expect(try db.string(.syncHistory) == "b")
    #expect(try db.dirtyProgress().map(\.editionID) == ["e1"])
    // The deletion is held and offered too, or the backup's copy would return.
    #expect(try db.dirtyAnnotations().map(\.deleted) == [true])
}

@Test func playingAgainAfterARestGoesBackALittle() {
    #expect(AudioPlayer.rewindMs(afterRest: 30) == 0)
    #expect(AudioPlayer.rewindMs(afterRest: 60) == 5_000)
    #expect(AudioPlayer.rewindMs(afterRest: 600) == 15_000)
    #expect(AudioPlayer.rewindMs(afterRest: 3600) == 30_000)
    #expect(AudioPlayer.resumePlace(from: 100_000, chapterStart: 0, rested: 700) == 85_000)
    // Never back past the start of the chapter.
    #expect(AudioPlayer.resumePlace(from: 100_000, chapterStart: 96_000, rested: 4000) == 96_000)
    #expect(AudioPlayer.resumePlace(from: 100_000, chapterStart: 0, rested: 5) == 100_000)
}

@Test func anAudioBookmarkNamesItsChapterInItsLocator() {
    let plain = AudioLocator.make(positionMs: 61_000, track: 1, trackPositionMs: 1_000)
    let named = AudioLocator.naming(plain, chapter: "Chapter 2")
    #expect(AudioLocator.title(named) == "Chapter 2")
    #expect(AudioLocator.positionMs(named) == 61_000)
    #expect(AudioLocator.title(plain) == nil)
    #expect(AudioLocator.naming(plain, chapter: nil) == plain)
}
