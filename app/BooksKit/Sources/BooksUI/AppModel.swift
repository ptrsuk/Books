import AVFoundation
import BooksCore
import Foundation
import Network
import Observation
import SwiftUI

/// The app's one piece of shared state: who is signed in, the local copy of
/// the library, and the services (sync, downloads, player) behind the screens.
@MainActor
@Observable
public final class AppModel {
    public enum Phase: Equatable {
        case starting
        case signedOut
        case signedIn
        case broken(String)
    }

    /// A book open in the reader.
    public struct Reading: Identifiable, Equatable {
        public var work: Work
        public var edition: Edition
        public var file: URL
        public var id: String { edition.id }
    }

    public private(set) var phase: Phase = .starting
    public private(set) var session: Session?
    /// Files being sent to the server's library (see Importing.swift).
    public internal(set) var imports: [ImportItem] = []
    /// Files handed to the app before it had finished starting.
    @ObservationIgnored var waitingImports: [ImportItem] = []
    public var showImports = false
    public private(set) var snapshot = AppDatabase.Snapshot()
    public private(set) var isSyncing = false
    public private(set) var syncError: String?
    /// The device has no connection at all (airplane mode, no Wi-Fi).
    public private(set) var isOffline = false
    @ObservationIgnored private var pathMonitor: NWPathMonitor?
    public private(set) var isRefreshingLibrary = false
    /// The newest position that arrived from another device, for whichever
    /// screen has that book open to offer a jump.
    public private(set) var incomingProgress: ProgressRow?
    /// Decides when a move by another device is put to the reader.
    @ObservationIgnored private var jumpOffers = JumpOfferGate()
    /// False while the app is in the background: offers wait until it is looked at.
    @ObservationIgnored private var inSight = true

    public enum TabID: Hashable, CaseIterable { case home, library, notes, stats, downloads, settings }

    /// What one window is showing. Each window has its own; the model's
    /// `reading`, `tab` and so on speak for the window last used.
    @MainActor @Observable
    public final class WindowState {
        public var reading: Reading?
        public var showPlayer = false
        public var tab = TabID.home
        public var homePath: [String] = []
        /// The work pages open on top of the library list.
        public var libraryPath: [String] = []
        public var downloadsPath: [String] = []
        /// Which cover each open page came out of, by the id of its book.
        @ObservationIgnored var spots: [String: String] = [:]
        /// The search field of the library is open.
        public var searching = false
        @ObservationIgnored fileprivate var claimed = false
        /// Whether the reader or the player still covers the window, also
        /// while it is on its way out: nothing else can be shown until then.
        @ObservationIgnored var readerIsUp = false
        @ObservationIgnored var playerIsUp = false
        /// What to show once the one on its way out has gone.
        @ObservationIgnored var playerWaiting = false
        @ObservationIgnored var readingWaiting: Reading?
        public init() {}
    }

    /// The window that links, shortcuts, menu commands and playback act on.
    public private(set) var window = WindowState()

    /// A new window's state: the first window takes the one made at launch.
    public func makeWindow() -> WindowState {
        if !window.claimed {
            window.claimed = true
            return window
        }
        let made = WindowState()
        made.claimed = true
        return made
    }

    /// Call when a window is used, before an action that opens something in it.
    public func focus(_ window: WindowState) {
        if self.window !== window { self.window = window }
    }

    /// A window closed: stop acting on it.
    public func release(_ window: WindowState) {
        if self.window === window { self.window = WindowState() }
    }

    public var reading: Reading? {
        get { window.reading }
        set {
            let changed = newValue?.id != window.reading?.id
            window.readingWaiting = nil
            if newValue != nil, window.playerIsUp {
                window.readingWaiting = newValue
                window.showPlayer = false
            } else if newValue != nil, window.reading == nil, window.readerIsUp {
                // A book is still on its way out. Asked for now, the system would keep
                // that one on the screen, closed as it is, instead of opening this.
                window.playerWaiting = false
                window.readingWaiting = newValue
            } else {
                window.reading = newValue
            }
            if changed {
                incomingProgress = nil
                jumpOffers.forgetHeld()
            }
        }
    }
    public var showPlayer: Bool {
        get { window.showPlayer }
        set {
            window.playerWaiting = false
            // The book is put away first, then the player comes up.
            if newValue, window.readerIsUp {
                window.readingWaiting = nil
                window.playerWaiting = true
                if window.reading != nil { reading = nil }
            } else {
                window.showPlayer = newValue
            }
        }
    }

    /// The reader has gone from a window: the player, or another book, comes up if it was asked for.
    func readerClosed(in window: WindowState) {
        window.readerIsUp = false
        if let waiting = window.readingWaiting, !window.playerIsUp {
            window.readingWaiting = nil
            window.reading = waiting
            return
        }
        guard window.playerWaiting else { return }
        window.playerWaiting = false
        window.showPlayer = true
    }

    /// The player has gone from a window: the book comes up if it was asked for.
    func playerClosed(in window: WindowState) {
        window.playerIsUp = false
        guard let waiting = window.readingWaiting else { return }
        window.readingWaiting = nil
        window.reading = waiting
    }
    public var tab: TabID {
        get { window.tab }
        set { window.tab = newValue }
    }
    public var libraryPath: [String] {
        get { window.libraryPath }
        set { window.libraryPath = newValue }
    }
    public var alertMessage: String?
    /// A short message shown over whatever is open (see Switching.swift).
    public internal(set) var notice: String?
    @ObservationIgnored var noticeTask: Task<Void, Never>?
    /// The AI service of the server, if it has one (see Companion.swift).
    public internal(set) var ai = AiAbout.off
    @ObservationIgnored var daysAway: (work: String, days: Int)?

    public let player = AudioPlayer()
    @ObservationIgnored private var sessions: SessionTracker?

    @ObservationIgnored private(set) var files: LibraryFiles?
    @ObservationIgnored public private(set) var db: AppDatabase?
    @ObservationIgnored private(set) var api: APIClient?
    @ObservationIgnored private(set) var covers: CoverStore?
    @ObservationIgnored private var sync: SyncEngine?
    @ObservationIgnored public private(set) var downloads: DownloadManager?
    @ObservationIgnored private let tokens: TokenStore
    @ObservationIgnored private var tasks: [Task<Void, Never>] = []
    @ObservationIgnored private var pushTask: Task<Void, Never>?
    @ObservationIgnored private let defaults = UserDefaults.standard
    @ObservationIgnored private let backgroundDownloads: Bool

    private static let sessionKey = "session"
    private static let lastIdentityKey = "last.identity"

    @ObservationIgnored private let storageRoot: URL?

    /// - Parameter storageRoot: where to keep the database and downloads; nil for the app's usual place.
    public init(tokens: TokenStore = KeychainTokenStore(), backgroundDownloads: Bool = true, storageRoot: URL? = nil) {
        self.tokens = tokens
        self.backgroundDownloads = backgroundDownloads
        self.storageRoot = storageRoot
    }

    // MARK: Start-up

    public func bootstrap() {
        guard phase == .starting else { return }
        do {
            let files: LibraryFiles
            if let storageRoot {
                try FileManager.default.createDirectory(at: storageRoot, withIntermediateDirectories: true)
                files = LibraryFiles(root: storageRoot)
            } else {
                files = try LibraryFiles.standard()
            }
            self.files = files
            db = try AppDatabase(path: files.databasePath)
        } catch {
            phase = .broken("The app could not open its storage. \(error.localizedDescription)")
            return
        }
        if let data = defaults.data(forKey: Self.sessionKey),
           let saved = try? JSONDecoder().decode(Session.self, from: data), tokens.read() != nil {
            start(saved)
        } else {
            phase = .signedOut
        }
    }

    private func start(_ session: Session) {
        guard let db, let files else { return }
        self.session = session
        let api = APIClient(baseURL: session.serverURL, tokens: tokens)
        self.api = api
        recallAi()
        #if os(iOS)
        FontShelf.shared.begin(api)
        #endif
        covers = CoverStore(api: api, folder: files.coversFolder)
        let sync = SyncEngine(api: api, db: db, deviceID: session.deviceID)
        self.sync = sync
        let downloads = DownloadManager(api: api, db: db, files: files, background: backgroundDownloads)
        self.downloads = downloads

        player.assetSource = { [weak self] editionID, track in
            self?.asset(editionID: editionID, track: track) ?? AVURLAsset(url: URL(fileURLWithPath: "/dev/null"))
        }
        sessions = SessionTracker(db: db)
        player.playingSink = { [weak self] editionID in self?.noteActivity(editionID: editionID, kind: "listen") }
        player.progressSink = { [weak self] editionID, locator, percent, finished in
            self?.saveProgress(editionID: editionID, locator: locator, percent: percent, finished: finished)
        }

        tasks.append(Task { [weak self] in
            do {
                for try await snapshot in db.snapshots() {
                    guard let self else { return }
                    self.snapshot = snapshot
                    self.openWhenDownloaded()
                    self.onContinuingChanged?(self.continuing)
                    if let url = self.waitingLink, !snapshot.works.isEmpty {
                        self.waitingLink = nil
                        self.open(url: url)
                    }
                }
            } catch {}
        })
        tasks.append(Task { [weak self] in
            for await event in sync.events {
                self?.handle(event)
            }
        })
        phase = .signedIn
        if !waitingImports.isEmpty {
            let files = waitingImports
            waitingImports = []
            sendCopiedImports(files)
        }
        Task {
            await downloads.reconcile()
            await downloads.retryInterrupted()
            await sync.startLive()
        }
        refresh()
        watchNetwork()
    }

    /// When the connection comes back, send what is waiting and pick up
    /// downloads that stopped, without the user having to ask.
    private func watchNetwork() {
        pathMonitor?.cancel()
        let monitor = NWPathMonitor()
        monitor.pathUpdateHandler = { [weak self] path in
            let offline = path.status != .satisfied
            Task { @MainActor in
                guard let self, self.pathMonitor === monitor else { return }
                let wasOffline = self.isOffline
                self.isOffline = offline
                if wasOffline, !offline {
                    self.refresh()
                    Task { await self.downloads?.retryInterrupted() }
                }
            }
        }
        monitor.start(queue: .global(qos: .utility))
        pathMonitor = monitor
    }

    private func stop() {
        pathMonitor?.cancel()
        pathMonitor = nil
        player.close()
        sessions?.flush()
        sessions = nil
        tasks.forEach { $0.cancel() }
        tasks = []
        pushTask?.cancel()
        let sync = self.sync
        Task { await sync?.stopLive() }
        self.sync = nil
        #if os(iOS)
        FontShelf.shared.end()
        #endif
        downloads = nil
        api = nil
        covers = nil
        reading = nil
        showPlayer = false
        libraryPath = []
        window.homePath = []
        window.downloadsPath = []
        tab = .home
    }

    // MARK: Signing in and out

    /// Finds the server behind what the user typed.
    ///
    /// The HTTPS and plain HTTP forms are tried at the same time, each with a
    /// short time limit: asking a plain HTTP server for HTTPS can hang until
    /// the limit, and one after the other that looked like loading for ever.
    public func findServer(_ typed: String) async throws -> (URL, ServerInfo) {
        let candidates = APIClient.candidateURLs(for: typed)
        guard !candidates.isEmpty else { throw APIError.unreachable("That does not look like a server address.") }
        let session = APIClient.makeSession(timeout: 8)
        defer { session.finishTasksAndInvalidate() }
        return try await withThrowingTaskGroup(of: Result<(URL, ServerInfo), Error>.self) { group in
            for url in candidates {
                group.addTask {
                    do {
                        let info = try await APIClient(baseURL: url, tokens: InMemoryTokenStore(), session: session).info()
                        guard info.apiVersion == 1 else {
                            throw APIError.unexpected("This app needs a server with API version 1; this one has version \(info.apiVersion).")
                        }
                        return .success((url, info))
                    } catch {
                        return .failure(error)
                    }
                }
            }
            var failures: [Error] = []
            for try await result in group {
                switch result {
                case .success(let found):
                    group.cancelAll()
                    return found
                case .failure(let error):
                    failures.append(error)
                }
            }
            // A wrong version is more use to the reader than "can't reach".
            if let wrongVersion = failures.first(where: { if case APIError.unexpected = $0 { return true } else { return false } }) {
                throw wrongVersion
            }
            throw APIError.unreachable("Nothing answered at \(typed.trimmingCharacters(in: .whitespacesAndNewlines)). Check the address and port, that this device is on the same network as the server, and that Burrow is allowed under Settings, Privacy & Security, Local Network.")
        }
    }

    /// Signs in (pass nil for both to try the proxy sign-in) and opens the library.
    public func signIn(server: URL, username: String?, password: String?) async throws {
        let client = APIClient(baseURL: server, tokens: InMemoryTokenStore())
        let login = try await client.login(username: username, password: password,
                                           deviceName: ThisDevice.name, platform: ThisDevice.platform)
        // A different account or server must not inherit the previous one's library and positions.
        let identity = "\(server.absoluteString)|\(login.user.id)"
        if defaults.string(forKey: Self.lastIdentityKey) != identity {
            eraseLocalData()
        }
        defaults.set(identity, forKey: Self.lastIdentityKey)
        tokens.write(login.token)
        let session = Session(serverURL: server, user: login.user, deviceID: login.deviceID)
        defaults.set(try? JSONEncoder().encode(session), forKey: Self.sessionKey)
        start(session)
    }

    public func createAdministrator(server: URL, username: String, password: String, displayName: String?) async throws {
        try await APIClient(baseURL: server, tokens: InMemoryTokenStore())
            .setup(username: username, password: password, displayName: displayName)
        try await signIn(server: server, username: username, password: password)
    }

    /// Signs this device out and removes everything it downloaded.
    public func signOut() async {
        let api = self.api
        stop()
        try? await api?.logout()
        tokens.write(nil)
        defaults.removeObject(forKey: Self.sessionKey)
        defaults.removeObject(forKey: Self.lastIdentityKey)
        eraseLocalData()
        session = nil
        snapshot = .init()
        phase = .signedOut
    }

    /// The server refused the token (signed out from another device, or the
    /// password changed). Keep the downloads; ask to sign in again.
    private func sessionExpired() {
        guard phase == .signedIn else { return }
        stop()
        tokens.write(nil)
        defaults.removeObject(forKey: Self.sessionKey)
        phase = .signedOut
    }

    private func eraseLocalData() {
        forgetAi()
        #if os(iOS)
        FontShelf.shared.forget()
        #endif
        try? db?.eraseAll()
        if let files {
            try? FileManager.default.removeItem(at: files.downloadsFolder)
            try? FileManager.default.removeItem(at: files.coversFolder)
            try? FileManager.default.removeItem(at: files.notesFolder)
        }
    }

    // MARK: Library and sync

    /// Syncs positions and refetches the library list. Safe to call often.
    public func refresh() {
        Task { await refreshNow() }
    }

    public func refreshNow() async {
        guard let sync else { return }
        isSyncing = true
        async let library: Void = refreshLibrary()
        await sync.syncNow()
        await library
        isSyncing = false
    }

    func refreshLibrary() async {
        guard let api, let db else { return }
        // Asked for while one is under way: that one may already be out of date.
        guard !isRefreshingLibrary else { refreshLibraryAgain = true; return }
        isRefreshingLibrary = true
        defer {
            isRefreshingLibrary = false
            if refreshLibraryAgain {
                refreshLibraryAgain = false
                Task { await refreshLibrary() }
            }
        }
        do {
            let response = try await api.works()
            let previous = (try? db.int(.libraryVersion)) ?? 0
            try db.replaceWorks(response.works, libraryVersion: response.libraryVersion)
            if previous != 0, previous != response.libraryVersion { covers?.forgetAll() }
        } catch let error as APIError where error.isUnauthorized {
            sessionExpired()
        } catch {
            // Offline: the stored list stays. With nothing stored yet there is
            // an empty screen to fill, so ask again shortly.
            if snapshot.works.isEmpty, !isOffline, phase == .signedIn {
                try? await Task.sleep(for: .seconds(4))
                if self.api === api { refreshLibraryAgain = true }
            }
        }
        await loadSuggestions()
        await refreshAi()
        await FontShelf.shared.refresh()
    }
    @ObservationIgnored private var refreshLibraryAgain = false

    private func handle(_ event: SyncEngine.Event) {
        switch event {
        case .remoteProgress(let row):
            // Only a book that is open right now needs a decision; anything
            // else simply opens at the new place next time.
            if player.book?.edition.id == row.editionID, let position = AudioLocator.positionMs(row.locator) {
                guard abs(position - player.positionMs) > 15_000 else { break }
                if player.isPlaying || player.isWaiting {
                    offerJump(row)
                } else {
                    // Paused here, played on elsewhere: follow quietly.
                    player.seekWithoutSaving(to: position)
                }
            } else if reading?.edition.id == row.editionID {
                offerJump(row)
            }
        case .libraryChanged:
            Task { await refreshLibrary() }
        case .unauthorized:
            sessionExpired()
        case .finished(let error):
            syncError = error
        }
    }

    /// Asks about a move by another device, unless the reader said no to that
    /// device a short while ago or is not looking. An offer already up simply
    /// goes to the newest place.
    private func offerJump(_ row: ProgressRow) {
        if jumpOffers.offer(row, active: inSight) == .ask { incomingProgress = row }
    }

    public func clearIncomingProgress() {
        incomingProgress = nil
    }

    /// "Stay here": that device is not asked about again for a quarter of an hour.
    public func declineIncomingProgress() {
        jumpOffers.decline(device: incomingProgress?.deviceID)
        incomingProgress = nil
    }

    /// The app came into or went out of sight.
    public func setInSight(_ value: Bool) {
        inSight = value
        guard value, let row = jumpOffers.takeHeld() else { return }
        let open = reading?.edition.id == row.editionID || player.book?.edition.id == row.editionID
        if open { incomingProgress = row }
    }

    /// Stores the user's place and sends it to the server shortly after.
    // MARK: Shelf and rating

    /// Where a book stands: what the user said, moved on by what they have read.
    public func shelf(of work: Work) -> Shelf? {
        Shelf.of(state: snapshot.states[work.id], positions: work.editions.compactMap { snapshot.progress[$0.id] })
    }

    public func rating(of work: Work) -> Double? { snapshot.states[work.id]?.rating }

    /// Puts a book on a shelf by hand (nil takes the user's word back and lets reading decide).
    public func setShelf(_ shelf: Shelf?, for work: Work) {
        var row = currentState(work)
        row.status = shelf?.rawValue
        row.finishedAt = shelf == .finished ? (row.finishedAt ?? Date().millis) : nil
        saveState(row)
    }

    /// Half stars from 0.5 to 5; nil removes the rating.
    public func setRating(_ rating: Double?, for work: Work) {
        var row = currentState(work)
        row.rating = rating.map { min(5, max(0.5, ($0 * 2).rounded() / 2)) }
        saveState(row)
    }

    /// Straight from the database: the snapshot lags a change made a moment ago.
    private func currentState(_ work: Work) -> StateRow {
        (try? db?.state(workID: work.id)) ?? snapshot.states[work.id] ?? StateRow(workID: work.id, updatedAt: 0)
    }

    private func saveState(_ row: StateRow) {
        guard let db else { return }
        var row = row
        row.updatedAt = Date().millis
        try? db.saveLocalState(row)
        schedulePush()
    }

    #if DEBUG
    /// Lets the self-test open the stats screen.
    public var debugShowStats = false
    /// The page about the AI service, over everything.
    public var debugShowAi = false
    /// Typed into the library's search, to look inside the books.
    public var debugSearch: String?
    #endif

    /// A sign that the user is reading or listening right now.
    public func noteActivity(editionID: String, kind: String) {
        if sessions?.activity(editionID: editionID, kind: kind) == true { schedulePush() }
    }

    /// A page that was read at a steady pace, for words a minute.
    func pageRead(chars: Int, ms: Double) { sessions?.pageRead(chars: chars, ms: ms) }

    /// The time between two days of reading and listening, from the server.
    public func stats(days: Int) async -> ReadingStats? {
        guard let api else { return nil }
        if sessions?.flush() == true { await sync?.syncNow() }
        let now = Date()
        let from = Calendar.current.date(byAdding: .day, value: -(days - 1), to: now) ?? now
        let today = SessionTracker.dayText(now)
        return try? await api.stats(from: SessionTracker.dayText(from), to: today, today: today)
    }

    /// False when the server could not be told.
    public func setGoals(minutesADay: Int?, booksAYear: Int?) async -> Bool {
        guard let api else { return false }
        return (try? await api.setGoals(minutesADay: minutesADay, booksAYear: booksAYear)) != nil
    }

    public func saveProgress(editionID: String, locator: JSON, percent: Double, finished: Bool) {
        // A saved place in a book is a page turn: the reader is reading.
        // While the audiobook reads it out, that time is already counted as listening.
        if reading?.edition.id == editionID, !isReadingAlong { noteActivity(editionID: editionID, kind: "read") }
        guard let db, let session else { return }
        _ = try? db.recordLocalProgress(editionID: editionID, locator: locator, percent: percent,
                                        finished: finished, deviceID: session.deviceID)
        schedulePush()
    }

    /// Creates, changes or (with `deleted` set) removes a bookmark, highlight
    /// or note, and sends it to the server shortly after.
    @discardableResult
    public func saveAnnotation(_ annotation: AnnotationRow) -> AnnotationRow? {
        guard let db, let session else { return nil }
        let saved = try? db.saveLocalAnnotation(annotation, deviceID: session.deviceID)
        schedulePush()
        return saved
    }

    /// Everything marked in every book, straight from this device's copy (so it works offline).
    public func allAnnotations() -> [AnnotationRow] {
        (try? db?.allAnnotations()) ?? []
    }

    /// A mark to go to once its book has opened (set by the all-highlights screen).
    @ObservationIgnored private var pendingMark: AnnotationRow?

    /// Opens the book a mark belongs to, at the mark.
    public func open(mark: AnnotationRow) {
        for work in snapshot.works {
            if let edition = work.editions.first(where: { $0.id == mark.editionID }) {
                if edition.kind == .audio {
                    // A moment kept while listening: play from it.
                    listen(work, edition, autoplay: false, startAt: AudioLocator.positionMs(mark.locator))
                    return
                }
                pendingMark = mark
                openBook(work, edition)
                return
            }
        }
        alertMessage = "That book is no longer in the library."
    }

    func takePendingMark(editionID: String) -> AnnotationRow? {
        guard let mark = pendingMark, mark.editionID == editionID else { return nil }
        pendingMark = nil
        return mark
    }

    @ObservationIgnored private var pendingFind: (editionID: String, place: InsideResults.Place)?

    /// Opens a book at words that were found in it.
    func open(_ place: InsideResults.Place, in found: InsideResults.Book) {
        guard let work = snapshot.works.first(where: { $0.editions.contains { $0.id == found.editionID } }),
              let edition = work.editions.first(where: { $0.id == found.editionID }) else {
            alertMessage = "That book is no longer in the library."
            return
        }
        pendingFind = (edition.id, place)
        openBook(work, edition)
    }

    func takePendingFind(editionID: String) -> InsideResults.Place? {
        guard let find = pendingFind, find.editionID == editionID else { return nil }
        pendingFind = nil
        return find.place
    }

    func searchInside(_ words: String, workID: String? = nil) async throws -> InsideResults {
        guard let api else { throw APIError.notSignedIn }
        return try await api.searchInside(words, workID: workID)
    }

    /// Bookmarks the moment the audiobook is at. Returns false if there is
    /// already a bookmark within a few seconds of it.
    @discardableResult
    public func bookmarkPlayerMoment() -> Bool {
        guard let db, let book = player.book else { return false }
        let position = player.positionMs
        let existing = (try? db.annotations(editionID: book.edition.id)) ?? []
        let taken = existing.contains {
            $0.kind == AnnotationRow.bookmark && abs((AudioLocator.positionMs($0.locator) ?? -10_000) - position) < 3000
        }
        guard !taken else { return false }
        let now = Date().millis
        return saveAnnotation(AnnotationRow(editionID: book.edition.id, kind: AnnotationRow.bookmark,
                                            locator: AudioLocator.naming(player.locator(at: position), chapter: player.currentChapter?.title),
                                            createdAt: now, updatedAt: now)) != nil
    }

    /// Stores the drawing on one PDF page (nil wipes it) and sends it shortly after.
    public func saveInk(editionID: String, page: Int, drawing: Data?, preview: Data? = nil) {
        guard let db else { return }
        _ = try? db.saveLocalInk(editionID: editionID, page: page, data: drawing, preview: preview)
        schedulePush()
    }

    // MARK: Collections

    @discardableResult
    public func saveCollection(_ collection: CollectionRow) -> CollectionRow? {
        guard let db, let session else { return nil }
        let saved = try? db.saveLocalCollection(collection, deviceID: session.deviceID)
        schedulePush()
        return saved
    }

    @discardableResult
    public func createCollection(named name: String, containing workID: String? = nil) -> CollectionRow? {
        let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty else { return nil }
        let now = Date().millis
        return saveCollection(CollectionRow(name: name, workIDs: workID.map { [$0] } ?? [], createdAt: now, updatedAt: now))
    }

    /// Puts a book on a shelf, or takes it off if it is already there.
    public func toggle(workID: String, in collection: CollectionRow) {
        var changed = collection
        if let index = changed.workIDs.firstIndex(of: workID) {
            changed.workIDs.remove(at: index)
        } else {
            changed.workIDs.append(workID)
        }
        saveCollection(changed)
    }

    public func rename(_ collection: CollectionRow, to name: String) {
        let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, name != collection.name else { return }
        var changed = collection
        changed.name = name
        saveCollection(changed)
    }

    public func delete(_ collection: CollectionRow) {
        var gone = collection
        gone.deleted = true
        saveCollection(gone)
    }

    func schedulePush() {
        pushTask?.cancel()
        pushTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 3_000_000_000)
            guard !Task.isCancelled else { return }
            await self?.sync?.syncNow()
        }
    }

    /// Sends anything waiting straight away (the app is going to the background).
    public func flush() {
        sessions?.flush()
        pushTask?.cancel()
        let sync = self.sync
        Task { await sync?.syncNow() }
    }

    // MARK: Editions

    public func progress(_ edition: Edition) -> ProgressRow? {
        snapshot.progress[edition.id]
    }

    public func download(_ edition: Edition) -> DownloadSummary? {
        snapshot.downloads[edition.id]
    }

    /// The edition with its tracks and chapters: from the server when it can
    /// be reached, otherwise the copy saved earlier.
    public func detail(for edition: Edition) async -> Edition? {
        guard let api, let db else { return nil }
        if let fresh = try? await api.edition(id: edition.id) {
            try? db.saveEditionDetail(fresh)
            return fresh
        }
        return try? db.editionDetail(id: edition.id)
    }

    public func startDownload(_ edition: Edition) {
        guard edition.isUsable else {
            alertMessage = Self.unusable(edition)
            return
        }
        Task {
            guard let downloads, let detail = await detail(for: edition) else {
                alertMessage = "Can't reach the server to download this."
                if isOpening(edition) { opening = nil }
                return
            }
            do {
                try await downloads.start(detail)
                fetchNotesQuietly(edition)
            } catch {
                alertMessage = error.localizedDescription
                if isOpening(edition) { opening = nil }
            }
        }
    }

    public func removeDownload(_ edition: Edition) {
        if player.book?.edition.id == edition.id { player.pause() }
        Task { try? await downloads?.remove(editionID: edition.id) }
    }

    public func removeAllDownloads() {
        player.pause()
        let ids = Array(snapshot.downloads.keys)
        Task { for id in ids { try? await downloads?.remove(editionID: id) } }
    }

    public var downloadedBytes: Int64 {
        snapshot.downloads.values.reduce(0) { $0 + $1.bytesDone }
    }

    // MARK: Reading

    static func unusable(_ edition: Edition) -> String {
        edition.locked == true
            ? "This book is copy-protected (DRM) by the shop that sold it, so only that shop's own app can open it."
            : "The server can't read this file. It may be damaged; replace it on the server and it will appear here again."
    }

    public func openBook(_ work: Work, _ edition: Edition) {
        guard let file = downloads?.localFile(editionID: edition.id) else {
            // A book is read from its own copy on this device, so fetch it
            // first and open it the moment it has arrived.
            guard edition.isUsable else { alertMessage = Self.unusable(edition); return }
            opening = (work, edition)
            if download(edition)?.isActive != true { startDownload(edition) }
            return
        }
        opening = nil
        noteDaysAway(work)
        reading = Reading(work: work, edition: edition, file: file)
        checkAlignment(for: edition)
        warmPair(for: edition)
    }

    /// The book asked for before it was on this device; it opens once fetched.
    public private(set) var opening: (work: Work, edition: Edition)?

    public func isOpening(_ edition: Edition) -> Bool { opening?.edition.id == edition.id }

    private func openWhenDownloaded() {
        guard let waiting = opening else { return }
        let state = snapshot.downloads[waiting.edition.id]
        if state?.isComplete == true, downloads?.localFile(editionID: waiting.edition.id) != nil {
            opening = nil
            if reading == nil { openBook(waiting.work, waiting.edition) }
        } else if state?.hasFailed == true {
            opening = nil
        }
    }

    // MARK: Devices

    /// The account's signed-in devices, newest use first; nil until asked for.
    public private(set) var devices: [Device]?

    public func loadDevices() async {
        guard let api else { return }
        if let found = try? await api.devices() {
            devices = found.sorted { ($0.current ? 1 : 0, $0.lastSeenAt ?? 0) > ($1.current ? 1 : 0, $1.lastSeenAt ?? 0) }
        }
    }

    /// Signs another device out. Its downloads stay on it; it has to sign in again.
    public func signOutDevice(_ device: Device) async {
        guard let api, !device.current else { return }
        do {
            try await api.removeDevice(id: device.id)
            devices?.removeAll { $0.id == device.id }
        } catch {
            alertMessage = "That device could not be signed out. Check the connection and try again."
        }
    }

    // MARK: Listening

    private func asset(editionID: String, track: Int) -> AVURLAsset? {
        guard let api, let downloads else { return nil }
        if let local = downloads.localFile(editionID: editionID, part: track)
            ?? downloads.localFile(editionID: editionID, part: DownloadPart.wholeFile) {
            return AVURLAsset(url: local)
        }
        let request = api.trackRequest(editionID: editionID, index: track)
        var options: [String: Any] = ["AVURLAssetHTTPHeaderFieldsKey": api.authorizationHeader]
        // The address has no file extension, and some formats (FLAC) are not
        // recognised from the stream alone, so say what the server said it is.
        if let mime = player.tracks.first(where: { $0.index == track })?.mime { options[AVURLAssetOverrideMIMETypeKey] = mime }
        return AVURLAsset(url: request.url!, options: options)
    }

    /// Opens the player on an audiobook, continuing from the saved position.
    /// - Parameter show: false to play on over the open book.
    public func listen(_ work: Work, _ edition: Edition, autoplay: Bool = true, startAt: Int64? = nil, show: Bool = true) {
        if player.book?.edition.id == edition.id {
            if show { showPlayer = true }
            if let startAt { player.seek(to: startAt) }
            if autoplay, !player.isPlaying { player.play() }
            return
        }
        guard edition.isUsable else {
            alertMessage = Self.unusable(edition)
            return
        }
        noteDaysAway(work)
        checkAlignment(for: edition)
        warmPair(for: edition)
        Task {
            guard let detail = await readyDetail(for: edition) else {
                alertMessage = "This audiobook has not been downloaded, and the server can't be reached."
                return
            }
            // Just signed in: the place kept on the server comes first, or starting
            // from the beginning here would overwrite it.
            if startAt == nil, snapshot.lastSyncAt == 0 { await sync?.syncNow() }
            let saved = (try? db?.progress(editionID: edition.id)) ?? snapshot.progress[edition.id]
            var start = saved.flatMap { AudioLocator.positionMs($0.locator) } ?? 0
            if start == 0, let saved, let duration = detail.durationMs {
                start = Int64(saved.percent * Double(duration))
            }
            player.load(.init(work: work, edition: detail), at: startAt ?? (saved?.finished == true ? 0 : start), autoplay: autoplay,
                        leftAt: startAt == nil ? saved.map { Date(timeIntervalSince1970: Double($0.updatedAt) / 1000) } : nil)
            if show { showPlayer = true }
            if let data = await covers?.data(workID: work.id, thumb: false) {
                player.setArtwork(imageData: data)
            }
        }
    }

    // MARK: Switching between reading and listening

    // The switch itself is in Switching.swift.

    /// Edition id to the id of the edition it is lined up with (both ways).
    public private(set) var alignedWith: [String: String] = [:]
    @ObservationIgnored private(set) var alignmentChecked: Set<String> = []
    /// True while the place in the other form is being found.
    public internal(set) var isSwitching = false
    /// How the titles used since the app started line up, by book and audiobook.
    @ObservationIgnored var pairs: [String: ReadListenPair] = [:]
    @ObservationIgnored /// The minutes asked about with "What did I miss?", for the book about to open.
    @ObservationIgnored var startMissed: [String: Missed] = [:]
    /// Books and audiobooks the server takes for one, for administrators to confirm.
    public internal(set) var suggestions: [PairSuggestion] = []
    @ObservationIgnored var startPlaces: [String: BookPlace] = [:]

    /// Asks the server once whether this edition can be switched with another.
    public func checkAlignment(for edition: Edition) {
        // A current server says so in the library list; nothing to ask.
        guard edition.alignedWith == nil else { return }
        guard let api, !alignmentChecked.contains(edition.id) else { return }
        alignmentChecked.insert(edition.id)
        Task {
            guard let maps = try? await api.alignments(editionID: edition.id) else {
                alignmentChecked.remove(edition.id) // offline: ask again next time
                return
            }
            for map in maps where map.format == AlignmentMap.format {
                alignedWith[map.ebookEditionID] = map.audioEditionID
                alignedWith[map.audioEditionID] = map.ebookEditionID
                alignmentChecked.formUnion([map.ebookEditionID, map.audioEditionID])
            }
            warmPair(for: edition)
        }
    }

    // MARK: Carrying on, from outside the app's own screens

    /// Starts the app's services if a shortcut woke it, and waits briefly for
    /// the library. False when nobody is signed in.
    public func readyForIntents() async -> Bool {
        bootstrap()
        guard phase == .signedIn else { return false }
        for _ in 0..<30 where snapshot.works.isEmpty {
            try? await Task.sleep(nanoseconds: 100_000_000)
        }
        return true
    }

    public struct ContinueItem: Sendable {
        public let work: Work
        public let edition: Edition
        public let progress: ProgressRow
        public var isAudio: Bool { edition.kind == .audio }
    }

    /// Started and not finished, most recent first.
    /// The newest arrivals in the library that have not been started.
    public var recentlyAdded: [Work] {
        func added(_ work: Work) -> Millis { work.editions.compactMap(\.addedAt).max() ?? work.createdAt ?? 0 }
        return Array(snapshot.works.filter { shelf(of: $0) == nil || shelf(of: $0) == .want }
            .sorted { added($0) > added($1) }.prefix(20))
    }

    /// The next book of each series the user has finished a book of.
    public var nextInSeries: [Work] {
        SeriesOrder.next(in: snapshot.works) { shelf(of: $0) }
    }

    /// Books the user has said they want to read, the latest wish first.
    public var wanted: [Work] {
        snapshot.works.filter { shelf(of: $0) == .want }
            .sorted { (snapshot.states[$0.id]?.updatedAt ?? 0) > (snapshot.states[$1.id]?.updatedAt ?? 0) }
    }

    public var continuing: [ContinueItem] {
        var out: [ContinueItem] = []
        for work in snapshot.works {
            // A book given up, or marked finished by hand, is not waiting to be continued.
            guard shelf(of: work) != .dropped, shelf(of: work) != .finished || snapshot.states[work.id]?.status != "finished" else { continue }
            // The files of a book share one place, and so do its audio versions.
            for editions in [work.editions.filter { $0.kind != .audio }, work.editions.filter { $0.kind == .audio }] {
                if let last = Shelf.newest(editions, snapshot.progress), !last.row.finished, last.row.percent > 0.001 {
                    out.append(ContinueItem(work: work, edition: last.edition, progress: last.row))
                }
            }
        }
        return Array(out.sorted { $0.progress.updatedAt > $1.progress.updatedAt }.prefix(12))
    }

    /// Told whenever the list above may have changed (the widgets listen).
    @ObservationIgnored public var onContinuingChanged: (([ContinueItem]) -> Void)?
    /// A link that arrived before the library had loaded.
    @ObservationIgnored private var waitingLink: URL?

    public func coverData(workID: String, thumb: Bool = true) async -> Data? {
        await covers?.data(workID: workID, thumb: thumb)
    }

    /// Carries on with the most recent audiobook (`audio` true), book (false) or either (nil).
    @discardableResult
    public func resume(audio: Bool? = nil, autoplay: Bool = true) -> ContinueItem? {
        guard let item = continuing.first(where: { audio == nil || $0.isAudio == audio }) else { return nil }
        open(item.work, item.edition, autoplay: autoplay)
        return item
    }

    private func open(_ work: Work, _ edition: Edition, autoplay: Bool = true) {
        if edition.kind == .audio {
            listen(work, edition, autoplay: autoplay)
        } else {
            showPlayer = false
            openBook(work, edition)
        }
    }

    /// Links from widgets, Shortcuts and other windows:
    /// `books://open/<edition id>`, `books://work/<work id>`,
    /// `books://continue`, `books://continue/audio`, `books://continue/book`, `books://library`.
    @discardableResult
    public func open(url: URL) -> Bool {
        // A book or audiobook file sent to the app from Files or a share sheet.
        if Self.isImportableFile(url) {
            importFiles([url])
            return true
        }
        guard url.scheme == "books", let action = url.host else { return false }
        if phase == .starting || (phase == .signedIn && snapshot.works.isEmpty) {
            waitingLink = url
            return true
        }
        guard phase == .signedIn else { return false }
        let argument = url.pathComponents.dropFirst().first
        switch action {
        case "open":
            for work in snapshot.works {
                if let edition = work.editions.first(where: { $0.id == argument }) {
                    open(work, edition)
                    return true
                }
            }
            return false
        case "work":
            guard let id = argument, work(id: id) != nil else { return false }
            reading = nil
            showPlayer = false
            tab = .library
            libraryPath = [id]
            return true
        case "continue":
            return resume(audio: argument == "audio" ? true : (argument == "book" ? false : nil)) != nil
        case "library":
            reading = nil
            showPlayer = false
            tab = .library
            libraryPath = []
            return true
        default:
            return false
        }
    }

    public func work(id: String) -> Work? {
        snapshot.works.first { $0.id == id }
    }
}
