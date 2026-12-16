import Foundation

/// Offline-first sync: every change is already in the local database and
/// marked as waiting; this pushes what is waiting, then pulls everything that
/// changed on the server since the last sequence number seen.
public actor SyncEngine {
    public enum Event: Sendable {
        /// A newer position for this edition arrived from another device.
        case remoteProgress(ProgressRow)
        /// The server's library index changed: refetch the list of works.
        case libraryChanged
        /// The token was refused: the user has to sign in again.
        case unauthorized
        /// A sync finished; `error` is nil when it worked.
        case finished(error: String?)
    }

    private let api: APIClient
    private let db: AppDatabase
    private let deviceID: String

    public nonisolated let events: AsyncStream<Event>
    private let emit: AsyncStream<Event>.Continuation

    private var running = false
    private var runAgain = false
    private var liveTask: Task<Void, Never>?
    /// The server refused rows because this device's clock is over a day ahead.
    private var clockAhead = false
    public static let clockAheadMessage = "This device's date looks wrong. It is more than a day ahead of the server's, so your place and highlights from here are waiting. They will be sent once the date is right."

    private let now: @Sendable () -> Date

    /// - Parameter now: this device's clock; tests set it wrong on purpose.
    public init(api: APIClient, db: AppDatabase, deviceID: String, now: @escaping @Sendable () -> Date = { Date() }) {
        self.api = api
        self.db = db
        self.deviceID = deviceID
        self.now = now
        (events, emit) = AsyncStream.makeStream(of: Event.self, bufferingPolicy: .bufferingNewest(100))
    }

    /// Pushes then pulls. Calls made while one is running are folded into
    /// one more run afterwards, so nothing queued meanwhile is left behind.
    public func syncNow() async {
        if running {
            runAgain = true
            return
        }
        running = true
        defer { running = false }
        repeat {
            runAgain = false
            do {
                try await pushWaiting()
                // After a restore, everything held here is offered once the pull has been merged.
                if try await pullAll() { runAgain = true }
                emit.yield(.finished(error: clockAhead ? Self.clockAheadMessage : nil))
            } catch is CancellationError {
                return
            } catch let error as APIError {
                if error.isUnauthorized { emit.yield(.unauthorized) }
                emit.yield(.finished(error: error.isOffline ? "Offline" : error.localizedDescription))
                return
            } catch {
                emit.yield(.finished(error: error.localizedDescription))
                return
            }
        } while runAgain
    }

    private func pushWaiting() async throws {
        try db.redateWaiting(now: now())
        clockAhead = false
        func misdated<Row>(_ result: PushResult<Row>?) -> Bool {
            result?.status == .rejected && result?.reason == "clock_too_far_ahead"
        }
        while true {
            let waiting = try db.dirtyProgress(limit: 500)
            let notes = try db.dirtyAnnotations(limit: 500)
            let shelves = try db.dirtyCollections(limit: 500)
            // Drawings can be large, so only a few travel per request.
            let drawings = try db.dirtyInk(limit: 8)
            let sessions = try db.dirtySessions(limit: 200)
            let states = try db.dirtyStates(limit: 500)
            if waiting.isEmpty, notes.isEmpty, shelves.isEmpty, drawings.isEmpty, sessions.isEmpty, states.isEmpty { return }
            let response = try await api.push(progress: waiting, annotations: notes, collections: shelves, ink: drawings,
                                              sessions: sessions, states: states)
            let stateVerdicts = Dictionary((response.states ?? []).map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
            // A row refused for its date stays in the queue: it goes once the clock is right.
            var refused = false
            for row in states {
                if misdated(stateVerdicts[row.workID]) { refused = true; continue }
                try db.settlePushedState(sent: row, current: stateVerdicts[row.workID]?.current)
            }
            // Sent is settled, whatever the verdict: the same session is saved again as it grows.
            for row in sessions { try db.settlePushedSession(sent: row) }
            let sent = Dictionary(waiting.map { ($0.editionID, $0) }, uniquingKeysWith: { a, _ in a })
            for result in response.progress {
                guard let row = sent[result.id] else { continue }
                if misdated(result) { refused = true; continue }
                let replaced = try db.settlePushedProgress(sent: row, status: result.status, current: result.current)
                if replaced, let current = result.current, current.deviceID != deviceID {
                    emit.yield(.remoteProgress(current))
                }
            }
            // A row the server did not mention would otherwise be sent forever.
            let answered = Set(response.progress.map(\.id))
            for row in waiting where !answered.contains(row.editionID) {
                try db.settlePushedProgress(sent: row, status: .rejected, current: nil)
            }
            // Whatever the verdict, an annotation leaves the queue: retrying
            // would not change the answer.
            let judged = Dictionary(response.annotations.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
            for row in notes {
                if misdated(judged[row.id]) { refused = true; continue }
                try db.settlePushedAnnotation(sent: row, current: judged[row.id]?.current)
            }
            let shelfVerdicts = Dictionary((response.collections ?? []).map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
            for row in shelves {
                if misdated(shelfVerdicts[row.id]) { refused = true; continue }
                try db.settlePushedCollection(sent: row, current: shelfVerdicts[row.id]?.current)
            }
            let inkVerdicts = Dictionary((response.ink ?? []).map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
            for upload in drawings {
                if misdated(inkVerdicts[upload.row.key]) { refused = true; continue }
                try db.settlePushedInk(sent: upload.row, current: inkVerdicts[upload.row.key]?.current)
            }
            if refused {
                // The same rows would be offered again at once: wait for the next sync.
                clockAhead = true
                return
            }
            if waiting.count < 500, notes.count < 500, shelves.count < 500, drawings.count < 8, sessions.count < 200, states.count < 500 { return }
        }
    }

    /// Returns true if the server turned out to have been restored from a
    /// backup, in which case every row held here is now waiting to be sent.
    private func pullAll() async throws -> Bool {
        var restored = false
        while true {
            let since = try db.int(.syncSeq)
            let page = try await api.pull(since: since)
            // See "After a restore" in docs/api.md.
            let known = try db.string(.syncHistory)
            let renewed = page.history != nil && known != nil && page.history != known
            if since > 0, renewed || page.seq < since {
                try db.startAgainAfterRestore(history: page.history)
                restored = true
                continue
            }
            let applied = try db.applyPulled(progress: page.progress, annotations: page.annotations,
                                             collections: page.collections ?? [], ink: page.ink ?? [],
                                             states: page.states ?? [], seq: page.seq, history: page.history)
            for row in applied where row.deviceID != deviceID {
                emit.yield(.remoteProgress(row))
            }
            if try db.int(.libraryVersion) != page.libraryVersion {
                emit.yield(.libraryChanged)
            }
            if !page.hasMore { break }
        }
        try await fetchInk()
        return restored
    }

    /// Downloads drawings the server said have changed.
    private func fetchInk() async throws {
        var waiting = try db.inkNeedingFetch()
        // One call per book where the server can do that; page by page otherwise.
        for (editionID, rows) in Dictionary(grouping: waiting, by: \.editionID) where rows.count > 1 {
            guard let batch = try? await api.ink(editionID: editionID, pages: rows.map(\.page)) else { continue }
            for page in batch.pages {
                guard let row = rows.first(where: { $0.page == page.page }),
                      let data = page.data.flatMap({ Data(base64Encoded: $0) }) else { continue }
                // Only if it is the version the pull told us about; a newer one comes with the next pull.
                guard page.updatedAt == nil || page.updatedAt == row.updatedAt else { continue }
                try db.storeFetchedInk(row, data: data)
                waiting.removeAll { $0.editionID == editionID && $0.page == page.page }
            }
        }
        for row in waiting {
            do {
                try db.storeFetchedInk(row, data: try await api.ink(editionID: row.editionID, page: row.page))
            } catch let error as APIError where !error.isOffline && !error.isUnauthorized {
                // Gone or unreadable on the server: stop asking.
                try db.storeFetchedInk(row, data: nil)
            }
        }
    }

    // MARK: Live nudges

    /// Listens on the WebSocket while the app is open. The socket only says
    /// "pull now"; a pull also happens after every reconnect in case a
    /// message was missed.
    public func startLive() {
        guard liveTask == nil else { return }
        liveTask = Task { [weak self] in
            var delay: UInt64 = 2
            var firstConnection = true
            while !Task.isCancelled {
                guard let self else { return }
                let connected = await self.listenOnce(pullOnConnect: !firstConnection)
                firstConnection = false
                delay = connected ? 2 : min(delay * 2, 60)
                try? await Task.sleep(nanoseconds: delay * 1_000_000_000)
            }
        }
    }

    public func stopLive() {
        liveTask?.cancel()
        liveTask = nil
    }

    /// Returns true if the socket connected before it failed or closed.
    private func listenOnce(pullOnConnect: Bool) async -> Bool {
        let socket = api.liveSocket()
        socket.resume()
        defer { socket.cancel(with: .goingAway, reason: nil) }
        var connected = false
        do {
            while !Task.isCancelled {
                let message = try await socket.receive()
                if !connected {
                    connected = true
                    if pullOnConnect { await syncNow() }
                }
                let data: Data
                switch message {
                case .string(let text): data = Data(text.utf8)
                case .data(let d): data = d
                @unknown default: continue
                }
                guard let live = try? JSONDecoder().decode(LiveMessage.self, from: data) else { continue }
                switch live.type {
                case "hello":
                    let mine = (try? db.int(.syncSeq)) ?? 0
                    let known = try? db.string(.syncHistory)
                    let renewed = live.history != nil && known != nil && live.history != known
                    if (live.seq ?? 0) > mine || renewed { await syncNow() }
                    if let version = live.libraryVersion, version != ((try? db.int(.libraryVersion)) ?? 0) {
                        emit.yield(.libraryChanged)
                    }
                case "changes":
                    if live.deviceID != deviceID { await syncNow() }
                case "library":
                    emit.yield(.libraryChanged)
                default:
                    break
                }
            }
        } catch {
            // Dropped or refused: the caller waits and reconnects.
        }
        return connected
    }
}
