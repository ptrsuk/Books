import Foundation

/// Sentence by sentence, where a book and its audiobook say the same thing
/// (docs/alignment.md, format "books-align-1"). The same rules as the web
/// reader's `align/map.ts`, so both switch to the same place.
public struct AlignmentMap: Codable, Equatable, Sendable {
    public struct Resource: Codable, Equatable, Sendable {
        /// A chapter's file; in a PDF each page is one, called `page=12`.
        public var href: String
        /// The length of the chapter's text.
        public var chars: Double
        /// A PDF page's lines: where each starts in the text, then its left,
        /// top, width and height as fractions of the page from its top left.
        public var lines: [[Double]]?
        public init(href: String, chars: Double, lines: [[Double]]? = nil) {
            self.href = href
            self.chars = chars
            self.lines = lines
        }
    }

    public static let format = "books-align-1"
    /// How long a stretch of audio with no matching text is still close enough to jump from: two minutes.
    static let nearMs = 120_000.0

    public var resources: [Resource]
    /// [chapter index, character offset, audio milliseconds], rising in both.
    public var points: [[Double]]
    /// The audiobook is another telling of the book (dramatised, shortened):
    /// long stretches of it are not in the text.
    public var loose: Bool?
    /// Likely places between the points of a loose map, in the same form: for
    /// a close guess, not for marking a sentence.
    public var hints: [[Double]]?

    public init(resources: [Resource], points: [[Double]], loose: Bool? = nil, hints: [[Double]]? = nil) {
        self.resources = resources
        self.points = points
        self.loose = loose
        self.hints = hints
    }

    /// False for a map this app cannot read.
    public var isUsable: Bool { !resources.isEmpty && !points.isEmpty && points.allSatisfy { $0.count >= 3 } }

    /// The index of the last point for which `before` holds, or -1. Points are sorted.
    fileprivate func lastWhere(_ before: ([Double]) -> Bool) -> Int { Self.last(in: points, where: before) }

    private static func last(in points: [[Double]], where before: ([Double]) -> Bool) -> Int {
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
    public init(text: Passage, startMs: Int64, endMs: Int64) {
        self.text = text
        self.startMs = startMs
        self.endMs = endMs
    }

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
        if loose == true, (next?[2] ?? .infinity) - found[2] > Self.sentenceMs {
            // What comes next in the text is not what is said next: one
            // sentence, and then nothing until the two meet again.
            guard Double(ms) - found[2] <= Self.sentenceMs else { return nil }
            return SpokenSentence(text: Passage(href: resource.href, from: Int(found[1]), to: Int(min(end, resource.chars, found[1] + Self.sentenceChars))),
                                  startMs: Int64(found[2]), endMs: Int64(found[2] + Self.sentenceMs))
        }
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

// A PDF, and an audiobook that tells the book differently.
extension AlignmentMap {
    /// About a long sentence, said and written.
    static let sentenceMs = 15_000.0
    static let sentenceChars = 220.0

    /// A PDF's map: its resources are pages.
    public var isPaged: Bool { resources.first?.href.hasPrefix("page=") == true }

    /// Whether a place with nothing matched near it still gets an answer. In a
    /// novel's EPUB, a chapter with no match was left out of the audiobook, and
    /// saying so is right. A page of a PDF, or a stretch of a dramatised
    /// version, lies between two places that did match.
    public var isForgiving: Bool { loose == true || isPaged }

    /// How many characters of the book come before each resource.
    private var starts: [Double] {
        var total = 0.0
        return resources.map { each in
            defer { total += each.chars }
            return total
        }
    }

    /// The points, and the hints that agree with them, in order.
    private var guides: [[Double]] {
        guard let hints = hints?.filter({ $0.count >= 3 && resources.indices.contains(Int($0[0])) }), !hints.isEmpty else { return points }
        return (points + hints).sorted { ($0[2], $0[0], $0[1]) < ($1[2], $1[0], $1[1]) }
    }

    private static func share(_ value: Double, _ from: Double, _ to: Double) -> Double {
        to > from ? min(1, max(0, (value - from) / (to - from))) : 0
    }

    /// When a place is said, judged by the matched sentences on either side of it.
    public func nearAudio(href: String, progression: Double) -> Int64? {
        guard let resource = resourceIndex(href), isUsable else { return nil }
        let starts = starts
        let at = starts[resource] + min(1, max(0, progression)) * resources[resource].chars
        func place(_ point: [Double]) -> Double { starts[min(Int(point[0]), starts.count - 1)] + point[1] }
        let guides = guides
        let index = Self.last(in: guides) { place($0) <= at }
        guard index >= 0 else { return Int64(guides[0][2]) }
        let before = guides[index]
        guard index + 1 < guides.count else { return Int64(before[2]) }
        let after = guides[index + 1]
        return Int64((before[2] + Self.share(at, place(before), place(after)) * (after[2] - before[2])).rounded())
    }

    /// Where in the book a moment falls, judged the same way.
    public func nearBook(ms: Int64) -> BookPlace? {
        guard isUsable else { return nil }
        let starts = starts
        let guides = guides
        let index = Self.last(in: guides) { $0[2] <= Double(ms) }
        let before = guides[max(0, index)]
        let after = index + 1 < guides.count ? guides[index + 1] : before
        guard resources.indices.contains(Int(before[0])), resources.indices.contains(Int(after[0])) else { return nil }
        let from = starts[Int(before[0])] + before[1]
        let at = from + Self.share(Double(ms), before[2], after[2]) * (starts[Int(after[0])] + after[1] - from)
        var resource = Int(before[0])
        while resource < Int(after[0]), starts[resource + 1] <= at { resource += 1 }
        let chars = resources[resource].chars
        return BookPlace(href: resources[resource].href, progression: chars > 0 ? min(1, (at - starts[resource]) / chars) : 0)
    }

    /// Where a stretch of a PDF page's text is on the page, a box for each line.
    public func boxes(of passage: Passage) -> [PageBox] {
        guard let resource = resources.first(where: { $0.href == passage.href }), let lines = resource.lines else { return [] }
        return lines.enumerated().compactMap { index, line in
            guard line.count == 5 else { return nil }
            let end = index + 1 < lines.count ? lines[index + 1].first ?? resource.chars : resource.chars
            let left = Self.share(Double(passage.from), line[0], end)
            let right = Self.share(Double(passage.to), line[0], end)
            return right > left ? PageBox(x: line[1] + left * line[3], y: line[2], width: (right - left) * line[3], height: line[4]) : nil
        }
    }
}

/// Part of a PDF page, as fractions of the page as it is shown, from its top left.
public struct PageBox: Equatable, Sendable {
    public var x, y, width, height: Double
    public init(x: Double, y: Double, width: Double, height: Double) {
        self.x = x
        self.y = y
        self.width = width
        self.height = height
    }

    /// The same on a page that is stored turned by so many degrees clockwise:
    /// fractions of the page before it is turned.
    public func unturned(_ degrees: Int) -> PageBox {
        switch ((degrees % 360) + 360) % 360 {
        case 90: PageBox(x: y, y: 1 - x - width, width: height, height: width)
        case 180: PageBox(x: 1 - x - width, y: 1 - y - height, width: width, height: height)
        case 270: PageBox(x: 1 - y - height, y: x, width: height, height: width)
        default: self
        }
    }
}

/// How a map and a locator name the pages of a PDF: `page=12`.
public enum PageHref {
    public static func number(_ href: String?) -> Int? {
        guard let href, href.hasPrefix("page=") else { return nil }
        return Int(href.dropFirst(5))
    }

    public static func of(_ page: Int) -> String { "page=\(page)" }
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
        // A place in a PDF is a whole page.
        let until = until ?? (map.isPaged ? 1 : nil)
        if let until, let heard, map.heardOnPage(ms: heard, href: href, from: progression, to: until) { return heard }
        if let first = until.flatMap({ map.firstOnPage(href: href, from: progression, to: $0) }) { return first }
        return map.isForgiving ? map.nearAudio(href: href, progression: progression) : map.toAudio(href: href, progression: progression)
    }

    /// Whether the audiobook says words that are on a page, rather than being
    /// near them; nothing is said about this in a plain reading.
    public func says(href: String?, from: Double, until: Double?) -> Bool {
        guard let map, map.isForgiving else { return isExact }
        return href.map { map.firstOnPage(href: $0, from: from, to: until ?? 1) != nil } ?? false
    }

    /// Whether what is said at a moment is in the book, word for word.
    public func isInBook(ms: Int64) -> Bool { map?.toBook(ms: ms) != nil }

    /// How far through the book a place is, for the saved progress.
    public func percent(href: String?, ms: Int64) -> Double? {
        // A PDF is as far on as its page.
        if let map, map.isPaged, let page = PageHref.number(href) { return Double(page - 1) / Double(max(1, map.resources.count)) }
        return durationMs > 0 ? min(1, Double(ms) / Double(durationMs)) : nil
    }

    /// The place in the book of what the audiobook is saying, or nil when it is not in the book.
    public func bookPlace(ms: Int64) -> BookPlace? {
        guard let map else { return RoughMatch.book(anchors, ms: ms, durationMs: durationMs) }
        var place = map.toBook(ms: ms) ?? (map.isForgiving ? map.nearBook(ms: ms) : nil)
        if let found = place { place?.percent = percent(href: found.href, ms: ms) }
        return place
    }

    /// The same place as stored for syncing: a Readium locator.
    public static func locator(_ place: BookPlace) -> JSON? {
        guard let href = place.href else { return nil }
        if let page = PageHref.number(href) {
            var locations: [String: JSON] = ["fragments": .array([.string(href)]), "position": .number(Double(page))]
            if let percent = place.percent {
                locations["progression"] = .number(percent)
                locations["totalProgression"] = .number(percent)
            }
            return .object(["href": .string("publication.pdf"), "type": .string("application/pdf"), "locations": .object(locations)])
        }
        var locations: [String: JSON] = ["progression": .number(place.progression)]
        if let offset = place.offset { locations["textOffset"] = .number(Double(offset)) }
        if let percent = place.percent { locations["totalProgression"] = .number(percent) }
        return .object(["href": .string(href), "type": .string("application/xhtml+xml"), "locations": .object(locations)])
    }

    /// The place a stored locator speaks of.
    public static func place(_ locator: JSON, percent: Double) -> BookPlace {
        if locator["type"]?.stringValue == "application/pdf" {
            var page = locator["locations"]?["position"]?.intValue
            if case .array(let fragments)? = locator["locations"]?["fragments"] {
                page = fragments.lazy.compactMap { PageHref.number($0.stringValue) }.first ?? page
            }
            return BookPlace(href: page.map(PageHref.of), progression: 0, percent: percent)
        }
        return BookPlace(href: locator["href"]?.stringValue.map { String($0.prefix { $0 != "#" }) },
                  progression: locator["locations"]?["progression"]?.doubleValue ?? 0,
                  offset: locator["locations"]?["textOffset"]?.intValue, percent: percent)
    }
}
