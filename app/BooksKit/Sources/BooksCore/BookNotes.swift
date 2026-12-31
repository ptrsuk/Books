import Foundation

// What the server found in a book by reading it ahead, and how much of that
// may be shown: only what lies before the page the reader is on. The notes
// tell the whole book, its end too, so everything on screen comes through
// here first. The same rules as the web reader's `ai/notes.ts`.

/// A place as the server knows it.
public struct BookSpot: Codable, Equatable, Sendable {
    public var href: String?
    public var offset: Int?
    public var progression: Double?
    public var percent: Double?
    public var audioMs: Int64?

    public init(href: String? = nil, offset: Int? = nil, progression: Double? = nil, percent: Double? = nil, audioMs: Int64? = nil) {
        self.href = href
        self.offset = offset
        self.progression = progression
        self.percent = percent
        self.audioMs = audioMs
    }

    enum CodingKeys: String, CodingKey {
        case href, offset, progression, percent
        case audioMs = "audio_ms"
    }
}

/// Where the reader is: the page they see, or the moment they hear.
public struct ReadSoFar: Equatable, Sendable {
    public var page: BookSpot
    public var end: BookSpot
    /// Where the chapter begins.
    public var chapter: BookSpot?

    public init(page: BookSpot, end: BookSpot, chapter: BookSpot? = nil) {
        self.page = page
        self.end = end
        self.chapter = chapter
    }
}

public enum ReadAheadState: String, Codable, Sendable {
    case queued, running, done, failed
    public init(from decoder: Decoder) throws {
        self = Self(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .failed
    }
    public var isWorking: Bool { self == .queued || self == .running }
}

public struct BookNotes: Codable, Equatable, Sendable {
    /// A section of the book and the characters into it; for an audiobook 0 and milliseconds.
    public struct Spot: Codable, Equatable, Comparable, Sendable {
        public var section: Int
        public var at: Int
        public init(_ section: Int, _ at: Int) {
            self.section = section
            self.at = at
        }
        public init(from decoder: Decoder) throws {
            var list = try decoder.unkeyedContainer()
            section = try list.decode(Int.self)
            at = try list.decode(Int.self)
        }
        public func encode(to encoder: Encoder) throws {
            var list = encoder.unkeyedContainer()
            try list.encode(section)
            try list.encode(at)
        }
        public static func < (a: Spot, b: Spot) -> Bool { (a.section, a.at) < (b.section, b.at) }
    }

    /// Something said, and the part of the book it was found in.
    public struct Noted: Codable, Equatable, Sendable {
        public var part: Int
        public var text: String
    }

    public struct Tie: Codable, Equatable, Sendable {
        public var part: Int
        public var to: Int
        public var how: String
    }

    public struct Part: Codable, Equatable, Sendable {
        public var start: Spot
        public var end: Spot
        public var summary: String
    }

    public struct Name: Codable, Equatable, Sendable {
        public var id: Int
        public var kind: String
        public var names: [Noted]
        public var called: [Noted]
        public var notes: [Noted]
        public var ties: [Tie]
        public var seen: [Spot]
        /// For each of those, the part that tells whose name it is.
        public var seenFrom: [Int]?
        enum CodingKeys: String, CodingKey {
            case id, kind, names, called, notes, ties, seen
            case seenFrom = "seen_from"
        }
    }

    /// The edition whose text was read.
    public var source: String
    public var audio: Bool
    public var model: String
    public var state: ReadAheadState
    public var done: Int
    public var total: Int
    public var sections: [String]
    public var parts: [Part]
    public var names: [Name]
}

/// Somebody or somewhere in the book, as far as it has been read.
public struct BookName: Equatable, Identifiable, Sendable {
    public enum Kind: String, CaseIterable, Sendable { case person, place, other }
    public struct Tie: Equatable, Identifiable, Sendable {
        public var id: Int
        public var name: String
        public var how: String
    }

    public var id: Int
    public var kind: Kind
    public var name: String
    /// Other ways they are called.
    public var also: [String]
    public var notes: [String]
    public var ties: [Tie]
    /// Named on the page being read.
    public var onPage: Bool
    /// How often they were named so far.
    public var seen: Int
    public var first: BookSpot?
    /// The last time before the page being read.
    public var last: BookSpot?
}

/// What happened in a few pages, and where they begin.
public struct ToldPart: Equatable, Sendable {
    public var text: String
    public var from: BookSpot
}

extension BookNotes {
    /// Where a place is in the notes' own counting, or nil when they do not cover it.
    public func spot(of place: BookSpot) -> Spot? {
        if audio { return place.audioMs.map { Spot(0, Int($0)) } }
        guard let href = place.href.map(Self.plain),
              let section = sections.firstIndex(where: { Self.plain($0) == href }) else { return nil }
        if let offset = place.offset { return Spot(section, offset) }
        // The size of a section is not in the notes; all of it is all of it.
        return Spot(section, (place.progression ?? 0) >= 1 ? .max : 0)
    }

    private static func plain(_ href: String) -> String {
        let file = href.split(separator: "#", maxSplits: 1, omittingEmptySubsequences: false).first.map(String.init) ?? href
        // A PDF's places are nothing but what comes after the mark in other links.
        return file.removingPercentEncoding ?? file
    }

    /// How many parts of the book lie wholly before a place.
    public func partsBefore(_ spot: Spot) -> Int {
        parts.firstIndex { $0.end > spot } ?? parts.count
    }

    private func place(_ spot: Spot) -> BookSpot {
        if audio { return BookSpot(audioMs: Int64(spot.at)) }
        return BookSpot(href: sections.indices.contains(spot.section) ? sections[spot.section] : nil, offset: spot.at)
    }

    /// Everyone and everywhere met so far, the most named first.
    public func people(at here: ReadSoFar) -> [BookName] {
        guard let until = spot(of: here.end) else { return [] }
        let from = spot(of: here.page) ?? until
        let known = partsBefore(until)
        func told(_ list: [Noted]) -> [String] { list.filter { $0.part < known }.map(\.text) }
        let nameOf = Dictionary(names.compactMap { each in told(each.names).last.map { (each.id, $0) } }, uniquingKeysWith: { a, _ in a })
        let found = names.compactMap { each -> BookName? in
            guard let name = nameOf[each.id] else { return nil }
            // That the stranger is Tom Hale must not show before it is told.
            let seen = each.seen.enumerated().filter { at, spot in
                guard spot < until else { return false }
                guard let from = each.seenFrom, from.indices.contains(at) else { return true }
                return from[at] < known
            }.map(\.element)
            var ties: [BookName.Tie] = []
            for tie in each.ties where tie.part < known && tie.to != each.id {
                guard let other = nameOf[tie.to] else { continue }
                let now = BookName.Tie(id: tie.to, name: other, how: tie.how)
                // What was said last stands.
                if let at = ties.firstIndex(where: { $0.id == tie.to }) { ties[at] = now } else { ties.append(now) }
            }
            let words = " " + NameText.words(name).joined(separator: " ") + " "
            var also: [String] = []
            // "Marta" goes without saying beside "Marta Quill".
            for other in told(each.called) where !also.contains(other) && !words.contains(" " + NameText.words(other).joined(separator: " ") + " ") {
                also.append(other)
            }
            return BookName(id: each.id, kind: BookName.Kind(rawValue: each.kind) ?? .other, name: name, also: also,
                            notes: told(each.notes), ties: ties, onPage: seen.last.map { $0 >= from } ?? false, seen: seen.count,
                            first: seen.first.map(place), last: seen.last { $0 < from }.map(place))
        }
        return found.enumerated().sorted { ($1.element.seen, $0.offset) < ($0.element.seen, $1.offset) }.map(\.element)
    }

    /// What happened in this chapter up to this page, in order and no more than the last
    /// few parts of it; in its first pages, the last thing before it.
    public func lately(at here: ReadSoFar) -> (inChapter: Bool, told: [String]) {
        guard let until = spot(of: here.end) else { return (false, []) }
        let read = parts.prefix(partsBefore(until)).filter { !$0.summary.isEmpty }
        // A part that is mostly of the chapter before is not of this one.
        let inside = here.chapter.flatMap(spot(of:)).map { from in read.filter { $0.start >= from } } ?? []
        return inside.isEmpty ? (false, read.suffix(1).map(\.summary)) : (true, inside.suffix(3).map(\.summary))
    }

    /// Those named on the page being read, in the order they come there.
    public func onPage(_ people: [BookName], at here: ReadSoFar) -> [BookName] {
        guard let from = spot(of: here.page) else { return [] }
        let first = Dictionary(names.compactMap { each in each.seen.first { $0 >= from }.map { (each.id, $0) } }, uniquingKeysWith: { a, _ in a })
        return people.filter { $0.onPage && first[$0.id] != nil }.sorted { first[$0.id]! < first[$1.id]! }
    }

    /// Somebody named in a chapter: where, and what they may be called there.
    public struct NameMark: Codable, Equatable, Sendable {
        public var id: Int
        public var at: Int
        public var words: [String]
    }

    /// The people met so far, where they are named in the chapter being read: once a page or so for each.
    public func names(in end: BookSpot) -> [NameMark] {
        guard !audio, let until = spot(of: end) else { return [] }
        let known = partsBefore(until)
        var marks: [NameMark] = []
        for each in names where each.kind == "person" && each.names.contains(where: { $0.part < known }) {
            // "The widow" is no name to anybody; "the Duke" is, but for its first word.
            var words: [String] = []
            for name in each.called + each.names where name.part < known {
                let bare = name.text.replacingOccurrences(of: "^(?:the|an?)\\s+", with: "", options: [.regularExpression, .caseInsensitive])
                if bare.first?.isUppercase == true, !words.contains(bare) { words.append(bare) }
            }
            guard !words.isEmpty else { continue }
            var last = -Self.apart
            for (index, spot) in each.seen.enumerated() where spot.section == until.section && spot.at - last >= Self.apart {
                if let from = each.seenFrom, from.indices.contains(index), from[index] >= known { continue }
                last = spot.at
                marks.append(NameMark(id: each.id, at: spot.at, words: words))
            }
        }
        return marks.sorted { ($0.at, $0.id) < ($1.at, $1.id) }
    }

    /// A name stands underlined about once a page, not every time.
    private static let apart = 1500

    /// What happened in each part that has been read, the latest first.
    public func story(at end: BookSpot) -> [ToldPart] {
        guard let until = spot(of: end) else { return [] }
        return parts.prefix(partsBefore(until)).filter { !$0.summary.isEmpty }
            .map { ToldPart(text: $0.summary, from: place($0.start)) }.reversed()
    }
}

public enum NameText {
    private static let titles: Set<String> = ["mr", "mrs", "miss", "ms", "dr", "sir", "lady", "lord", "the", "a", "an", "old", "young"]

    static func words(_ text: String) -> [String] {
        text.precomposedStringWithCanonicalMapping.lowercased()
            .replacingOccurrences(of: "[’']s?(?=[^\\p{L}\\p{N}]|$)", with: "", options: .regularExpression)
            .components(separatedBy: CharacterSet.letters.union(.decimalDigits).union(.nonBaseCharacters).inverted)
            .filter { !$0.isEmpty }
    }

    /// Selected words without the marks around them, if they could be a name to ask about:
    /// a few words, not a sentence.
    public static func name(in selected: String) -> String? {
        let text = selected.trimmingCharacters(in: CharacterSet.letters.union(.decimalDigits).union(.nonBaseCharacters).inverted)
        return !text.isEmpty && text.count <= 60 && (1...6).contains(words(text).count) ? text : nil
    }

    /// The people a name may mean: one, or all who are called that.
    public static func called(_ text: String, among people: [BookName]) -> [BookName] {
        let asked = words(text).joined(separator: " ")
        guard !asked.isEmpty else { return [] }
        func names(_ person: BookName) -> [String] { ([person.name] + person.also).map { words($0).joined(separator: " ") } }
        let exact = people.filter { names($0).contains(asked) }
        if !exact.isEmpty { return exact }
        func bare(_ words: String) -> String { words.split(separator: " ").filter { !titles.contains(String($0)) }.joined(separator: " ") }
        let core = bare(asked)
        guard !core.isEmpty else { return [] }
        let same = people.filter { names($0).contains { bare($0) == core } }
        if !same.isEmpty { return same }
        // Only the last name was pointed at, or a word more than the name.
        return people.filter { names($0).contains { name in
            let name = bare(name)
            return !name.isEmpty && (" \(name) ".contains(" \(core) ") || " \(core) ".contains(" \(name) "))
        } }
    }
}

// MARK: Asking

public struct AiAnswer: Codable, Equatable, Sendable {
    /// A passage the answer rests on.
    public struct Place: Codable, Equatable, Sendable {
        public var number: Int
        public var text: String
        public var href: String?
        public var offset: Int?
        public var progression: Double?
        public var percent: Double?
        public var audioMs: Int64?

        enum CodingKeys: String, CodingKey {
            case number, text, href, offset, progression, percent
            case audioMs = "audio_ms"
        }
        public var spot: BookSpot { BookSpot(href: href, offset: offset, progression: progression, percent: percent, audioMs: audioMs) }
    }

    public var answer: String
    public var places: [Place]
    /// Missing for an answer given before, which took nothing.
    public var used: AiUsed?

    public struct Piece: Equatable, Sendable {
        public var text: String
        /// The number of the passage this stands for.
        public var to: Int?
    }

    /// The answer line by line: text, and the numbers in it that point to a passage.
    /// A number that leads nowhere is left out.
    public var lines: [[Piece]] {
        let numbers = Set(places.map(\.number))
        let plain = answer.replacingOccurrences(of: "\\*\\*|__", with: "", options: .regularExpression)
        return plain.split(whereSeparator: \.isNewline).compactMap { line in
            let line = line.replacingOccurrences(of: "^\\s*#+\\s*", with: "", options: .regularExpression).trimmingCharacters(in: .whitespaces)
            guard !line.isEmpty else { return nil }
            var pieces: [Piece] = []
            var rest = Substring(line)
            while let mark = rest.range(of: "\\s?\\[\\d+\\]", options: .regularExpression) {
                if mark.lowerBound > rest.startIndex { pieces.append(Piece(text: String(rest[..<mark.lowerBound]))) }
                if let number = Int(rest[mark].filter(\.isNumber)), numbers.contains(number) { pieces.append(Piece(text: String(number), to: number)) }
                rest = rest[mark.upperBound...]
            }
            if !rest.isEmpty { pieces.append(Piece(text: String(rest))) }
            return pieces
        }
    }
}

public enum AskKind: String, Codable, Sendable {
    case who, recent, chapter, story, recap, question
}

public struct AiAsk: Encodable, Sendable {
    public struct Before: Encodable, Equatable, Sendable {
        public var question: String
        public var answer: String
        public init(question: String, answer: String) {
            self.question = question
            self.answer = answer
        }
    }
    public var kind: AskKind
    public var at: BookSpot
    public var from: BookSpot?
    public var text: String?
    public var before: [Before]?

    public init(kind: AskKind, here: ReadSoFar, text: String? = nil, before: [Before]? = nil) {
        self.kind = kind
        at = here.end
        from = here.chapter
        self.text = text
        self.before = before
    }
}

/// "Previously on…": how many whole days a book lay untouched, when that is
/// long enough to want a reminder.
public enum Away {
    public static func days(since row: ProgressRow?, now: Millis) -> Int? {
        guard let row, !row.finished, (0.02...0.98).contains(row.percent) else { return nil }
        let days = Int((now - row.updatedAt) / 86_400_000)
        return days >= 3 ? days : nil
    }
}

// MARK: The service

/// The AI service the server uses, if it has one.
public struct AiAbout: Codable, Equatable, Sendable {

    /// Administrators only.
    public struct Settings: Codable, Equatable, Sendable {
        public var provider: String
        public var baseURL: String?
        public var hasKey: Bool
        public var model: String
        /// Dollars for a million tokens.
        public var priceIn: Double?
        public var priceOut: Double?
        public var monthLimit: Double?
        public var everyone: Bool
        public var spent: AiSum

        enum CodingKeys: String, CodingKey {
            case provider, model, everyone, spent
            case baseURL = "base_url", hasKey = "has_key", priceIn = "price_in", priceOut = "price_out", monthLimit = "month_limit"
        }
    }

    /// A service is set up on this server.
    public var on: Bool
    /// This person may ask it things.
    public var allowed: Bool
    public var model: String?
    /// Where the text goes, such as openrouter.ai.
    public var host: String?
    /// Missing from a server that does not know of plans.
    public var plan: AiPlan?
    public var settings: Settings?

    public static let off = AiAbout(on: false, allowed: false)
    public init(on: Bool, allowed: Bool, model: String? = nil, host: String? = nil, plan: AiPlan? = nil, settings: Settings? = nil) {
        self.on = on
        self.allowed = allowed
        self.model = model
        self.host = host
        self.plan = plan
        self.settings = settings
    }
    public var canAsk: Bool { on && allowed }
}

/// The services to choose from, and what to know of each.
public enum AiProvider: String, CaseIterable, Identifiable, Sendable {
    case google, openrouter, anthropic, openai, ollama, custom
    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .google: "Google Gemini"
        case .openrouter: "OpenRouter"
        case .anthropic: "Anthropic Claude"
        case .openai: "OpenAI"
        case .ollama: "Ollama, at home"
        case .custom: "Another service"
        }
    }

    public var about: String {
        switch self {
        case .google: "Has a free plan, enough to start with, and a paid one. On the free one Google may use what is sent to improve its products."
        case .openrouter: "One account with nearly every model on it. You put a few dollars on it and they are used up as you go."
        case .anthropic: "Paid by use. A Claude subscription does not include this; the key comes from the Console."
        case .openai: "Paid by use. A ChatGPT subscription does not include this; the key comes from the platform page."
        case .ollama: "Free, and the text stays at home. Needs a computer with a good graphics card that is on while books are read ahead; most NAS boxes are too slow for it."
        case .custom: "Anything that speaks the OpenAI way: LM Studio, llama.cpp, vLLM and many others."
        }
    }

    /// Where to get a key.
    public var keys: URL? {
        switch self {
        case .google: URL(string: "https://aistudio.google.com/apikey")
        case .openrouter: URL(string: "https://openrouter.ai/settings/keys")
        case .anthropic: URL(string: "https://platform.claude.com/settings/keys")
        case .openai: URL(string: "https://platform.openai.com/api-keys")
        case .ollama, .custom: nil
        }
    }

    /// Where the service shows its own count, its limits and the bill.
    public var usagePage: URL? {
        switch self {
        case .google: URL(string: "https://aistudio.google.com/usage")
        case .openrouter: URL(string: "https://openrouter.ai/activity")
        case .anthropic: URL(string: "https://platform.claude.com/usage")
        case .openai: URL(string: "https://platform.openai.com/usage")
        case .ollama, .custom: nil
        }
    }

    /// Has a free plan beside the paid one, and does not tell which a key is on.
    public var hasPlans: Bool { self == .google }

    /// An example, for a service that has an address of one's own.
    public var address: String? {
        switch self {
        case .ollama: "192.168.1.20:11434"
        case .custom: "https://example.org/v1"
        default: nil
        }
    }

    /// Runs without a key and for nothing.
    public var isHome: Bool { self == .ollama }
}

/// Settings on their way to the server.
public struct AiDraft: Encodable, Equatable, Sendable {
    /// nil turns it off and forgets the key.
    public var provider: AiProvider?
    public var baseURL: String?
    /// Left out: the key the server already has.
    public var key: String?
    public var model = ""
    public var priceIn: Double?
    public var priceOut: Double?
    public var monthLimit: Double?
    public var everyone = true
    /// Free or paid, for a service that has both. Left out: as it was.
    public var plan: AiPlan?

    public init(provider: AiProvider?) { self.provider = provider }

    enum CodingKeys: String, CodingKey {
        case provider, model, everyone, plan
        case baseURL = "base_url", key = "api_key", priceIn = "price_in", priceOut = "price_out", monthLimit = "month_limit"
    }

    public func encode(to encoder: Encoder) throws {
        var box = encoder.container(keyedBy: CodingKeys.self)
        try box.encode(provider?.rawValue, forKey: .provider)
        guard provider != nil else { return }
        try box.encode(baseURL, forKey: .baseURL)
        try box.encodeIfPresent(key, forKey: .key)
        try box.encode(model, forKey: .model)
        try box.encode(priceIn, forKey: .priceIn)
        try box.encode(priceOut, forKey: .priceOut)
        try box.encode(monthLimit, forKey: .monthLimit)
        try box.encode(everyone, forKey: .everyone)
        try box.encodeIfPresent(plan, forKey: .plan)
    }
}

public struct AiModel: Codable, Equatable, Identifiable, Sendable {
    public var id: String
    public var name: String
    public var priceIn: Double?
    public var priceOut: Double?
    public var recommended: Bool

    enum CodingKeys: String, CodingKey {
        case id, name, recommended
        case priceIn = "price_in", priceOut = "price_out"
    }
}

public struct AiTest: Codable, Equatable, Sendable {
    public var summary: String
    public var names: [String]
    public var ms: Int
    public var used: AiUsed?
}

/// How far the server is with reading a book ahead.
public struct AiBook: Codable, Equatable, Identifiable, Sendable {
    public var editionID: String
    public var state: ReadAheadState
    public var done: Int
    public var total: Int
    public var problem: String?
    public var cost: Double
    /// These three are missing from an older server.
    public var requests: Int?
    public var tokensIn: Int?
    public var tokensOut: Int?
    public var plan: AiPlan?
    /// In the list of them all.
    public var title: String?
    public var id: String { editionID }

    enum CodingKeys: String, CodingKey {
        case state, done, total, problem, cost, title, requests, plan
        case editionID = "edition_id", tokensIn = "tokens_in", tokensOut = "tokens_out"
    }

    /// What reading it took so far: "63 requests, 250k tokens, $0.05".
    public var took: String? {
        guard let requests, requests > 0 else { return cost > 0 ? dollarText(cost) : nil }
        return "\(AiWords.amount(requests: requests, tokens: (tokensIn ?? 0) + (tokensOut ?? 0))), \(AiWords.charged(plan, cost))"
    }
}

public struct AiBookAbout: Codable, Equatable, Sendable {
    public struct Estimate: Codable, Equatable, Sendable {
        public var requests: Int?
        public var tokensIn: Int?
        public var tokensOut: Int?
        public var cost: Double?

        enum CodingKeys: String, CodingKey {
            case requests, cost
            case tokensIn = "tokens_in", tokensOut = "tokens_out"
        }

        public init(requests: Int? = nil, tokensIn: Int? = nil, tokensOut: Int? = nil, cost: Double? = nil) {
            self.requests = requests
            self.tokensIn = tokensIn
            self.tokensOut = tokensOut
            self.cost = cost
        }
    }
    public var book: AiBook?
    public var estimate: Estimate?
}

// MARK: The plan, and what was used

/// How the service is paid for; unknown when nobody said and it does not tell.
public enum AiPlan: String, Codable, Sendable {
    case free, paid, home, unknown
    /// A plan of a later server is one this app does not know.
    public init(from decoder: Decoder) throws {
        self = AiPlan(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .unknown
    }

    public var title: String {
        switch self {
        case .free: "Free plan"
        case .paid: "Paid by use"
        case .home: "At home, free"
        case .unknown: "Plan not known"
        }
    }

    public func about(_ provider: AiProvider?) -> String {
        switch self {
        case .free:
            provider == .google
                ? "Google charges nothing, but allows only so many requests a day. When they are used up, Burrow waits and goes on by itself."
                : "This model costs nothing. The service may allow only so many requests a day."
        case .paid: "Every request is charged to your account with the service. There is no subscription, and none you have elsewhere covers it."
        case .home: "It runs on a computer of your own, so nothing is charged."
        case .unknown:
            provider == .google
                ? "Google has a free plan and a paid one, and does not say which a key is on. Press Change and choose it. Until then the dollars here are what it would cost on the paid one."
                : "Burrow does not know the price of this model. Press Change and fill it in, or 0 if it is free."
        }
    }

    /// Money may be spent on it, so that it can be limited.
    public var isCharged: Bool { self == .paid || self == .unknown }
}

/// What one answer took.
public struct AiUsed: Codable, Equatable, Sendable {
    public var plan: AiPlan
    public var tokensIn: Int
    public var tokensOut: Int
    public var cost: Double

    enum CodingKeys: String, CodingKey {
        case plan, cost
        case tokensIn = "tokens_in", tokensOut = "tokens_out"
    }

    /// Under an answer: "Free plan · 1.1k tokens · nothing charged".
    public var line: String {
        let tokens = "\(AiWords.short(tokensIn + tokensOut)) tokens"
        if plan == .home { return "At home · \(tokens) · free" }
        return (plan == .free ? [plan.title] : []).appending(tokens, AiWords.charged(plan, cost)).joined(separator: " · ")
    }
}

private extension [String] {
    func appending(_ more: String...) -> [String] { self + more }
}

/// Use added up: of a day, of a month, or of one kind.
public struct AiSum: Codable, Equatable, Sendable {
    /// Where it is the sum of a month: 2026-12.
    public var month: String?
    /// Where it is of one kind: book, question, test, or before.
    public var what: String?
    /// Missing from an older server.
    public var requests: Int?
    public var tokensIn: Int
    public var tokensOut: Int
    /// Dollars charged.
    public var cost: Double
    /// Dollars it would come to at the price of the model.
    public var worth: Double?

    enum CodingKeys: String, CodingKey {
        case month, what, requests, cost, worth
        case tokensIn = "tokens_in", tokensOut = "tokens_out"
    }

    public var amount: String { AiWords.amount(requests: requests ?? 0, tokens: tokensIn + tokensOut) }

    public var title: String {
        switch what {
        case "book": "Preparing books"
        case "question": "Questions and summaries"
        case "test": "Tests in these settings"
        default: "Before Burrow kept count by kind"
        }
    }

    /// What a month's use came to: "$0.21 of $5.00".
    public func line(plan: AiPlan, limit: Double?) -> String {
        let most: String? = plan.isCharged ? limit.map { String(format: " of $%.2f", $0) } : nil
        if cost > 0, !plan.isCharged { return "\(dollarText(cost)), all of it from before this plan" }
        if cost > 0 || most != nil {
            return (plan == .unknown ? "Up to " : "") + (cost > 0 ? dollarText(cost) : "$0.00") + (most ?? "")
        }
        switch plan {
        case .unknown: return "Price not known"
        case .paid: return "$0.00"
        case .home: return "Nothing charged"
        case .free:
            guard let worth, worth > 0 else { return "Nothing charged" }
            return "Nothing charged. On a paid plan it would be \(dollarText(worth))"
        }
    }
}

public struct AiUsage: Codable, Equatable, Sendable {
    /// What the service itself says of the key, where it does. Dollars.
    public struct Account: Codable, Equatable, Sendable {
        public var usedToday: Double
        public var usedMonth: Double
        public var limit: Double?
        public var left: Double?
        public var freeUsed: Int?
        public var freeLimit: Int?

        enum CodingKeys: String, CodingKey {
            case limit, left
            case usedToday = "used_today", usedMonth = "used_month", freeUsed = "free_used", freeLimit = "free_limit"
        }

        public func line(_ plan: AiPlan) -> String {
            func money(_ amount: Double) -> String { String(format: "$%.2f", amount) }
            var text = "OpenRouter says of this key: \(money(usedMonth)) this month, \(money(usedToday)) today"
            if let left, let limit { text += ", \(money(left)) left of its limit of \(money(limit))." } else { text += ", and no limit of its own." }
            if plan == .free, let freeLimit { text += " Free requests today: \(freeUsed ?? 0) of \(freeLimit)." }
            return text
        }
    }

    public var today: AiSum
    public var month: AiSum
    public var by: [AiSum]
    /// The latest first.
    public var months: [AiSum]
    public var account: Account?
}

/// How amounts are put into words, the same as in the web reader.
public enum AiWords {
    /// 950, 12.3k, 1.2M.
    public static func short(_ count: Int) -> String {
        if count < 1000 { return String(count) }
        let isMillions = count >= 999_500
        let size: Double = Double(count) / (isMillions ? 1_000_000 : 1000)
        let text: String = size < 99.95 ? String(format: "%.1f", size) : String(format: "%.0f", size)
        return (text.hasSuffix(".0") ? String(text.dropLast(2)) : text) + (isMillions ? "M" : "k")
    }

    /// "63 requests, 250k tokens".
    public static func amount(requests: Int, tokens: Int) -> String {
        // From before requests were counted there are only tokens.
        if requests == 0, tokens > 0 { return "\(short(tokens)) tokens" }
        return "\(requests) request\(requests == 1 ? "" : "s"), \(short(tokens)) tokens"
    }

    public static func charged(_ plan: AiPlan?, _ cost: Double) -> String {
        if cost > 0 { return (plan == .unknown ? "up to " : "") + dollarText(cost) }
        switch plan {
        case .unknown, nil: return "price not known"
        case .paid: return "$0.00"
        case .free, .home: return "nothing charged"
        }
    }

    /// What reading a book ahead will take.
    public static func estimate(_ plan: AiPlan?, _ found: AiBookAbout.Estimate) -> String {
        let tokens = (found.tokensIn ?? 0) + (found.tokensOut ?? 0)
        if plan == .home { return "It runs on your own computer and costs nothing." }
        if plan == .free {
            return "It takes about \(amount(requests: found.requests ?? 0, tokens: tokens).replacingOccurrences(of: ", ", with: " and ")) of the free plan, and nothing is charged."
        }
        guard let cost = found.cost, cost > 0 else {
            return plan == nil ? "" : "It takes about \(short(tokens)) tokens; the price of the model is not set."
        }
        if plan == .unknown {
            return "This costs up to \(dollarText(cost).replacingOccurrences(of: "less than ", with: "")), once, or nothing if the key is on the free plan."
        }
        return "This costs \(cost < 0.01 ? "" : "about ")\(dollarText(cost)), once."
    }
}

/// An amount of money, small ones too.
public func dollarText(_ cost: Double) -> String {
    if cost == 0 { return "free" }
    if cost < 0.01 { return "less than $0.01" }
    return String(format: "$%.2f", cost)
}
