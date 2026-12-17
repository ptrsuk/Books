import Foundation
import GRDB

// The app's local copy: the library index, reading and listening positions,
// annotations and the state of downloads. Everything the screens show comes
// from here, so the app works the same with or without the server.

public struct StoredProgress: Codable, FetchableRecord, PersistableRecord, Equatable, Sendable {
    public static let databaseTableName = "progress"
    public var editionID: String
    public var locator: String
    public var percent: Double
    public var finished: Bool
    public var updatedAt: Millis
    public var deviceID: String?
    /// Changed here and not yet accepted by the server.
    public var dirty: Bool

    enum CodingKeys: String, CodingKey {
        case locator, percent, finished, dirty
        case editionID = "edition_id"
        case updatedAt = "updated_at"
        case deviceID = "device_id"
    }

    public var row: ProgressRow {
        ProgressRow(editionID: editionID, locator: JSON(text: locator) ?? .object([:]), percent: percent,
                    finished: finished, updatedAt: updatedAt, deviceID: deviceID)
    }

    public init(_ row: ProgressRow, dirty: Bool) {
        editionID = row.editionID
        locator = row.locator.text
        percent = row.percent
        finished = row.finished
        updatedAt = row.updatedAt
        deviceID = row.deviceID
        self.dirty = dirty
    }
}

public enum DownloadState: String, Codable, Sendable {
    case queued, downloading, done, failed
}

/// One file of a download: the whole book (`part` is -1) or one audio track.
public struct DownloadPart: Codable, FetchableRecord, PersistableRecord, Equatable, Sendable {
    public static let databaseTableName = "download"
    public static let wholeFile = -1

    public var editionID: String
    public var part: Int
    public var state: DownloadState
    public var bytesDone: Int64
    public var bytesTotal: Int64
    /// File name inside the edition's folder, once known.
    public var fileName: String
    /// The edition's `file_hash` when the download started.
    public var fileHash: String?
    public var error: String?

    enum CodingKeys: String, CodingKey {
        case part, state, error
        case editionID = "edition_id"
        case bytesDone = "bytes_done"
        case bytesTotal = "bytes_total"
        case fileName = "file_name"
        case fileHash = "file_hash"
    }
}

/// The download of one edition, summed over its parts.
public struct DownloadSummary: Equatable, Sendable {
    public var editionID: String
    public var parts: [DownloadPart]

    public var bytesDone: Int64 { parts.reduce(0) { $0 + $1.bytesDone } }
    public var bytesTotal: Int64 { parts.reduce(0) { $0 + $1.bytesTotal } }
    public var isComplete: Bool { !parts.isEmpty && parts.allSatisfy { $0.state == .done } }
    public var hasFailed: Bool { parts.contains { $0.state == .failed } }
    public var isActive: Bool { !isComplete && !hasFailed }
    public var fraction: Double {
        if isComplete { return 1 }
        return bytesTotal > 0 ? min(1, Double(bytesDone) / Double(bytesTotal)) : 0
    }
    public var fileHash: String? { parts.first?.fileHash }
    public var firstError: String? { parts.compactMap(\.error).first }
}

struct StoredWork: Codable, FetchableRecord, PersistableRecord {
    static let databaseTableName = "work"
    var id: String
    var title: String
    var sortTitle: String
    var search: String
    var addedAt: Millis
    var json: String

    enum CodingKeys: String, CodingKey {
        case id, title, search, json
        case sortTitle = "sort_title"
        case addedAt = "added_at"
    }
}

struct StoredEditionDetail: Codable, FetchableRecord, PersistableRecord {
    static let databaseTableName = "edition_detail"
    var editionID: String
    var json: String
    enum CodingKeys: String, CodingKey { case json; case editionID = "edition_id" }
}

struct StoredAnnotation: Codable, FetchableRecord, PersistableRecord {
    static let databaseTableName = "annotation"
    var id: String
    var editionID: String
    var updatedAt: Millis
    var deleted: Bool
    var dirty: Bool
    var json: String
    enum CodingKeys: String, CodingKey {
        case id, deleted, dirty, json
        case editionID = "edition_id"
        case updatedAt = "updated_at"
    }
}

struct StoredCollection: Codable, FetchableRecord, PersistableRecord {
    static let databaseTableName = "collection"
    var id: String
    var updatedAt: Millis
    var deleted: Bool
    var dirty: Bool
    var json: String
    enum CodingKeys: String, CodingKey {
        case id, deleted, dirty, json
        case updatedAt = "updated_at"
    }

    init(_ row: CollectionRow, dirty: Bool) throws {
        id = row.id
        updatedAt = row.updatedAt
        deleted = row.deleted
        self.dirty = dirty
        json = String(decoding: try JSONEncoder().encode(row), as: UTF8.self)
    }

    var row: CollectionRow? { try? JSONDecoder().decode(CollectionRow.self, from: Data(json.utf8)) }
}

struct StoredInk: Codable, FetchableRecord, PersistableRecord {
    static let databaseTableName = "ink"
    var editionID: String
    var page: Int
    var updatedAt: Millis
    var deleted: Bool
    var dirty: Bool
    var needsFetch: Bool
    var data: Data?
    var preview: Data?
    enum CodingKeys: String, CodingKey {
        case page, deleted, dirty, data, preview
        case editionID = "edition_id"
        case updatedAt = "updated_at"
        case needsFetch = "needs_fetch"
    }
    var row: InkRow { InkRow(editionID: editionID, page: page, size: data?.count, updatedAt: updatedAt, deleted: deleted) }
}

public final class AppDatabase: Sendable {
    public let writer: any DatabaseWriter

    /// Opens (and migrates) the database file, or an in-memory one for tests.
    public init(path: String?) throws {
        if let path {
            writer = try DatabasePool(path: path)
        } else {
            writer = try DatabaseQueue()
        }
        try Self.migrator.migrate(writer)
    }

    private static var migrator: DatabaseMigrator {
        var m = DatabaseMigrator()
        m.registerMigration("v1") { db in
            try db.create(table: "work") { t in
                t.primaryKey("id", .text)
                t.column("title", .text).notNull()
                t.column("sort_title", .text).notNull()
                t.column("search", .text).notNull()
                t.column("added_at", .integer).notNull()
                t.column("json", .text).notNull()
            }
            try db.create(table: "edition_detail") { t in
                t.primaryKey("edition_id", .text)
                t.column("json", .text).notNull()
            }
            try db.create(table: "progress") { t in
                t.primaryKey("edition_id", .text)
                t.column("locator", .text).notNull()
                t.column("percent", .double).notNull()
                t.column("finished", .boolean).notNull()
                t.column("updated_at", .integer).notNull()
                t.column("device_id", .text)
                t.column("dirty", .boolean).notNull()
            }
            try db.create(table: "annotation") { t in
                t.primaryKey("id", .text)
                t.column("edition_id", .text).notNull().indexed()
                t.column("updated_at", .integer).notNull()
                t.column("deleted", .boolean).notNull()
                t.column("dirty", .boolean).notNull()
                t.column("json", .text).notNull()
            }
            try db.create(table: "download") { t in
                t.column("edition_id", .text).notNull()
                t.column("part", .integer).notNull()
                t.column("state", .text).notNull()
                t.column("bytes_done", .integer).notNull()
                t.column("bytes_total", .integer).notNull()
                t.column("file_name", .text).notNull()
                t.column("file_hash", .text)
                t.column("error", .text)
                t.primaryKey(["edition_id", "part"])
            }
            try db.create(table: "kv") { t in
                t.primaryKey("key", .text)
                t.column("value", .text).notNull()
            }
        }
        m.registerMigration("v2-collections") { db in
            try db.create(table: "collection") { t in
                t.primaryKey("id", .text)
                t.column("updated_at", .integer).notNull()
                t.column("deleted", .boolean).notNull()
                t.column("dirty", .boolean).notNull()
                t.column("json", .text).notNull()
            }
        }
        m.registerMigration("v3-ink") { db in
            try db.create(table: "ink") { t in
                t.column("edition_id", .text).notNull()
                t.column("page", .integer).notNull()
                t.column("updated_at", .integer).notNull()
                t.column("deleted", .boolean).notNull()
                t.column("dirty", .boolean).notNull()
                // The server has a newer drawing than `data`; fetch it.
                t.column("needs_fetch", .boolean).notNull()
                t.column("data", .blob)
                t.primaryKey(["edition_id", "page"])
            }
        }
        m.registerMigration("v4-ink-preview") { db in
            try db.alter(table: "ink") { t in t.add(column: "preview", .blob) }
        }
        m.registerMigration("v5-sessions") { db in
            try db.create(table: "session") { t in
                t.primaryKey("id", .text)
                t.column("json", .text).notNull()
                t.column("updated_at", .integer).notNull()
            }
        }
        m.registerMigration("v6-states") { db in
            try db.create(table: "state") { t in
                t.primaryKey("work_id", .text)
                t.column("json", .text).notNull()
                t.column("updated_at", .integer).notNull()
                t.column("dirty", .boolean).notNull().defaults(to: false)
            }
        }
        return m
    }

    // MARK: Book states (shelf and rating)

    private static func writeState(_ db: Database, _ row: StateRow, dirty: Bool) throws {
        let json = String(decoding: try JSONEncoder().encode(row), as: UTF8.self)
        try db.execute(sql: "INSERT OR REPLACE INTO state (work_id, json, updated_at, dirty) VALUES (?, ?, ?, ?)",
                       arguments: [row.workID, json, row.updatedAt, dirty])
    }

    static func states(_ db: Database, where condition: String = "1", limit: Int = 100_000) throws -> [StateRow] {
        try String.fetchAll(db, sql: "SELECT json FROM state WHERE \(condition) LIMIT ?", arguments: [limit])
            .compactMap { try? JSONDecoder().decode(StateRow.self, from: Data($0.utf8)) }
    }

    /// Saves what the user just said about a book, to be sent with the next sync.
    public func saveLocalState(_ row: StateRow) throws {
        try writer.write { db in
            var row = row
            // Never older than what it replaces, or the change would lose to itself.
            if let stored = try Int64.fetchOne(db, sql: "SELECT updated_at FROM state WHERE work_id = ?", arguments: [row.workID]) {
                row.updatedAt = max(row.updatedAt, stored + 1)
            }
            try Self.writeState(db, row, dirty: true)
        }
    }

    public func state(workID: String) throws -> StateRow? {
        try writer.read { db in try Self.states(db, where: "work_id = '" + workID.replacingOccurrences(of: "'", with: "''") + "'").first }
    }

    public func dirtyStates(limit: Int) throws -> [StateRow] {
        try writer.read { db in try Self.states(db, where: "dirty", limit: limit) }
    }

    public func settlePushedState(sent: StateRow, current: StateRow?) throws {
        try writer.write { db in
            guard let stored = try Int64.fetchOne(db, sql: "SELECT updated_at FROM state WHERE work_id = ?", arguments: [sent.workID]) else { return }
            if let current, MergeRule.wins(incoming: current.updatedAt, over: stored) {
                try Self.writeState(db, current, dirty: false)
            } else if stored == sent.updatedAt {
                try db.execute(sql: "UPDATE state SET dirty = 0 WHERE work_id = ?", arguments: [sent.workID])
            }
        }
    }

    // MARK: Reading sessions (kept only until the server has them)

    public func saveSession(_ row: SessionRow) throws {
        let json = String(decoding: try JSONEncoder().encode(row), as: UTF8.self)
        try writer.write { db in
            try db.execute(sql: "INSERT OR REPLACE INTO session (id, json, updated_at) VALUES (?, ?, ?)",
                           arguments: [row.id, json, row.updatedAt])
        }
    }

    public func dirtySessions(limit: Int) throws -> [SessionRow] {
        try writer.read { db in
            try String.fetchAll(db, sql: "SELECT json FROM session ORDER BY updated_at LIMIT ?", arguments: [limit])
                .compactMap { try? JSONDecoder().decode(SessionRow.self, from: Data($0.utf8)) }
        }
    }

    /// Forgets a session once sent, unless it has grown since.
    public func settlePushedSession(sent: SessionRow) throws {
        try writer.write { db in
            try db.execute(sql: "DELETE FROM session WHERE id = ? AND updated_at = ?", arguments: [sent.id, sent.updatedAt])
        }
    }

    // MARK: Small values

    public enum Key: String {
        case syncSeq = "sync_seq"
        case libraryVersion = "library_version"
        case lastSyncAt = "last_sync_at"
        case syncHistory = "sync_history"
    }

    public func string(_ key: Key) throws -> String? {
        try writer.read { db in try Self.value(db, key) }
    }

    public func setString(_ key: Key, _ value: String) throws {
        try writer.write { db in try Self.setValue(db, key, value) }
    }

    static func value(_ db: Database, _ key: Key) throws -> String? {
        try String.fetchOne(db, sql: "SELECT value FROM kv WHERE key = ?", arguments: [key.rawValue])
    }

    static func setValue(_ db: Database, _ key: Key, _ value: String) throws {
        try db.execute(sql: "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                       arguments: [key.rawValue, value])
    }

    public func int(_ key: Key) throws -> Int64 {
        try writer.read { db in try Self.value(db, key).flatMap(Int64.init) ?? 0 }
    }

    public func setInt(_ key: Key, _ value: Int64) throws {
        try writer.write { db in try Self.setValue(db, key, String(value)) }
    }

    // MARK: Library

    /// Replaces the library index with what the server lists.
    public func replaceWorks(_ works: [Work], libraryVersion: Int64) throws {
        let encoder = JSONEncoder()
        try writer.write { db in
            try db.execute(sql: "DELETE FROM work")
            for work in works {
                let search = ([work.title] + work.authors + [work.series ?? ""]).joined(separator: " ").lowercased()
                try StoredWork(
                    id: work.id, title: work.title,
                    sortTitle: work.sortTitle ?? work.title.lowercased(),
                    search: search,
                    addedAt: work.editions.compactMap(\.addedAt).max() ?? work.createdAt ?? 0,
                    json: String(decoding: try encoder.encode(work), as: UTF8.self)
                ).insert(db)
            }
            try Self.setValue(db, .libraryVersion, String(libraryVersion))
        }
    }

    static func works(_ db: Database) throws -> [Work] {
        let decoder = JSONDecoder()
        return try StoredWork.order(sql: "sort_title COLLATE NOCASE").fetchAll(db).compactMap {
            try? decoder.decode(Work.self, from: Data($0.json.utf8))
        }
    }

    public func works() throws -> [Work] {
        try writer.read(Self.works)
    }

    public func work(id: String) throws -> Work? {
        try writer.read { db in
            try StoredWork.fetchOne(db, key: id).flatMap { try? JSONDecoder().decode(Work.self, from: Data($0.json.utf8)) }
        }
    }

    /// An edition with its tracks and chapters, kept so a downloaded book
    /// opens offline.
    public func saveEditionDetail(_ edition: Edition) throws {
        let json = String(decoding: try JSONEncoder().encode(edition), as: UTF8.self)
        try writer.write { db in try StoredEditionDetail(editionID: edition.id, json: json).save(db) }
    }

    public func editionDetail(id: String) throws -> Edition? {
        try writer.read { db in
            try StoredEditionDetail.fetchOne(db, key: id).flatMap { try? JSONDecoder().decode(Edition.self, from: Data($0.json.utf8)) }
        }
    }

    // MARK: Progress

    static func progress(_ db: Database) throws -> [String: ProgressRow] {
        var out: [String: ProgressRow] = [:]
        for stored in try StoredProgress.fetchAll(db) { out[stored.editionID] = stored.row }
        return out
    }

    public func progress(editionID: String) throws -> ProgressRow? {
        try writer.read { db in try StoredProgress.fetchOne(db, key: editionID)?.row }
    }

    /// Records where the user is now, on this device. It is queued for the
    /// next push. Returns the row as stored.
    @discardableResult
    public func recordLocalProgress(editionID: String, locator: JSON, percent: Double, finished: Bool,
                                    deviceID: String?, now: Date = Date()) throws -> ProgressRow {
        try writer.write { db in
            // Never go backwards in time: a later local write always beats an earlier one.
            let previous = try StoredProgress.fetchOne(db, key: editionID)?.updatedAt ?? 0
            let row = ProgressRow(editionID: editionID, locator: locator,
                                  percent: min(1, max(0, percent)), finished: finished,
                                  updatedAt: max(now.millis, previous + 1), deviceID: deviceID)
            try StoredProgress(row, dirty: true).save(db)
            return row
        }
    }

    public func dirtyProgress(limit: Int = 500) throws -> [ProgressRow] {
        try writer.read { db in
            try StoredProgress.filter(sql: "dirty").limit(limit).fetchAll(db).map(\.row)
        }
    }

    /// The server judged a pushed row: it leaves the queue unless the user
    /// has moved on since it was sent. Returns true if `current` replaced
    /// the local row (the server holds something newer).
    @discardableResult
    public func settlePushedProgress(sent: ProgressRow, status: PushStatus, current: ProgressRow?) throws -> Bool {
        try writer.write { db in
            guard var stored = try StoredProgress.fetchOne(db, key: sent.editionID) else { return false }
            let unchangedSinceSent = stored.updatedAt == sent.updatedAt
            if let current, MergeRule.wins(incoming: current.updatedAt, over: stored.updatedAt) {
                try StoredProgress(current, dirty: false).save(db)
                return true
            }
            if unchangedSinceSent, stored.dirty {
                stored.dirty = false
                if status == .applied, let current { stored.deviceID = current.deviceID }
                try stored.update(db)
            }
            return false
        }
    }

    // MARK: Annotations (bookmarks, highlights, notes)

    static func annotations(_ db: Database, editionID: String) throws -> [AnnotationRow] {
        let decoder = JSONDecoder()
        return try StoredAnnotation
            .filter(sql: "edition_id = ? AND NOT deleted", arguments: [editionID])
            .fetchAll(db)
            .compactMap { try? decoder.decode(AnnotationRow.self, from: Data($0.json.utf8)) }
            .sorted { $0.createdAt < $1.createdAt }
    }

    public func annotations(editionID: String) throws -> [AnnotationRow] {
        try writer.read { db in try Self.annotations(db, editionID: editionID) }
    }

    /// The annotations of one book, re-sent whenever they change (here or
    /// from another device).
    public func annotationStream(editionID: String) -> AsyncValueObservation<[AnnotationRow]> {
        ValueObservation.tracking { db in try Self.annotations(db, editionID: editionID) }
            .removeDuplicates()
            .values(in: writer)
    }

    /// Every bookmark, highlight and note held, in every book, oldest first.
    public func allAnnotations() throws -> [AnnotationRow] {
        let decoder = JSONDecoder()
        return try writer.read { db in
            try StoredAnnotation.filter(sql: "NOT deleted").fetchAll(db)
                .compactMap { try? decoder.decode(AnnotationRow.self, from: Data($0.json.utf8)) }
                .sorted { $0.createdAt < $1.createdAt }
        }
    }

    private static func store(_ db: Database, _ row: AnnotationRow, dirty: Bool) throws {
        try StoredAnnotation(id: row.id, editionID: row.editionID, updatedAt: row.updatedAt,
                             deleted: row.deleted, dirty: dirty,
                             json: String(decoding: try JSONEncoder().encode(row), as: UTF8.self)).save(db)
    }

    /// Creates or changes an annotation on this device and queues it for the
    /// next push. To delete, save it with `deleted` set.
    @discardableResult
    public func saveLocalAnnotation(_ annotation: AnnotationRow, deviceID: String?, now: Date = Date()) throws -> AnnotationRow {
        try writer.write { db in
            var row = annotation
            let previous = try StoredAnnotation.fetchOne(db, key: row.id)?.updatedAt ?? 0
            row.updatedAt = max(now.millis, previous + 1)
            row.deviceID = deviceID
            try Self.store(db, row, dirty: true)
            return row
        }
    }

    public func dirtyAnnotations(limit: Int = 500) throws -> [AnnotationRow] {
        let decoder = JSONDecoder()
        return try writer.read { db in
            try StoredAnnotation.filter(sql: "dirty").limit(limit).fetchAll(db)
                .compactMap { try? decoder.decode(AnnotationRow.self, from: Data($0.json.utf8)) }
        }
    }

    /// The server judged a pushed annotation: it leaves the queue unless it
    /// was edited again since, and a newer server copy replaces ours.
    public func settlePushedAnnotation(sent: AnnotationRow, current: AnnotationRow?) throws {
        try writer.write { db in
            guard var stored = try StoredAnnotation.fetchOne(db, key: sent.id) else { return }
            if let current, MergeRule.wins(incoming: current.updatedAt, over: stored.updatedAt) {
                try Self.store(db, current, dirty: false)
            } else if stored.updatedAt == sent.updatedAt, stored.dirty {
                stored.dirty = false
                try stored.update(db)
            }
        }
    }

    /// Applies rows from a pull with the shared merge rule. Returns the rows
    /// that replaced what was stored.
    public func applyPulled(progress: [ProgressRow], annotations: [AnnotationRow],
                            collections: [CollectionRow] = [], ink: [InkRow] = [],
                            states: [StateRow] = [], seq: Int64, history: String? = nil,
                            now: Date = Date()) throws -> [ProgressRow] {
        let encoder = JSONEncoder()
        let now = now.millis
        return try writer.write { db in
            var applied: [ProgressRow] = []
            for row in progress {
                let stored = try StoredProgress.fetchOne(db, key: row.editionID)
                if MergeRule.wins(incoming: row.updatedAt, over: MergeRule.standing(updatedAt: stored?.updatedAt, waiting: stored?.dirty ?? false, now: now)) {
                    try StoredProgress(row, dirty: false).save(db)
                    applied.append(row)
                }
            }
            for row in annotations {
                let stored = try StoredAnnotation.fetchOne(db, key: row.id)
                if MergeRule.wins(incoming: row.updatedAt, over: MergeRule.standing(updatedAt: stored?.updatedAt, waiting: stored?.dirty ?? false, now: now)) {
                    try StoredAnnotation(id: row.id, editionID: row.editionID, updatedAt: row.updatedAt,
                                         deleted: row.deleted, dirty: false,
                                         json: String(decoding: try encoder.encode(row), as: UTF8.self)).save(db)
                }
            }
            for row in collections {
                let stored = try StoredCollection.fetchOne(db, key: row.id)
                if MergeRule.wins(incoming: row.updatedAt, over: MergeRule.standing(updatedAt: stored?.updatedAt, waiting: stored?.dirty ?? false, now: now)) {
                    try StoredCollection(row, dirty: false).save(db)
                }
            }
            for row in ink {
                let stored = try StoredInk.fetchOne(db, key: ["edition_id": row.editionID, "page": row.page])
                if MergeRule.wins(incoming: row.updatedAt, over: MergeRule.standing(updatedAt: stored?.updatedAt, waiting: stored?.dirty ?? false, now: now)) {
                    // Keep the old drawing on screen until the new one arrives.
                    try StoredInk(editionID: row.editionID, page: row.page, updatedAt: row.updatedAt, deleted: row.deleted,
                                  dirty: false, needsFetch: !row.deleted, data: row.deleted ? nil : stored?.data, preview: nil).save(db)
                }
            }
            for row in states {
                let stored = try Row.fetchOne(db, sql: "SELECT updated_at, dirty FROM state WHERE work_id = ?", arguments: [row.workID])
                let standing = MergeRule.standing(updatedAt: stored?["updated_at"], waiting: stored?["dirty"] ?? false, now: now)
                if MergeRule.wins(incoming: row.updatedAt, over: standing) { try Self.writeState(db, row, dirty: false) }
            }
            try Self.setValue(db, .syncSeq, String(seq))
            if let history { try Self.setValue(db, .syncHistory, history) }
            try Self.setValue(db, .lastSyncAt, String(Date().millis))
            return applied
        }
    }

    // MARK: A restored server, and a wrong clock

    /// The server was restored from a backup: pull from the start again and
    /// offer it every row held here, deleted ones included, so that what was
    /// read, marked and removed since the backup comes back. Drawings still
    /// to be fetched are left out: their bytes here are the old ones.
    public func startAgainAfterRestore(history: String?) throws {
        try writer.write { db in
            try Self.setValue(db, .syncSeq, "0")
            if let history { try Self.setValue(db, .syncHistory, history) }
            for table in ["progress", "annotation", "collection", "state"] {
                try db.execute(sql: "UPDATE \(table) SET dirty = 1")
            }
            try db.execute(sql: "UPDATE ink SET dirty = 1 WHERE NOT needs_fetch AND (data IS NOT NULL OR deleted)")
        }
    }

    /// Unsent rows dated in this device's own future were written while its
    /// clock was wrong, and the server refuses anything more than a day
    /// ahead. Now that the clock says otherwise they are dated now, so they
    /// can go. Returns how many rows were dated again.
    @discardableResult
    public func redateWaiting(now: Date = Date()) throws -> Int {
        let now = now.millis
        let limit = MergeRule.futureLimit(now: now)
        return try writer.write { db in
            var count = 0
            for var stored in try StoredProgress.filter(sql: "dirty AND updated_at > ?", arguments: [limit]).fetchAll(db) {
                stored.updatedAt = now
                try stored.update(db)
                count += 1
            }
            let decoder = JSONDecoder()
            for stored in try StoredAnnotation.filter(sql: "dirty AND updated_at > ?", arguments: [limit]).fetchAll(db) {
                guard var row = try? decoder.decode(AnnotationRow.self, from: Data(stored.json.utf8)) else { continue }
                row.updatedAt = now
                try Self.store(db, row, dirty: true)
                count += 1
            }
            for stored in try StoredCollection.filter(sql: "dirty AND updated_at > ?", arguments: [limit]).fetchAll(db) {
                guard var row = stored.row else { continue }
                row.updatedAt = now
                try StoredCollection(row, dirty: true).save(db)
                count += 1
            }
            for var row in try Self.states(db, where: "dirty AND updated_at > \(limit)") {
                row.updatedAt = now
                try Self.writeState(db, row, dirty: true)
                count += 1
            }
            try db.execute(sql: "UPDATE ink SET updated_at = ? WHERE dirty AND updated_at > ?", arguments: [now, limit])
            return count + db.changesCount
        }
    }

    // MARK: Collections (shelves)

    static func collections(_ db: Database) throws -> [CollectionRow] {
        try StoredCollection.filter(sql: "NOT deleted").fetchAll(db).compactMap(\.row)
            .sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
    }

    public func collections() throws -> [CollectionRow] {
        try writer.read { db in try Self.collections(db) }
    }

    /// Creates or changes a shelf on this device and queues it for the next
    /// push. To delete, save it with `deleted` set.
    @discardableResult
    public func saveLocalCollection(_ collection: CollectionRow, deviceID: String?, now: Date = Date()) throws -> CollectionRow {
        try writer.write { db in
            var row = collection
            let previous = try StoredCollection.fetchOne(db, key: row.id)?.updatedAt ?? 0
            row.updatedAt = max(now.millis, previous + 1)
            row.deviceID = deviceID
            try StoredCollection(row, dirty: true).save(db)
            return row
        }
    }

    public func dirtyCollections(limit: Int = 500) throws -> [CollectionRow] {
        try writer.read { db in
            try StoredCollection.filter(sql: "dirty").limit(limit).fetchAll(db).compactMap(\.row)
        }
    }

    public func settlePushedCollection(sent: CollectionRow, current: CollectionRow?) throws {
        try writer.write { db in
            guard var stored = try StoredCollection.fetchOne(db, key: sent.id) else { return }
            if let current, MergeRule.wins(incoming: current.updatedAt, over: stored.updatedAt) {
                try StoredCollection(current, dirty: false).save(db)
            } else if stored.updatedAt == sent.updatedAt, stored.dirty {
                stored.dirty = false
                try stored.update(db)
            }
        }
    }

    // MARK: Ink (drawings on PDF pages)

    /// The drawings of one PDF by 0-based page, re-sent whenever any changes.
    public func inkStream(editionID: String) -> AsyncValueObservation<[Int: Data]> {
        ValueObservation.tracking { db in
            var out: [Int: Data] = [:]
            for stored in try StoredInk.filter(sql: "edition_id = ? AND NOT deleted", arguments: [editionID]).fetchAll(db) {
                if let data = stored.data { out[stored.page] = data }
            }
            return out
        }
        .removeDuplicates()
        .values(in: writer)
    }

    public func ink(editionID: String, page: Int) throws -> Data? {
        try writer.read { db in
            guard let stored = try StoredInk.fetchOne(db, key: ["edition_id": editionID, "page": page]), !stored.deleted else { return nil }
            return stored.data
        }
    }

    /// Stores the drawing made on this device and queues it. nil erases the page.
    @discardableResult
    public func saveLocalInk(editionID: String, page: Int, data: Data?, preview: Data? = nil, now: Date = Date()) throws -> InkRow {
        try writer.write { db in
            let previous = try StoredInk.fetchOne(db, key: ["edition_id": editionID, "page": page])?.updatedAt ?? 0
            let stored = StoredInk(editionID: editionID, page: page, updatedAt: max(now.millis, previous + 1),
                                   deleted: data == nil, dirty: true, needsFetch: false, data: data, preview: data == nil ? nil : preview)
            try stored.save(db)
            return stored.row
        }
    }

    public func dirtyInk(limit: Int = 20) throws -> [InkUpload] {
        try writer.read { db in
            try StoredInk.filter(sql: "dirty").limit(limit).fetchAll(db).map { InkUpload(row: $0.row, data: $0.data, preview: $0.preview) }
        }
    }

    public func settlePushedInk(sent: InkRow, current: InkRow?) throws {
        try writer.write { db in
            guard var stored = try StoredInk.fetchOne(db, key: ["edition_id": sent.editionID, "page": sent.page]) else { return }
            if let current, MergeRule.wins(incoming: current.updatedAt, over: stored.updatedAt) {
                stored.updatedAt = current.updatedAt
                stored.deleted = current.deleted
                stored.dirty = false
                stored.needsFetch = !current.deleted
                if current.deleted { stored.data = nil }
                try stored.update(db)
            } else if stored.updatedAt == sent.updatedAt, stored.dirty {
                stored.dirty = false
                try stored.update(db)
            }
        }
    }

    public func inkNeedingFetch(limit: Int = 50) throws -> [InkRow] {
        try writer.read { db in try StoredInk.filter(sql: "needs_fetch").limit(limit).fetchAll(db).map(\.row) }
    }

    /// Stores a drawing fetched from the server, unless the page changed meanwhile.
    public func storeFetchedInk(_ row: InkRow, data: Data?) throws {
        try writer.write { db in
            guard var stored = try StoredInk.fetchOne(db, key: ["edition_id": row.editionID, "page": row.page]),
                  stored.updatedAt == row.updatedAt, stored.needsFetch else { return }
            stored.needsFetch = false
            if let data { stored.data = data }
            try stored.update(db)
        }
    }

    /// How many changes made on this device have not reached the server yet.
    public func waitingCount() throws -> Int {
        try writer.read { db in
            try ["progress", "annotation", "collection", "ink"].reduce(0) { sum, table in
                try sum + (Int.fetchOne(db, sql: "SELECT COUNT(*) FROM \(table) WHERE dirty") ?? 0)
            }
        }
    }

    // MARK: Downloads

    static func downloads(_ db: Database) throws -> [String: DownloadSummary] {
        var out: [String: DownloadSummary] = [:]
        for part in try DownloadPart.order(sql: "edition_id, part").fetchAll(db) {
            out[part.editionID, default: DownloadSummary(editionID: part.editionID, parts: [])].parts.append(part)
        }
        return out
    }

    public func downloads() throws -> [String: DownloadSummary] {
        try writer.read(Self.downloads)
    }

    public func download(editionID: String) throws -> DownloadSummary? {
        try downloads()[editionID]
    }

    public func saveDownloadParts(_ parts: [DownloadPart]) throws {
        try writer.write { db in for part in parts { try part.save(db) } }
    }

    public func updateDownloadPart(editionID: String, part: Int, _ change: @Sendable (inout DownloadPart) -> Void) throws {
        try writer.write { db in
            guard var stored = try DownloadPart.fetchOne(db, key: ["edition_id": editionID, "part": part]) else { return }
            change(&stored)
            try stored.update(db)
        }
    }

    public func deleteDownload(editionID: String) throws {
        try writer.write { db in
            try db.execute(sql: "DELETE FROM download WHERE edition_id = ?", arguments: [editionID])
        }
    }

    // MARK: Everything, for signing out

    public func eraseAll() throws {
        try writer.write { db in
            for table in ["work", "edition_detail", "progress", "annotation", "collection", "ink", "session", "state", "download", "kv"] {
                try db.execute(sql: "DELETE FROM \(table)")
            }
        }
    }

    // MARK: Live views for the screens

    /// What the library screens need, re-sent whenever any of it changes.
    public struct Snapshot: Equatable, Sendable {
        public var works: [Work] = []
        public var progress: [String: ProgressRow] = [:]
        public var downloads: [String: DownloadSummary] = [:]
        public var collections: [CollectionRow] = []
        /// What the user has said about each book, by work id.
        public var states: [String: StateRow] = [:]
        public var lastSyncAt: Millis = 0
        /// Changes made here that the server has not had yet.
        public var waiting = 0
        public init() {}
    }

    public func snapshots() -> AsyncValueObservation<Snapshot> {
        ValueObservation.tracking { db in
            var s = Snapshot()
            s.works = try Self.works(db)
            s.progress = try Self.progress(db)
            s.downloads = try Self.downloads(db)
            s.collections = try Self.collections(db)
            s.states = Dictionary(try Self.states(db).map { ($0.workID, $0) }, uniquingKeysWith: { a, _ in a })
            s.lastSyncAt = try Self.value(db, .lastSyncAt).flatMap(Int64.init) ?? 0
            for table in ["progress", "annotation", "collection", "ink", "state"] {
                s.waiting += try Int.fetchOne(db, sql: "SELECT COUNT(*) FROM \(table) WHERE dirty") ?? 0
            }
            return s
        }
        .removeDuplicates()
        .values(in: writer)
    }
}
