import Foundation

/// Sentence by sentence, where a book and its audiobook say the same thing
/// (docs/alignment.md, format "books-align-1"). The same rules as the web
/// reader's `align/map.ts`, so both switch to the same place.
public struct AlignmentMap: Codable, Equatable, Sendable {
    public struct Resource: Codable, Equatable, Sendable {
        public var href: String
        /// The length of the chapter's text.
        public var chars: Double
        public init(href: String, chars: Double) {
            self.href = href
            self.chars = chars
        }
    }

    public static let format = "books-align-1"
    /// How long a stretch of audio with no matching text is still close enough to jump from: two minutes.
    static let nearMs = 120_000.0

    public var resources: [Resource]
    /// [chapter index, character offset, audio milliseconds], rising in both.
    public var points: [[Double]]

    public init(resources: [Resource], points: [[Double]]) {
        self.resources = resources
        self.points = points
    }

    /// False for a map this app cannot read.
    public var isUsable: Bool { !resources.isEmpty && !points.isEmpty && points.allSatisfy { $0.count >= 3 } }

    /// The index of the last point for which `before` holds, or -1. Points are sorted.
    fileprivate func lastWhere(_ before: ([Double]) -> Bool) -> Int {
        var low = 0
        var high = points.count
        while low < high {
            let middle = (low + high) / 2
            if before(points[middle]) { low = middle + 1 } else { high = middle }
        }
        return low - 1
    }

    fileprivate func point(_ index: Int) -> [Double]? { points.indices.contains(index) ? points[index] : nil }

    public func resourceIndex(_ href: String) -> Int? {
        resources.firstIndex { $0.href == href } ?? resources.firstIndex { ChapterHref.same($0.href, href) }
    }

    /// When a place in the book is spoken, or nil when that chapter was not narrated.
    public func toAudio(href: String, progression: Double) -> Int64? {
        guard let resource = resourceIndex(href) else { return nil }
        let r = Double(resource)
        let offset = min(1, max(0, progression)) * resources[resource].chars
        // A little slack, so the sentence at the very top of the page counts.
        let index = lastWhere { $0[0] < r || ($0[0] == r && $0[1] <= offset + 1) }
        if let found = point(index), found[0] == r { return Int64(found[2]) }
        // Above the chapter's first matched sentence: start there.
        if let next = point(index + 1), next[0] == r { return Int64(next[2]) }
        return nil
    }

    /// When the first sentence that begins on a page is spoken; `from` and `to`
    /// are the page's ends as fractions of the chapter. A sentence run over from
    /// the page before would take the listener, and their way back, to that page.
    public func firstOnPage(href: String, from: Double, to: Double) -> Int64? {
        guard let resource = resourceIndex(href) else { return nil }
        let r = Double(resource)
        let chars = resources[resource].chars
        let index = lastWhere { $0[0] < r || ($0[0] == r && $0[1] < from * chars - 1) } + 1
        guard let found = point(index), found[0] == r, found[1] < to * chars else { return nil }
        return Int64(found[2])
    }

    /// Whether the words said at a moment are on a page. Then listening goes on
    /// from that moment rather than hearing the page again from its top.
    public func heardOnPage(ms: Int64, href: String, from: Double, to: Double) -> Bool {
        guard let said = toBook(ms: ms), let index = resourceIndex(href), said.href == resources[index].href, let offset = said.offset else { return false }
        let chars = resources[index].chars
        return Double(offset) >= from * chars - 1 && Double(offset) < to * chars
    }

    /// The sentence being spoken, or nil when the audio there is not in the book.
    public func toBook(ms: Int64) -> BookPlace? {
        let at = Double(ms)
        let index = lastWhere { $0[2] <= at }
        var found = point(index)
        if found == nil, let next = point(index + 1), next[2] - at <= Self.nearMs { found = next }
        guard let found, at - found[2] <= Self.nearMs, found[0] >= 0, resources.indices.contains(Int(found[0])) else { return nil }
        let resource = resources[Int(found[0])]
        return BookPlace(href: resource.href, progression: resource.chars > 0 ? min(1, found[1] / resource.chars) : 0, offset: Int(found[1]))
    }
}

/// A stretch of one chapter's text.
public struct Passage: Equatable, Sendable {
    public var href: String
    public var from: Int
    public var to: Int
    public init(href: String, from: Int, to: Int) {
        self.href = href
        self.from = from
        self.to = to
    }
}

/// A sentence of the book, and when it is spoken.
public struct SpokenSentence: Equatable, Sendable {
    public var text: Passage
    public var startMs: Int64
    public var endMs: Int64

    /// The character being said at a moment, so that a sentence running over
    /// the foot of the page turns it part way through.
    public func character(at ms: Int64) -> Int {
        let through = min(0.98, max(0, Double(ms - startMs) / Double(max(1, endMs - startMs))))
        return text.from + Int(Double(text.to - text.from) * through)
    }
}

extension AlignmentMap {
    /// The sentence being spoken, or nil where the audio has no text nearby.
    public func sentence(at ms: Int64) -> SpokenSentence? {
        let index = lastWhere { $0[2] <= Double(ms) }
        guard let found = point(index), Double(ms) - found[2] <= Self.nearMs, resources.indices.contains(Int(found[0])) else { return nil }
        let resource = resources[Int(found[0])]
        let next = point(index + 1)
        let end = next?[0] == found[0] ? next![1] : resource.chars
        return SpokenSentence(text: Passage(href: resource.href, from: Int(found[1]), to: Int(end)),
                              startMs: Int64(found[2]), endMs: Int64(next?[2] ?? found[2] + 10_000))
    }

    /// The text said between two moments, whole sentences, chapter by chapter;
    /// empty when none of it is in the book.
    public func heard(from startMs: Int64, to endMs: Int64) -> [Passage] {
        var passages: [Passage] = []
        func add(_ sentence: SpokenSentence) {
            if let last = passages.last, last.href == sentence.text.href {
                passages[passages.count - 1].to = max(last.to, sentence.text.to)
            } else {
                passages.append(sentence.text)
            }
        }
        if let first = sentence(at: startMs) { add(first) }
        var index = lastWhere { $0[2] <= Double(startMs) } + 1
        while let next = point(index), next[2] <= Double(endMs) {
            if let found = sentence(at: Int64(next[2])) { add(found) }
            index += 1
        }
        return passages.filter { $0.to > $0.from }
    }
}

/// A place in a book, as a fraction of a chapter's text.
public struct BookPlace: Equatable, Sendable {
    /// Nil when only how far through the whole book is known.
    public var href: String?
    public var progression: Double
    /// The exact character in the chapter's text, when known.
    public var offset: Int?
    /// How far through the whole book.
    public var percent: Double?

    public init(href: String?, progression: Double, offset: Int? = nil, percent: Double? = nil) {
        self.href = href
        self.progression = progression
        self.offset = offset
        self.percent = percent
    }
}

enum ChapterHref {
    /// The same file, however its address is escaped and whatever part of it is meant.
    static func same(_ a: String, _ b: String) -> Bool { plain(a) == plain(b) }
    static func plain(_ href: String) -> String {
        let file = String(href.prefix { $0 != "#" })
        return file.removingPercentEncoding ?? file
    }
}

/// Switching between a book and its audiobook when nobody has lined the two
/// up. Chapters are paired by name or number and the place is taken in
/// proportion within the chapter; where none pair, over the whole book. The
/// same rules as the web reader's `align/estimate.ts`.
public enum RoughMatch {
    public struct Anchor: Equatable, Sendable {
        /// The chapter's file in the book.
        public var href: String
        public var startMs: Int64
        public var endMs: Int64
    }

    private static let words = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve",
                                "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty"]

    static func roman(_ text: String) -> Int? {
        guard !text.isEmpty, text.range(of: "^(c{0,3})(xc|xl|l?x{0,3})(ix|iv|v?i{0,3})$", options: .regularExpression) != nil else { return nil }
        let values: [Character: Int] = ["i": 1, "v": 5, "x": 10, "l": 50, "c": 100]
        let digits = text.compactMap { values[$0] }
        return digits.indices.reduce(0) { total, at in
            total + (at + 1 < digits.count && digits[at] < digits[at + 1] ? -digits[at] : digits[at])
        }
    }

    /// A chapter's name without case, accents and punctuation, and its number if it says one.
    static func key(_ title: String?) -> (name: String, number: Int?) {
        let folded = (title ?? "").folding(options: [.diacriticInsensitive, .caseInsensitive, .widthInsensitive], locale: Locale(identifier: "en"))
            .lowercased()
            .replacingOccurrences(of: "['’]", with: "", options: .regularExpression)
        var parts = folded.split { !$0.isLetter && !$0.isNumber }.map(String.init)
        let plain = parts.joined(separator: " ")
        guard let first = parts.first else { return (plain, nil) }
        let said: String
        if first == "chapter" || first == "ch", parts.count > 1 {
            said = parts[1]
            parts.removeFirst(2)
        } else if first.allSatisfy(\.isNumber) {
            said = first
            parts.removeFirst()
        } else {
            return (plain, nil)
        }
        guard let number = Int(said) ?? words.firstIndex(of: said).map({ $0 + 1 }) ?? roman(said) else { return (plain, nil) }
        return (parts.joined(separator: " "), number)
    }

    /// The chapters found in both, in the order both have them.
    public static func anchors(book: Edition, audio: Edition) -> [Anchor] {
        let pages = (book.chapters ?? []).filter { !($0.href ?? "").isEmpty }
        let spoken = (audio.chapters ?? []).filter { $0.startMs != nil }.sorted { $0.startMs! < $1.startMs! }
        let files = pages.map { String($0.href!.prefix { $0 != "#" }) }
        let written = pages.map { key($0.title) }
        let heard = spoken.map { key($0.title) }
        func only<T: Equatable>(_ values: [T], _ value: T) -> Int? {
            guard let first = values.firstIndex(of: value), first == values.lastIndex(of: value) else { return nil }
            return first
        }
        var found: [Anchor] = []
        var after = -1
        for (index, each) in heard.enumerated() {
            var at: Int?
            if !each.name.isEmpty, only(heard.map(\.name), each.name) != nil { at = only(written.map(\.name), each.name) }
            // Numbers start again in each part of some books, so only a number used once counts.
            if at == nil, let number = each.number, only(heard.map(\.number), number) != nil { at = only(written.map(\.number), number) }
            // Several chapters in one file cannot be told apart by how far through the file one is.
            guard let at, at > after, only(files, files[at]) != nil else { continue }
            after = at
            let start = spoken[index].startMs!
            let next = index + 1 < spoken.count ? spoken[index + 1].startMs : nil
            found.append(Anchor(href: files[at], startMs: start, endMs: next ?? audio.durationMs ?? start))
        }
        return found
    }

    private static func within(_ value: Double) -> Double { min(1, max(0, value)) }

    public static func audio(_ anchors: [Anchor], href: String?, progression: Double, percent: Double, durationMs: Int64) -> Int64 {
        if let href, let anchor = anchors.first(where: { ChapterHref.same($0.href, href) }) {
            return anchor.startMs + Int64((within(progression) * Double(anchor.endMs - anchor.startMs)).rounded())
        }
        return Int64((within(percent) * Double(durationMs)).rounded())
    }

    public static func book(_ anchors: [Anchor], ms: Int64, durationMs: Int64) -> BookPlace {
        let percent = durationMs > 0 ? within(Double(ms) / Double(durationMs)) : 0
        if let anchor = anchors.first(where: { ms >= $0.startMs && ms < $0.endMs }) {
            return BookPlace(href: anchor.href, progression: within(Double(ms - anchor.startMs) / Double(anchor.endMs - anchor.startMs)), percent: percent)
        }
        return BookPlace(href: nil, progression: 0, percent: percent)
    }
}

/// One title in two forms: a book and its audiobook, and how to get from a
/// place in one to the same place in the other.
public struct ReadListenPair: Sendable {
    public var bookID: String
    public var audioID: String
    /// Sentence by sentence, when the two have been lined up.
    public var map: AlignmentMap?
    public var anchors: [RoughMatch.Anchor]
    public var durationMs: Int64

    public init(bookID: String, audioID: String, map: AlignmentMap? = nil, anchors: [RoughMatch.Anchor] = [], durationMs: Int64 = 0) {
        self.bookID = bookID
        self.audioID = audioID
        self.map = map
        self.anchors = anchors
        self.durationMs = durationMs
    }

    public var isExact: Bool { map != nil }

    /// When the audiobook says what is at a place, or nil when it leaves this
    /// part out. `until` is the foot of the page, when a page is meant, and
    /// `heard` where listening was left, which is gone on from if it is on that page.
    public func audioMs(at place: BookPlace, until: Double? = nil, heard: Int64? = nil) -> Int64? {
        guard let map else {
            return RoughMatch.audio(anchors, href: place.href, progression: place.progression, percent: place.percent ?? 0, durationMs: durationMs)
        }
        guard let href = place.href else { return nil }
        var progression = place.progression
        if let offset = place.offset, let index = map.resourceIndex(href), map.resources[index].chars > 0 {
            progression = Double(offset) / map.resources[index].chars
        }
        if let until, let heard, map.heardOnPage(ms: heard, href: href, from: progression, to: until) { return heard }
        return until.flatMap { map.firstOnPage(href: href, from: progression, to: $0) } ?? map.toAudio(href: href, progression: progression)
    }

    /// The place in the book of what the audiobook is saying, or nil when it is not in the book.
    public func bookPlace(ms: Int64) -> BookPlace? {
        guard let map else { return RoughMatch.book(anchors, ms: ms, durationMs: durationMs) }
        var place = map.toBook(ms: ms)
        if durationMs > 0 { place?.percent = min(1, Double(ms) / Double(durationMs)) }
        return place
    }

    /// The same place as stored for syncing: a Readium locator.
    public static func locator(_ place: BookPlace) -> JSON? {
        guard let href = place.href else { return nil }
        var locations: [String: JSON] = ["progression": .number(place.progression)]
        if let offset = place.offset { locations["textOffset"] = .number(Double(offset)) }
        if let percent = place.percent { locations["totalProgression"] = .number(percent) }
        return .object(["href": .string(href), "type": .string("application/xhtml+xml"), "locations": .object(locations)])
    }

    /// The place a stored locator speaks of.
    public static func place(_ locator: JSON, percent: Double) -> BookPlace {
        BookPlace(href: locator["href"]?.stringValue.map { String($0.prefix { $0 != "#" }) },
                  progression: locator["locations"]?["progression"]?.doubleValue ?? 0,
                  offset: locator["locations"]?["textOffset"]?.intValue, percent: percent)
    }
}
