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

    /// The ordering part of the rule, for rows the server has already
    /// accepted (its clock check is done): does `incoming` replace `stored`?
    public static func wins(incoming: Millis, over stored: Millis?) -> Bool {
        guard let stored else { return true }
        return incoming > stored
    }
}
