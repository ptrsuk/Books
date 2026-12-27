import Foundation

/// `GET /api/search/inside`: which books say this, and where.
public struct InsideResults: Decodable, Equatable, Sendable {
    public struct Place: Decodable, Equatable, Sendable {
        /// A chapter's file, or `page=12`.
        public var href: String
        public var offset: Int
        public var fraction: Double
        public var chapter: String?
        public var text: String
        /// Where the words are in `text`: start and length, in UTF-16 units.
        public var marks: [[Int]]

        public init(href: String, offset: Int, fraction: Double, chapter: String? = nil, text: String, marks: [[Int]]) {
            self.href = href
            self.offset = offset
            self.fraction = fraction
            self.chapter = chapter
            self.text = text
            self.marks = marks
        }

        /// The text in pieces, those that were looked for marked.
        public var pieces: [(text: String, found: Bool)] {
            let units = Array(text.utf16)
            var out: [(String, Bool)] = []
            var at = 0
            func add(_ from: Int, _ to: Int, _ found: Bool) {
                if to > from { out.append((String(decoding: units[from..<to], as: UTF16.self), found)) }
            }
            for mark in marks where mark.count == 2 && mark[0] >= at && mark[1] > 0 && mark[0] + mark[1] <= units.count {
                add(at, mark[0], false)
                add(mark[0], mark[0] + mark[1], true)
                at = mark[0] + mark[1]
            }
            add(at, units.count, false)
            return out
        }

        /// The first words found and those that follow straight on, with what is before and after them.
        public var quote: (before: String, match: String, after: String) {
            var before = "", match = "", after = "", space = ""
            var over = false
            for piece in pieces {
                if over {
                    after += piece.text
                } else if piece.found {
                    match += space + piece.text
                    space = ""
                } else if match.isEmpty {
                    before += piece.text
                } else if piece.text.allSatisfy(\.isWhitespace) {
                    space = piece.text
                } else {
                    after = space + piece.text
                    over = true
                }
            }
            return (before, match, after)
        }

        public var whereabouts: String {
            [chapter, PageHref.number(href).map { "Page \($0)" } ?? "\(Int((fraction * 100).rounded()))%"].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
        }
    }
    public struct Book: Decodable, Equatable, Identifiable, Sendable {
        public struct Named: Decodable, Equatable, Sendable { public var id: String; public var title: String }
        public var work: Named
        public var editionID: String
        public var count: Int
        public var places: [Place]
        public var id: String { editionID }
        enum CodingKeys: String, CodingKey { case work, count, places; case editionID = "edition_id" }
    }
    public var results: [Book]
    public var more: Bool
    /// Books whose words the server has not taken in yet.
    public var waiting: Int
}

/// `GET /api/fonts`: a typeface somebody brought themselves.
public struct OwnFont: Codable, Equatable, Identifiable, Sendable {
    public var id: String
    public var family: String
    public var weight: Int
    public var italic: Bool
    /// The weights a variable font covers, "200 900".
    public var weights: String?
    public var format: String

    public init(id: String, family: String, weight: Int = 400, italic: Bool = false, weights: String? = nil, format: String = "ttf") {
        self.id = id
        self.family = family
        self.weight = weight
        self.italic = italic
        self.weights = weights
        self.format = format
    }

    public var weightRange: ClosedRange<Int>? {
        let ends = (weights ?? "").split(separator: " ").compactMap { Int($0) }
        return ends.count == 2 && ends[0] < ends[1] ? ends[0]...ends[1] : nil
    }

    public static func families(_ fonts: [OwnFont]) -> [String] {
        Set(fonts.map(\.family)).sorted { $0.lowercased() < $1.lowercased() }
    }
}
