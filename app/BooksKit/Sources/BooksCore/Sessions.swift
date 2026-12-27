import Foundation

/// One unbroken stretch of reading or listening on this device. The server
/// adds these up into the reading stats.
public struct SessionRow: Codable, Equatable, Identifiable, Sendable {
    public var id: String
    public var editionID: String?
    /// "read" or "listen".
    public var kind: String
    public var startedAt: Millis
    /// Time by the clock, pauses left out.
    public var durationMs: Int64
    /// The date on this device when the session began, as 2026-12-15.
    public var day: String
    public var updatedAt: Millis
    public var deleted: Bool
    /// Text on the pages that were timed, and how long they took. Missing from sessions kept by an older version.
    public var chars: Int64?
    public var charsMs: Int64?

    enum CodingKeys: String, CodingKey {
        case id, kind, day, deleted, chars
        case charsMs = "chars_ms"
        case editionID = "edition_id"
        case startedAt = "started_at"
        case durationMs = "duration_ms"
        case updatedAt = "updated_at"
    }
}

/// Turns "the reader just did something" into sessions.
///
/// Call `activity` whenever there is a sign of life: a page turn, or each
/// tick of the player while it plays. Time between two signs counts when
/// they are close together; a longer gap (the book left open, the player
/// paused), another book, or midnight starts a new session.
@MainActor
public final class SessionTracker {
    /// The longest silence that still counts as reading.
    public static let gap: TimeInterval = 5 * 60
    /// How often a growing session is written down, so a crash loses little.
    public static let saveEvery: TimeInterval = 60

    private let db: AppDatabase
    private var current: SessionRow?
    private var lastActivity = Date.distantPast
    private var lastSaved = Date.distantPast

    public init(db: AppDatabase) { self.db = db }

    /// Returns true when the session was written to the database (time to sync).
    @discardableResult
    public func activity(editionID: String, kind: String, now: Date = Date(), calendar: Calendar = .current) -> Bool {
        let day = Self.day(now, calendar)
        let elapsed = now.timeIntervalSince(lastActivity)
        if var session = current, session.editionID == editionID, session.kind == kind, session.day == day,
           elapsed >= 0, elapsed <= Self.gap {
            session.durationMs += Int64(elapsed * 1000)
            current = session
            lastActivity = now
            guard now.timeIntervalSince(lastSaved) >= Self.saveEvery else { return false }
            return save(now)
        }
        // Something changed: close what was open and start afresh.
        let closed = save(lastActivity)
        current = SessionRow(id: UUID().uuidString.lowercased(), editionID: editionID, kind: kind,
                             startedAt: now.millis, durationMs: 0, day: day, updatedAt: now.millis, deleted: false)
        lastActivity = now
        lastSaved = now
        return closed
    }

    /// A page that was read at a steady pace, for words a minute.
    public func pageRead(chars: Int, ms: Double) {
        guard var session = current, session.kind == "read", chars > 0, ms > 0 else { return }
        session.chars = (session.chars ?? 0) + Int64(chars)
        session.charsMs = (session.charsMs ?? 0) + Int64(ms)
        current = session
    }

    /// Writes down the open session (the app is going away, or the book was closed).
    @discardableResult
    public func flush(now: Date = Date()) -> Bool { save(now) }

    private func save(_ now: Date) -> Bool {
        // A session of a second or two is a book opened by mistake.
        guard var session = current, session.durationMs >= 5000 else { return false }
        // The page may have begun before the session did.
        if let timed = session.charsMs, timed > session.durationMs {
            session.chars = (session.chars ?? 0) * session.durationMs / timed
            session.charsMs = session.durationMs
        }
        session.updatedAt = max(now.millis, session.updatedAt + 1)
        current = session
        lastSaved = now
        return (try? db.saveSession(session)) != nil
    }

    public static func dayText(_ date: Date, calendar: Calendar = .current) -> String { day(date, calendar) }

    static func day(_ date: Date, _ calendar: Calendar) -> String {
        let c = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", c.year ?? 1970, c.month ?? 1, c.day ?? 1)
    }
}

/// `GET /api/stats`.
public struct ReadingStats: Codable, Equatable, Sendable {
    public struct Total: Codable, Equatable, Sendable {
        public var readMs: Int64
        public var listenMs: Int64
        public var sessions: Int?
        public var days: Int?
        /// Nil until enough pages were timed, and from servers older than this.
        public var wordsAMinute: Int?
        enum CodingKeys: String, CodingKey { case sessions, days; case wordsAMinute = "words_a_minute"; case readMs = "read_ms"; case listenMs = "listen_ms" }
    }
    public struct Day: Codable, Equatable, Identifiable, Sendable {
        public var day: String
        public var readMs: Int64
        public var listenMs: Int64
        public var id: String { day }
        enum CodingKeys: String, CodingKey { case day; case readMs = "read_ms"; case listenMs = "listen_ms" }
    }
    public struct Book: Codable, Equatable, Sendable {
        public var workID: String?
        public var title: String?
        public var readMs: Int64
        public var listenMs: Int64
        enum CodingKeys: String, CodingKey { case title; case workID = "work_id"; case readMs = "read_ms"; case listenMs = "listen_ms" }
    }
    public struct Streak: Codable, Equatable, Sendable {
        public var current: Int
        public var longest: Int
    }
    public var total: Total
    public var days: [Day]
    public var books: [Book]
    public var streak: Streak?
    /// Nil on servers older than the goals.
    public var goals: ReadingGoals?
}

/// What someone means to read, and how far they are.
public struct ReadingGoals: Codable, Equatable, Sendable {
    public var minutesADay: Int?
    public var booksAYear: Int?
    public var todayMs: Int64
    public var daysMet: Int
    public var booksThisYear: Int
    enum CodingKeys: String, CodingKey {
        case minutesADay = "minutes_a_day", booksAYear = "books_a_year", todayMs = "today_ms", daysMet = "days_met", booksThisYear = "books_this_year"
    }
    public init(minutesADay: Int?, booksAYear: Int?, todayMs: Int64, daysMet: Int, booksThisYear: Int) {
        self.minutesADay = minutesADay
        self.booksAYear = booksAYear
        self.todayMs = todayMs
        self.daysMet = daysMet
        self.booksThisYear = booksThisYear
    }

    public var dayPart: Double { minutesADay.map { min(1, Double(todayMs) / 60_000 / Double(max(1, $0))) } ?? 0 }
    public var yearPart: Double { booksAYear.map { min(1, Double(booksThisYear) / Double(max(1, $0))) } ?? 0 }

    public var dayText: String {
        guard let minutesADay else { return "No goal" }
        let minutes = Int(todayMs / 60_000)
        let run = daysMet > 1 ? " \(daysMet) days in a row." : ""
        return (minutes < minutesADay ? "\(minutes) of \(minutesADay) minutes today." : "Done for today.") + run
    }
    public var yearText: String {
        guard let booksAYear else { return "\(booksThisYear) finished this year" }
        return booksThisYear < booksAYear ? "\(booksThisYear) of \(booksAYear) books this year" : "Reached: \(booksThisYear) books this year"
    }
}
