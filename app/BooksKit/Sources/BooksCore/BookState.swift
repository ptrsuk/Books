import Foundation

/// What the user says about a book as a whole: a shelf and a rating.
public struct StateRow: Codable, Equatable, Sendable {
    public var workID: String
    /// "want", "reading", "finished", "dropped", or nil for no shelf.
    public var status: String?
    /// 0.5 to 5 in half stars.
    public var rating: Double?
    public var finishedAt: Millis?
    public var updatedAt: Millis

    public init(workID: String, status: String? = nil, rating: Double? = nil, finishedAt: Millis? = nil, updatedAt: Millis) {
        self.workID = workID
        self.status = status
        self.rating = rating
        self.finishedAt = finishedAt
        self.updatedAt = updatedAt
    }

    enum CodingKeys: String, CodingKey {
        case status, rating
        case workID = "work_id"
        case finishedAt = "finished_at"
        case updatedAt = "updated_at"
    }

    /// The row is replaced as a whole on the server, so every field is sent, nulls included.
    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(workID, forKey: .workID)
        try c.encode(status, forKey: .status)
        try c.encode(rating, forKey: .rating)
        try c.encodeIfPresent(finishedAt, forKey: .finishedAt)
        try c.encode(updatedAt, forKey: .updatedAt)
    }
}

/// Where a book stands.
public enum Shelf: String, CaseIterable, Sendable {
    case want, reading, finished, dropped

    /// The rule in docs/api.md ("Which shelf a book is on"), so the app agrees
    /// with the server without asking it.
    ///
    /// - Parameter positions: the user's positions in the work's editions.
    public static func of(state: StateRow?, positions: [ProgressRow]) -> Shelf? {
        let newest = positions.max { $0.updatedAt < $1.updatedAt }
        let read: Shelf? = newest.flatMap { $0.finished ? .finished : ($0.percent > 0 ? .reading : nil) }
        guard let state, let said = state.status.flatMap(Shelf.init(rawValue:)) else { return read }
        if said == .finished { return .finished }
        // Reading moves a book forward, never back.
        if let newest, newest.updatedAt > state.updatedAt {
            if read == .finished { return .finished }
            if read == .reading, said == .want || said == .dropped { return .reading }
        }
        return said
    }

    /// The place in a book that counts, out of those in its several files: the last one used.
    public static func newest(_ editions: [Edition], _ progress: [String: ProgressRow]) -> (edition: Edition, row: ProgressRow)? {
        editions.compactMap { edition in progress[edition.id].map { (edition, $0) } }.max { $0.1.updatedAt < $1.1.updatedAt }
    }

    public var title: String {
        switch self {
        case .want: return "Want to read"
        case .reading: return "Reading"
        case .finished: return "Finished"
        case .dropped: return "Gave up"
        }
    }
}
