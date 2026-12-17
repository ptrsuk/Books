import Foundation

/// When another device moves a book that is open here, the reader is asked
/// whether to follow. The rules match the web reader's (web/src/sync/offers.ts):
///
/// - "Stay here" is remembered for that device for a quarter of an hour.
/// - One offer at a time: a later move replaces the place the offer goes to.
/// - A move that arrives while the app is out of sight waits until it is
///   looked at again.
public struct JumpOfferGate: Sendable {
    public static let quietAfterNo: TimeInterval = 15 * 60

    public enum Verdict: Equatable, Sendable { case ask, declined, hidden }

    private var declined: [String: Date] = [:]
    private var held: ProgressRow?

    public init() {}

    /// What to do with a move by another device right now.
    public mutating func offer(_ row: ProgressRow, active: Bool, now: Date = Date()) -> Verdict {
        if let no = declined[row.deviceID ?? ""], now.timeIntervalSince(no) < Self.quietAfterNo { return .declined }
        guard active else {
            held = row
            return .hidden
        }
        return .ask
    }

    /// The reader said "Stay here" to a move by this device.
    public mutating func decline(device: String?, now: Date = Date()) {
        declined[device ?? ""] = now
    }

    /// The app is in sight again: the move that waited, if it is still wanted.
    public mutating func takeHeld(now: Date = Date()) -> ProgressRow? {
        defer { held = nil }
        guard let held, offer(held, active: true, now: now) == .ask else { return nil }
        return held
    }

    /// The book was closed, or the reader got there some other way.
    public mutating func forgetHeld() { held = nil }

    /// Says which way the other device went, so "Jump" is not a leap in the dark.
    public static func detail(ahead: Bool, listening: Bool) -> String {
        ahead ? "You \(listening ? "listened" : "read") further on another device."
              : "Another device is at an earlier place."
    }
}
