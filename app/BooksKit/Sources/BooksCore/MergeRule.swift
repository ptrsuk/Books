import Foundation

/// The sync merge rule from docs/api.md, pinned by shared/sync-vectors.json.
/// The server is the judge; the app uses the same rule when it applies pulled
/// rows to its local copy, so both always agree on which row wins.
public enum MergeRule {
    public static let maxFutureMs: Millis = 86_400_000

    public enum Decision: Equatable, Sendable {
        case applied
        case stale
        case rejected(reason: String)
    }

    public static func decide(storedUpdatedAt: Millis?, incomingUpdatedAt: Millis, now: Millis) -> Decision {
        if incomingUpdatedAt < 0 { return .rejected(reason: "invalid_timestamp") }
        if incomingUpdatedAt > now + maxFutureMs { return .rejected(reason: "clock_too_far_ahead") }
        guard let stored = storedUpdatedAt else { return .applied }
        return incomingUpdatedAt > stored ? .applied : .stale
    }

    /// A row dated later than this was written under a wrong clock.
    public static func futureLimit(now: Millis) -> Millis { now + maxFutureMs - 5 * 60_000 }

    /// The time to hold a local row to when a pulled row is weighed against
    /// it. A row that is not waiting to be sent and is dated in this device's
    /// own future never reached the server, so it does not stand in the way
    /// of what the server holds.
    public static func standing(updatedAt: Millis?, waiting: Bool, now: Millis) -> Millis? {
        guard let updatedAt else { return nil }
        if !waiting, updatedAt > futureLimit(now: now) { return nil }
        return updatedAt
    }

    /// The ordering part of the rule, for rows the server has already
    /// accepted (its clock check is done): does `incoming` replace `stored`?
    public static func wins(incoming: Millis, over stored: Millis?) -> Bool {
        guard let stored else { return true }
        return incoming > stored
    }
}
