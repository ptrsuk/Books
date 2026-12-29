import Foundation

// The shapes in docs/api.md. Keys are spelled out (no automatic snake_case
// conversion) so that locators, which are free-form JSON, are left alone.

public struct ServerInfo: Codable, Equatable, Sendable {
    public struct Auth: Codable, Equatable, Sendable {
        public var password: Bool
        public var trustedHeader: Bool
        enum CodingKeys: String, CodingKey { case password; case trustedHeader = "trusted_header" }
    }
    public var name: String
    public var version: String
    public var apiVersion: Int
    public var needsSetup: Bool
    public var auth: Auth
    /// Whether the server takes new books from its apps (`UPLOADS_ENABLED`).
    /// Older servers leave it out, which means no.
    public var uploads: Bool?
    enum CodingKeys: String, CodingKey {
        case name, version, auth, uploads
        case apiVersion = "api_version"
        case needsSetup = "needs_setup"
    }
}

/// What the server says about a file it has just taken.
public struct UploadAnswer: Codable, Equatable, Sendable {
    public var path: String
    public var size: Int64
}

/// Naming and sorting files a person wants to add to the library.
public enum BookImport {
    /// File endings the server takes as books or audiobooks.
    public static let bookExtensions: Set<String> = ["epub", "pdf", "cbz", "mobi", "azw", "azw3", "prc", "fb2", "fbz", "txt"]
    public static let audioExtensions: Set<String> = ["m4b", "m4a", "mp3", "flac", "opus", "ogg", "oga", "aac", "wav"]

    public static func isImportable(_ name: String) -> Bool {
        let ending = (name as NSString).pathExtension.lowercased()
        return bookExtensions.contains(ending) || audioExtensions.contains(ending)
    }

    /// Where a file goes below the library folder: a folder of its own under
    /// "Imported", so the scanner treats each file as its own book.
    public static func libraryPath(forFileNamed name: String) -> String {
        let clean = sanitized(name)
        let stem = (clean as NSString).deletingPathExtension
        return "Imported/\(stem.isEmpty ? "Book" : stem)/\(clean)"
    }

    /// A file name the server will take: no folders, no leading dots.
    static func sanitized(_ name: String) -> String {
        var clean = name.replacingOccurrences(of: "/", with: "-").replacingOccurrences(of: "\\", with: "-")
            .replacingOccurrences(of: ":", with: "-")
        while clean.hasPrefix(".") { clean.removeFirst() }
        clean = clean.trimmingCharacters(in: .whitespacesAndNewlines)
        return clean.isEmpty ? "Book" : clean
    }
}

public struct User: Codable, Equatable, Sendable {
    public var id: String
    public var username: String
    public var displayName: String?
    public var isAdmin: Bool
    enum CodingKeys: String, CodingKey {
        case id, username
        case displayName = "display_name"
        case isAdmin = "is_admin"
    }
    public var shownName: String { (displayName?.isEmpty == false ? displayName : nil) ?? username }
}

public struct LoginResponse: Codable, Sendable {
    public var token: String
    public var deviceID: String
    public var user: User
    enum CodingKeys: String, CodingKey { case token, user; case deviceID = "device_id" }
}

public struct Device: Codable, Identifiable, Equatable, Sendable {
    public var id: String
    public var name: String?
    public var platform: String?
    public var createdAt: Millis?
    public var lastSeenAt: Millis?
    public var current: Bool
    enum CodingKeys: String, CodingKey {
        case id, name, platform, current
        case createdAt = "created_at"
        case lastSeenAt = "last_seen_at"
    }
}

public enum EditionKind: String, Codable, Sendable, CaseIterable {
    case epub, pdf, audio
}

public struct Track: Codable, Equatable, Hashable, Sendable {
    public var index: Int
    public var title: String?
    public var size: Int64?
    public var durationMs: Int64?
    public var mime: String?
    enum CodingKeys: String, CodingKey { case index, title, size, mime; case durationMs = "duration_ms" }
}

public struct Chapter: Codable, Equatable, Hashable, Sendable {
    public var index: Int
    public var title: String?
    public var level: Int?
    public var startMs: Int64?
    public var href: String?
    enum CodingKeys: String, CodingKey { case index, title, level, href; case startMs = "start_ms" }
}

public struct Edition: Codable, Identifiable, Equatable, Hashable, Sendable {
    public var id: String
    public var workID: String
    /// Kept as text so an edition kind added by a newer server does not break decoding.
    public var kindRaw: String
    public var mime: String?
    public var size: Int64?
    public var fileHash: String?
    public var durationMs: Int64?
    public var narrators: [String]?
    public var publisher: String?
    public var published: String?
    public var hasCover: Bool?
    public var addedAt: Millis?
    public var updatedAt: Millis?
    /// Only present on `GET /api/works/{id}` and `GET /api/editions/{id}`.
    public var tracks: [Track]?
    public var chapters: [Chapter]?
    /// Set by the server when the file cannot be used ("unreadable", "damaged").
    public var problem: String?
    /// True when the reason is that the file is copy-protected (DRM).
    public var locked: Bool?
    /// Page count of a PDF.
    public var pages: Int?
    /// Editions this one is lined up with for switching between reading and
    /// listening. Nil from a server too old to say.
    public var alignedWith: [String]?
    /// Those that tell the book too differently to be kept in step with this one.
    public var differsFrom: [String]?

    /// False when the server could not read the file at all. A "damaged"
    /// file (say, one bad track among good ones) can still be tried.
    public var isUsable: Bool { problem != "unreadable" }

    enum CodingKeys: String, CodingKey {
        case id, mime, size, narrators, publisher, published, tracks, chapters, problem, locked, pages
        case alignedWith = "aligned_with"
        case differsFrom = "differs_from"
        case workID = "work_id"
        case kindRaw = "kind"
        case fileHash = "file_hash"
        case durationMs = "duration_ms"
        case hasCover = "has_cover"
        case addedAt = "added_at"
        case updatedAt = "updated_at"
    }

    public var kind: EditionKind? { EditionKind(rawValue: kindRaw) }
}

public struct Work: Codable, Identifiable, Equatable, Hashable, Sendable {
    public var id: String
    public var title: String
    public var sortTitle: String?
    public var authors: [String]
    public var series: String?
    public var seriesIndex: Double?
    public var description: String?
    public var language: String?
    public var coverEditionID: String?
    /// Someone corrected the details by hand, so scans leave them alone.
    public var locked: Bool?
    /// Changes whenever the picture behind the cover does.
    public var coverVersion: Int64?
    public var createdAt: Millis?
    public var updatedAt: Millis?
    public var editions: [Edition]

    enum CodingKeys: String, CodingKey {
        case id, title, authors, series, description, language, editions, locked
        case sortTitle = "sort_title"
        case seriesIndex = "series_index"
        case coverEditionID = "cover_edition_id"
        case coverVersion = "cover_version"
        case createdAt = "created_at"
        case updatedAt = "updated_at"
    }

    public var authorLine: String { authors.joined(separator: ", ") }

    /// The one to read: the EPUB where there is one, as its text fits any screen, or else the PDF.
    public var bookToRead: Edition? {
        for kind in [EditionKind.epub, .pdf] {
            if let found = editions.first(where: { $0.kind == kind && $0.isUsable }) { return found }
        }
        return editions.first { $0.kind != .audio }
    }
    /// The same book in other files, such as the PDF of an EPUB. They share one reading place.
    public var otherVersions: [Edition] {
        let first = bookToRead?.id
        return editions.filter { $0.kind != .audio && $0.id != first }
    }
    public func edition(_ kind: EditionKind) -> Edition? { editions.first { $0.kind == kind } }
}

/// A correction to a work's details (`PATCH /api/works/{id}`). Only what is
/// set is sent; series, its number and the description are sent as `null`
/// when cleared.
public struct WorkPatch: Encodable, Equatable, Sendable {
    public var title: String?
    public var authors: [String]?
    /// `.some(nil)` clears the value on the server.
    public var series: String??
    public var seriesIndex: Double??
    public var description: String??
    public var locked: Bool?

    public init(title: String? = nil, authors: [String]? = nil, series: String?? = nil,
                seriesIndex: Double?? = nil, description: String?? = nil, locked: Bool? = nil) {
        self.title = title; self.authors = authors; self.series = series
        self.seriesIndex = seriesIndex; self.description = description; self.locked = locked
    }

    public var isEmpty: Bool { self == WorkPatch() }

    /// What has to be sent to turn `work` into the edited values.
    public static func changes(from work: Work, title: String, authors: String, series: String,
                               seriesIndex: String, description: String) -> WorkPatch {
        func clean(_ text: String) -> String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
        var patch = WorkPatch()
        let newTitle = clean(title)
        if !newTitle.isEmpty, newTitle != work.title { patch.title = newTitle }
        let names = authors.split(whereSeparator: { $0 == "," || $0 == ";" || $0 == "\n" }).map { clean(String($0)) }.filter { !$0.isEmpty }
        if names != work.authors { patch.authors = names }
        let newSeries = clean(series)
        if newSeries != (work.series ?? "") { patch.series = .some(newSeries.isEmpty ? nil : newSeries) }
        let number = Double(clean(seriesIndex).replacingOccurrences(of: ",", with: "."))
        let wantedNumber = newSeries.isEmpty ? nil : number
        if wantedNumber != work.seriesIndex { patch.seriesIndex = .some(wantedNumber) }
        let newDescription = clean(description)
        if newDescription != clean(work.description ?? "") { patch.description = .some(newDescription.isEmpty ? nil : newDescription) }
        return patch
    }

    enum CodingKeys: String, CodingKey {
        case title, authors, series, description, locked
        case seriesIndex = "series_index"
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(title, forKey: .title)
        try c.encodeIfPresent(authors, forKey: .authors)
        if let series { try c.encode(series, forKey: .series) }
        if let seriesIndex { try c.encode(seriesIndex, forKey: .seriesIndex) }
        if let description { try c.encode(description, forKey: .description) }
        try c.encodeIfPresent(locked, forKey: .locked)
    }
}

/// Which books of a series to offer next.
public enum SeriesOrder {
    /// The first book not yet started that comes after one the reader has
    /// finished, for each series nobody is in the middle of.
    public static func next(in works: [Work], shelf: (Work) -> Shelf?) -> [Work] {
        var out: [Work] = []
        let bySeries = Dictionary(grouping: works.filter { $0.series?.isEmpty == false }, by: { $0.series! })
        for name in bySeries.keys.sorted() {
            let ordered = bySeries[name]!.sorted { ($0.seriesIndex ?? .infinity, $0.title) < ($1.seriesIndex ?? .infinity, $1.title) }
            let shelves = ordered.map(shelf)
            guard let last = shelves.lastIndex(of: .finished) else { continue }
            for index in ordered.indices where index > last {
                // One under way is on Continue already; a dropped one is passed over.
                if shelves[index] == .reading { break }
                if shelves[index] == nil || shelves[index] == .want {
                    out.append(ordered[index])
                    break
                }
            }
        }
        return out
    }
}

public struct WorksResponse: Codable, Sendable {
    public var total: Int
    public var libraryVersion: Int64
    public var works: [Work]
    enum CodingKeys: String, CodingKey { case total, works; case libraryVersion = "library_version" }
}

// MARK: Sync rows

public struct ProgressRow: Codable, Equatable, Sendable {
    public var editionID: String
    public var locator: JSON
    public var percent: Double
    public var finished: Bool
    public var updatedAt: Millis
    /// Set on rows that come from the server: the device that wrote the row.
    public var deviceID: String?

    public init(editionID: String, locator: JSON, percent: Double, finished: Bool, updatedAt: Millis, deviceID: String? = nil) {
        self.editionID = editionID
        self.locator = locator
        self.percent = percent
        self.finished = finished
        self.updatedAt = updatedAt
        self.deviceID = deviceID
    }

    enum CodingKeys: String, CodingKey {
        case locator, percent, finished
        case editionID = "edition_id"
        case updatedAt = "updated_at"
        case deviceID = "device_id"
    }

    /// The row as pushed: without the server-only fields.
    public func encodeForPush(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(editionID, forKey: .editionID)
        try c.encode(locator, forKey: .locator)
        try c.encode(percent, forKey: .percent)
        try c.encode(finished, forKey: .finished)
        try c.encode(updatedAt, forKey: .updatedAt)
    }
}

public struct AnnotationRow: Codable, Equatable, Sendable {
    public var id: String
    public var editionID: String
    public var kind: String
    public var locator: JSON
    public var text: String?
    public var color: String?
    public var createdAt: Millis
    public var updatedAt: Millis
    public var deleted: Bool
    public var deviceID: String?

    public init(id: String = UUID().uuidString.lowercased(), editionID: String, kind: String, locator: JSON,
                text: String? = nil, color: String? = nil, createdAt: Millis, updatedAt: Millis,
                deleted: Bool = false, deviceID: String? = nil) {
        self.id = id
        self.editionID = editionID
        self.kind = kind
        self.locator = locator
        self.text = text
        self.color = color
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.deleted = deleted
        self.deviceID = deviceID
    }

    public static let highlight = "highlight"
    public static let note = "note"
    public static let bookmark = "bookmark"

    /// What the server needs; `device_id` is the server's to fill in.
    func encodeForPush(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encode(editionID, forKey: .editionID)
        try c.encode(kind, forKey: .kind)
        try c.encode(locator, forKey: .locator)
        try c.encodeIfPresent(text, forKey: .text)
        try c.encodeIfPresent(color, forKey: .color)
        try c.encode(createdAt, forKey: .createdAt)
        try c.encode(updatedAt, forKey: .updatedAt)
        try c.encode(deleted, forKey: .deleted)
    }

    enum CodingKeys: String, CodingKey {
        case id, kind, locator, text, color, deleted
        case editionID = "edition_id"
        case createdAt = "created_at"
        case updatedAt = "updated_at"
        case deviceID = "device_id"
    }
}

/// A shelf the user made. Its books are part of the row, in order.
public struct CollectionRow: Codable, Equatable, Identifiable, Sendable {
    public var id: String
    public var name: String
    public var workIDs: [String]
    public var createdAt: Millis
    public var updatedAt: Millis
    public var deleted: Bool
    public var deviceID: String?

    public init(id: String = UUID().uuidString.lowercased(), name: String, workIDs: [String] = [],
                createdAt: Millis, updatedAt: Millis, deleted: Bool = false, deviceID: String? = nil) {
        self.id = id
        self.name = name
        self.workIDs = workIDs
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.deleted = deleted
        self.deviceID = deviceID
    }

    enum CodingKeys: String, CodingKey {
        case id, name, deleted
        case workIDs = "work_ids"
        case createdAt = "created_at"
        case updatedAt = "updated_at"
        case deviceID = "device_id"
    }

    func encodeForPush(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encode(name, forKey: .name)
        try c.encode(workIDs, forKey: .workIDs)
        try c.encode(createdAt, forKey: .createdAt)
        try c.encode(updatedAt, forKey: .updatedAt)
        try c.encode(deleted, forKey: .deleted)
    }
}

/// A drawing over one page of a PDF. Rows from the server never carry the
/// drawing itself, only its size; the bytes are fetched separately.
public struct InkRow: Codable, Equatable, Sendable {
    public var editionID: String
    /// 0-based.
    public var page: Int
    public var format: String?
    public var size: Int?
    public var updatedAt: Millis
    public var deleted: Bool
    public var deviceID: String?

    public static let pencilKit = "pencilkit"
    public var key: String { "\(editionID):\(page)" }

    public init(editionID: String, page: Int, format: String? = InkRow.pencilKit, size: Int? = nil,
                updatedAt: Millis, deleted: Bool = false, deviceID: String? = nil) {
        self.editionID = editionID
        self.page = page
        self.format = format
        self.size = size
        self.updatedAt = updatedAt
        self.deleted = deleted
        self.deviceID = deviceID
    }

    enum CodingKeys: String, CodingKey {
        case page, format, size, deleted
        case editionID = "edition_id"
        case updatedAt = "updated_at"
        case deviceID = "device_id"
    }
}

/// An ink row on its way to the server, with the drawing.
public struct InkUpload: Encodable, Sendable {
    public var row: InkRow
    public var data: Data?
    /// A transparent PNG of the whole page's drawing, for apps that cannot read the format.
    public var preview: Data?

    public init(row: InkRow, data: Data?, preview: Data? = nil) {
        self.row = row
        self.data = data
        self.preview = preview
    }

    enum CodingKeys: String, CodingKey {
        case page, format, data, deleted, preview
        case editionID = "edition_id"
        case updatedAt = "updated_at"
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(row.editionID, forKey: .editionID)
        try c.encode(row.page, forKey: .page)
        try c.encode(row.format ?? InkRow.pencilKit, forKey: .format)
        try c.encode(row.updatedAt, forKey: .updatedAt)
        try c.encode(row.deleted, forKey: .deleted)
        if !row.deleted, let data { try c.encode(data.base64EncodedString(), forKey: .data) }
        if !row.deleted, let preview, preview.count <= 2_000_000 { try c.encode(preview.base64EncodedString(), forKey: .preview) }
    }
}

struct PushBody: Encodable {
    var progress: [ProgressRow]
    var annotations: [AnnotationRow]
    var collections: [CollectionRow] = []
    var ink: [InkUpload] = []
    var sessions: [SessionRow] = []
    var states: [StateRow] = []

    private struct PushedCollection: Encodable {
        let row: CollectionRow
        func encode(to encoder: Encoder) throws { try row.encodeForPush(to: encoder) }
    }
    private struct PushedProgress: Encodable {
        let row: ProgressRow
        func encode(to encoder: Encoder) throws { try row.encodeForPush(to: encoder) }
    }
    private struct PushedAnnotation: Encodable {
        let row: AnnotationRow
        func encode(to encoder: Encoder) throws { try row.encodeForPush(to: encoder) }
    }
    enum CodingKeys: String, CodingKey { case progress, annotations, collections, ink, sessions, states }
    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(progress.map(PushedProgress.init), forKey: .progress)
        try c.encode(annotations.map(PushedAnnotation.init), forKey: .annotations)
        try c.encode(collections.map(PushedCollection.init), forKey: .collections)
        try c.encode(ink, forKey: .ink)
        // Left out when empty, so a server from before sessions is not surprised.
        if !sessions.isEmpty { try c.encode(sessions, forKey: .sessions) }
        if !states.isEmpty { try c.encode(states, forKey: .states) }
    }
}

public enum PushStatus: String, Codable, Sendable {
    case applied, stale, rejected
}

public struct PushResult<Row: Codable & Sendable>: Codable, Sendable {
    public var id: String
    public var status: PushStatus
    public var reason: String?
    public var current: Row?
}

public struct PushResponse: Codable, Sendable {
    public var seq: Int64
    public var progress: [PushResult<ProgressRow>]
    public var annotations: [PushResult<AnnotationRow>]
    /// Absent on servers from before collections existed.
    public var collections: [PushResult<CollectionRow>]?
    public var ink: [PushResult<InkRow>]?
    public var states: [PushResult<StateRow>]?
}

public struct PullResponse: Codable, Sendable {
    public var progress: [ProgressRow]
    public var annotations: [AnnotationRow]
    public var collections: [CollectionRow]?
    public var ink: [InkRow]?
    public var states: [StateRow]?
    public var seq: Int64
    public var hasMore: Bool
    public var libraryVersion: Int64
    /// Renewed when the server is restored from a backup. Absent on older servers.
    public var history: String?
    enum CodingKeys: String, CodingKey {
        case progress, annotations, collections, ink, states, seq, history
        case hasMore = "has_more"
        case libraryVersion = "library_version"
    }
}

/// A message on the sync WebSocket.
public struct LiveMessage: Codable, Sendable {
    public var type: String
    public var seq: Int64?
    public var libraryVersion: Int64?
    public var deviceID: String?
    public var history: String?
    enum CodingKeys: String, CodingKey {
        case type, seq, history
        case libraryVersion = "library_version"
        case deviceID = "device_id"
    }
}

// MARK: Locators

/// A book and an audiobook, now two titles, that the server takes for one.
public struct PairSuggestion: Codable, Equatable, Identifiable, Sendable {
    public var ebook: Work
    public var audiobook: Work
    /// 0 to 1.
    public var confidence: Double
    /// Why, as a sentence without its full stop.
    public var reason: String
    /// "audio" or "pdf": what the second of the two is. A server from before PDFs were asked about does not say.
    public var form: String?
    public var isAudio: Bool { form != "pdf" }
    public var id: String { "\(ebook.id)-\(audiobook.id)" }

    public init(ebook: Work, audiobook: Work, confidence: Double, reason: String, form: String? = nil) {
        self.form = form
        self.ebook = ebook
        self.audiobook = audiobook
        self.confidence = confidence
        self.reason = reason
    }
}

/// The queue of the aligner, which lines books up with their audiobooks.
public struct AlignmentJobs: Codable, Equatable, Sendable {
    public struct Job: Codable, Equatable, Identifiable, Sendable {
        public var id: String
        public var ebookEditionID: String
        public var audioEditionID: String
        /// `queued`, `running`, `done` or `failed`.
        public var status: String
        public var progress: Double
        public var message: String?
        enum CodingKeys: String, CodingKey {
            case id, status, progress, message
            case ebookEditionID = "ebook_edition_id"
            case audioEditionID = "audio_edition_id"
        }
    }
    public var jobs: [Job]
    /// When an aligner last asked for work; nil when none has.
    public var alignerSeenAt: Millis?
    enum CodingKeys: String, CodingKey { case jobs; case alignerSeenAt = "aligner_seen_at" }
}

/// A stored map between an ebook and an audiobook of the same work.
public struct AlignmentSummary: Codable, Equatable, Sendable {
    public var ebookEditionID: String
    public var audioEditionID: String
    public var format: String

    enum CodingKeys: String, CodingKey {
        case format
        case ebookEditionID = "ebook_edition_id"
        case audioEditionID = "audio_edition_id"
    }
}

/// The server's answer to "where is this place in the other edition?":
/// the start of one sentence, in both.
public struct JumpAnswer: Codable, Equatable, Sendable {
    public var matched: Bool
    public var href: String?
    /// Within the chapter, 0 to 1.
    public var progression: Double?
    /// From the start of the whole audiobook.
    public var audioMs: Int64?
    /// How far the place asked about is from that sentence: milliseconds
    /// when asked by time, characters when asked by place.
    public var distance: Double?
    /// The server's own judgement of whether the match is close enough to
    /// jump to. Nil from a server too old to say.
    public var confident: Bool?

    /// Close enough to jump to: the server's word, or the same limits it uses.
    public func isClose(limit: Double) -> Bool { confident ?? ((distance ?? 0) <= limit) }

    enum CodingKeys: String, CodingKey {
        case matched, href, progression, distance, confident
        case audioMs = "audio_ms"
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        matched = try c.decodeIfPresent(Bool.self, forKey: .matched) ?? false
        href = try c.decodeIfPresent(String.self, forKey: .href)
        progression = try c.decodeIfPresent(Double.self, forKey: .progression)
        audioMs = try c.decodeIfPresent(Double.self, forKey: .audioMs).map { Int64($0) }
        distance = try c.decodeIfPresent(Double.self, forKey: .distance)
        confident = try c.decodeIfPresent(Bool.self, forKey: .confident)
    }

    /// A reader locator for the sentence.
    public var bookLocator: JSON? {
        guard matched, let href, let progression else { return nil }
        return .object(["href": .string(href), "type": .string("application/xhtml+xml"),
                        "locations": .object(["progression": .number(progression)])])
    }
}

public enum AudioLocator {
    public static func make(positionMs: Int64, track: Int, trackPositionMs: Int64) -> JSON {
        .object([
            "type": .string("audio"),
            "position_ms": .number(Double(positionMs)),
            "track": .number(Double(track)),
            "track_position_ms": .number(Double(trackPositionMs)),
        ])
    }

    /// The chapter a bookmarked moment is in, when the bookmark says.
    public static func title(_ locator: JSON) -> String? {
        guard let title = locator["title"]?.stringValue, !title.isEmpty else { return nil }
        return title
    }

    /// The same locator, naming the chapter it is in (bookmarks carry this).
    public static func naming(_ locator: JSON, chapter: String?) -> JSON {
        guard let chapter, !chapter.isEmpty, case .object(var fields) = locator else { return locator }
        fields["title"] = .string(chapter)
        return .object(fields)
    }

    public static func positionMs(_ locator: JSON) -> Int64? {
        guard locator["type"]?.stringValue == "audio", let v = locator["position_ms"]?.doubleValue else { return nil }
        return Int64(v)
    }
}

/// Several pages of ink in one answer (`GET /api/editions/{id}/ink?pages=`).
public struct InkBatch: Codable, Sendable {
    public struct Page: Codable, Sendable {
        public var page: Int
        public var updatedAt: Millis?
        /// The drawing, base64.
        public var data: String?
        enum CodingKeys: String, CodingKey {
            case page, data
            case updatedAt = "updated_at"
        }
    }
    public var pages: [Page]
    /// Pages asked for that did not fit in this answer.
    public var more: [Int]?
}
