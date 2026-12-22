import Foundation

/// How fast this person reads, measured from their own page turns, and what
/// that makes of the text still ahead. The same rules as the web reader's
/// `reader/pace.ts`.
public struct ReadingPace: Codable, Equatable, Sendable {
    /// Characters read, and how long they took.
    public private(set) var chars: Double
    public private(set) var ms: Double

    /// What is assumed before anything is known: 250 words a minute, weighing as much as four pages.
    private static let usualChars = 6000.0
    private static let usualMs = 240_000.0
    /// The latest text counts, up to about a hundred pages of it, so a change of pace shows.
    private static let mostChars = 150_000.0
    /// Slower than this and the book lay open; faster and the pages were only leafed through. Characters a second.
    private static let sensible = 4.0...80.0
    /// A page with less on it says more about turning pages than about reading.
    private static let leastChars = 200.0

    public init(chars: Double = 0, ms: Double = 0) {
        self.chars = chars
        self.ms = ms
    }

    /// Takes in one more page; returns false when that was not reading.
    @discardableResult
    public mutating func read(chars more: Int, ms time: Double) -> Bool {
        let more = Double(more)
        guard more >= Self.leastChars, time > 0, Self.sensible.contains(more * 1000 / time) else { return false }
        chars += more
        ms += time
        let keep = min(1, Self.mostChars / chars)
        chars *= keep
        ms *= keep
        return true
    }

    /// How long it takes to read this much, in milliseconds.
    public func time(for more: Int) -> Double {
        Double(max(0, more)) * (ms + Self.usualMs) / (chars + Self.usualChars)
    }

    /// "4 min left in chapter": no closer than the figure deserves.
    public static func left(ms: Double, in place: String) -> String {
        let minutes = ms / 60_000
        if minutes < 1 { return "Less than a minute left in \(place)" }
        if minutes < 60 { return "\(Int(minutes.rounded())) min left in \(place)" }
        // To five minutes: nobody reads to the minute over hours.
        let rounded = Int((minutes / 5).rounded()) * 5
        let rest = rounded % 60
        return "\(rounded / 60) hr\(rest > 0 ? " \(rest) min" : "") left in \(place)"
    }
}
