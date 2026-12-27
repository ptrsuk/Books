import Foundation

/// The words of a scanned book, whose pages are pictures: read off them by the
/// aligner beside the server (docs/alignment.md). With them it can be searched.
public struct ScanText: Codable, Equatable, Sendable {
    /// A line of print, and where it is on the page.
    public struct Line: Codable, Equatable, Sendable {
        public var text: String
        public var box: PageBox

        public init(text: String, box: PageBox) {
            self.text = text
            self.box = box
        }

        // Sent as `["words", x, y, width, height]`.
        public init(from decoder: Decoder) throws {
            var values = try decoder.unkeyedContainer()
            text = try values.decode(String.self)
            box = PageBox(x: try values.decode(Double.self), y: try values.decode(Double.self),
                          width: try values.decode(Double.self), height: try values.decode(Double.self))
        }

        public func encode(to encoder: Encoder) throws {
            var values = encoder.unkeyedContainer()
            try values.encode(text)
            for each in [box.x, box.y, box.width, box.height] { try values.encode(each) }
        }
    }

    public struct Page: Codable, Equatable, Sendable {
        /// Counted from 1.
        public var page: Int
        public var lines: [Line]

        /// Where some of its text is, a box for each line. Places count over its lines, a break between two being one character.
        public func boxes(from: Int, to: Int) -> [PageBox] {
            var start = 0
            return lines.compactMap { line in
                let length = line.text.utf16.count
                defer { start += length + 1 }
                let first = max(from, start) - start
                let last = min(to, start + length) - start
                guard length > 0, last > first else { return nil }
                return PageBox(x: line.box.x + line.box.width * Double(first) / Double(length), y: line.box.y,
                               width: line.box.width * Double(last - first) / Double(length), height: line.box.height)
            }
        }
    }

    /// A place where the words that were looked for are.
    public struct Found: Equatable, Sendable {
        public var page: Int
        public var before, match, after: String
        /// Where on the page, a box for each line.
        public var boxes: [PageBox]
    }

    public var pages: [Page]

    /// Every place with these words in this order, however the lines break.
    public func find(_ query: String, limit: Int = 500) -> [Found] {
        let words = query.split(whereSeparator: \.isWhitespace).map { NSRegularExpression.escapedPattern(for: String($0)) }
        guard !words.isEmpty, let pattern = try? NSRegularExpression(pattern: words.joined(separator: "\\s+"), options: .caseInsensitive) else { return [] }
        var found: [Found] = []
        for page in pages {
            let text = page.lines.map(\.text).joined(separator: "\n") as NSString
            for match in pattern.matches(in: text as String, range: NSRange(location: 0, length: text.length)) {
                let range = match.range
                let end = range.location + range.length
                let lead = max(0, range.location - 60)
                found.append(Found(page: page.page,
                                   before: text.substring(with: NSRange(location: lead, length: range.location - lead)),
                                   match: text.substring(with: range).replacingOccurrences(of: "\n", with: " "),
                                   after: text.substring(with: NSRange(location: end, length: min(60, text.length - end))),
                                   boxes: page.boxes(from: range.location, to: end)))
                if found.count >= limit { return found }
            }
        }
        return found
    }
}
