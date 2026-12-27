import Foundation

/// What the phone tells the watch: the audiobook that is open, and the ones
/// that can be carried on with. Also compiled into the watch app, so it uses
/// nothing but Foundation.
public struct WatchState: Codable, Equatable, Sendable {
    public struct Playing: Codable, Equatable, Sendable {
        public var title: String
        public var chapter: String?
        public var isPlaying: Bool
        public var rate: Double
        /// Where the book was at `at`, and what the chapter spans.
        public var positionMs: Int64
        public var startMs: Int64
        public var endMs: Int64
        public var at: Date
        /// When the sleep timer stops the book.
        public var sleepAt: Date?
        public var sleepsAtChapterEnd: Bool

        public init(title: String, chapter: String?, isPlaying: Bool, rate: Double, positionMs: Int64,
                    startMs: Int64, endMs: Int64, at: Date, sleepAt: Date? = nil, sleepsAtChapterEnd: Bool = false) {
            self.title = title
            self.chapter = chapter
            self.isPlaying = isPlaying
            self.rate = rate
            self.positionMs = positionMs
            self.startMs = startMs
            self.endMs = endMs
            self.at = at
            self.sleepAt = sleepAt
            self.sleepsAtChapterEnd = sleepsAtChapterEnd
        }

        /// Where the book is now: the watch counts along by itself.
        public func position(at now: Date) -> Int64 {
            guard isPlaying else { return positionMs }
            let gone = max(0, now.timeIntervalSince(at)) * rate * 1000
            return max(positionMs, min(endMs, positionMs + Int64(gone)))
        }

        /// How much of the chapter has been heard, from 0 to 1.
        public func part(at now: Date) -> Double {
            guard endMs > startMs else { return 0 }
            return min(1, max(0, Double(position(at: now) - startMs) / Double(endMs - startMs)))
        }

        /// What is left of the chapter, at the speed it plays: "12:05".
        public func timeLeft(at now: Date) -> String {
            let seconds = Int(Double(max(0, endMs - position(at: now))) / 1000 / max(rate, 0.1))
            let (h, m, s) = (seconds / 3600, seconds / 60 % 60, seconds % 60)
            return h > 0 ? String(format: "%d:%02d:%02d", h, m, s) : String(format: "%d:%02d", m, s)
        }

        /// Whether the watch would show the wrong thing if it were not told of `other`.
        public func differs(from other: Playing) -> Bool {
            var same = other
            (same.positionMs, same.at) = (positionMs, at)
            return same != self || abs(other.position(at: other.at) - position(at: other.at)) > 3000
        }
    }

    public struct Item: Codable, Equatable, Identifiable, Sendable {
        public var id: String
        public var title: String
        public var author: String
        public var percent: Int

        public init(id: String, title: String, author: String, percent: Int) {
            self.id = id
            self.title = title
            self.author = author
            self.percent = percent
        }
    }

    public var signedIn: Bool
    public var playing: Playing?
    public var going: [Item]
    /// A small JPEG of the open book's cover.
    public var cover: Data?

    public init(signedIn: Bool, playing: Playing? = nil, going: [Item] = [], cover: Data? = nil) {
        self.signedIn = signedIn
        self.playing = playing
        self.going = going
        self.cover = cover
    }

    /// Whether the watch has to be told of `other`: not when only time has passed.
    public func differs(from other: WatchState) -> Bool {
        if signedIn != other.signedIn || going != other.going || cover != other.cover { return true }
        switch (playing, other.playing) {
        case (nil, nil): return false
        case (let mine?, let theirs?): return mine.differs(from: theirs)
        default: return true
        }
    }

    private static let key = "state"
    public var message: [String: Any] { [Self.key: (try? JSONEncoder().encode(self)) ?? Data()] }
    public init?(message: [String: Any]) {
        guard let data = message[Self.key] as? Data,
              let state = try? JSONDecoder().decode(WatchState.self, from: data) else { return nil }
        self = state
    }
}

/// What the watch asks the phone to do.
public enum WatchCommand: Codable, Equatable, Sendable {
    /// Nothing but an answer with how things stand.
    case look
    case play, pause, back, forward, previousChapter, nextChapter
    /// Carry on with this audiobook.
    case open(String)
    /// Stop after so many minutes; nil takes the timer away.
    case sleep(Int?)
    case sleepAtChapterEnd

    private static let key = "command"
    public var message: [String: Any] { [Self.key: (try? JSONEncoder().encode(self)) ?? Data()] }
    public init?(message: [String: Any]) {
        guard let data = message[Self.key] as? Data,
              let command = try? JSONDecoder().decode(WatchCommand.self, from: data) else { return nil }
        self = command
    }
}
