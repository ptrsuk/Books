import Foundation

/// Page numbers for a book that has none of its own. A page is a fixed amount
/// of text, so "page 47" is the same place on every screen, at every text
/// size, and in the web reader (`reader/epub/pages.ts`).
public struct PageMap: Equatable, Sendable {
    public struct Chapter: Equatable, Sendable {
        public var href: String
        public var first: Int
        public var count: Int
        public var chars: Int
    }

    /// About what a paperback page holds.
    public static let charsPerPage = 1500
    public let chapters: [Chapter]
    public let total: Int

    public init(_ texts: [(href: String, chars: Int)]) {
        var next = 1
        chapters = texts.map { href, chars in
            let count = max(1, (chars + Self.charsPerPage - 1) / Self.charsPerPage)
            defer { next += count }
            return Chapter(href: href, first: next, count: count, chars: chars)
        }
        total = next - 1
    }

    public func chapter(_ href: String) -> Chapter? {
        chapters.first { $0.href == href } ?? chapters.first { ChapterHref.same($0.href, href) }
    }

    /// The page holding a place, given as a fraction of its chapter's text.
    public func page(href: String, fraction: Double) -> Int? {
        guard let chapter = chapter(href) else { return nil }
        // A hair over, so a place that is exactly a page's start is on that page.
        let inside = Int(min(1, max(0, fraction)) * Double(chapter.count) + 1e-6)
        return chapter.first + min(chapter.count - 1, inside)
    }

    public func page(href: String, offset: Int) -> Int? {
        guard let chapter = chapter(href) else { return nil }
        return page(href: href, fraction: chapter.chars > 0 ? Double(offset) / Double(chapter.chars) : 0)
    }

    /// Where a page starts.
    public func place(page: Int) -> BookPlace? {
        let wanted = min(total, max(1, page))
        guard let chapter = chapters.first(where: { wanted < $0.first + $0.count }) else { return nil }
        let fraction = Double(wanted - chapter.first) / Double(chapter.count)
        return BookPlace(href: chapter.href, progression: fraction, offset: Int((fraction * Double(chapter.chars)).rounded(.up)))
    }
}

/// The text of a chapter's file, measured as the alignment tool and the web
/// reader measure it: runs of white space, and the breaks between blocks,
/// are one character. Also finds the lines that look like headings.
public struct ChapterText: Sendable {
    /// One line or paragraph, and what its markup says about it.
    struct Line {
        var text = ""
        var offset = 0
        var tag = ""
        var attributes = ""
        var strongLetters = 0
        var bigLetters = 0
        var letters = 0
        /// In a list, a table, a quotation or a note: never a heading.
        var enclosed = false
    }

    public private(set) var length = 0
    /// How many characters come before each place in the file that a link can lead to.
    public private(set) var marks: [String: Int] = [:]
    private(set) var lines: [Line] = []

    fileprivate static let skipped: Set<String> = ["script", "style", "head", "title", "rt", "rp"]
    fileprivate static let blocks: Set<String> = [
        "p", "div", "br", "li", "h1", "h2", "h3", "h4", "h5", "h6", "tr", "blockquote", "section", "article", "td", "th", "dt", "dd", "figcaption",
    ]
    fileprivate static let enclosing: Set<String> = ["li", "td", "th", "blockquote", "aside", "figcaption"]
    private static let entities: [String: String] = [
        "amp": "&", "lt": "<", "gt": ">", "quot": "\"", "apos": "'", "nbsp": "\u{A0}", "mdash": "—", "ndash": "–",
        "rsquo": "’", "lsquo": "‘", "rdquo": "”", "ldquo": "“", "hellip": "…", "shy": "\u{AD}",
    ]

    public init(html: Data) {
        var scanner = Scanner(bytes: [UInt8](html))
        scanner.run()
        length = scanner.length
        marks = scanner.marks
        lines = scanner.lines
    }

    /// The whole text for a voice to read out: a UTF-16 unit for each place in
    /// it, a line break between blocks, and spaces for the number of a note.
    public static func spoken(html: Data) -> String {
        var scanner = Scanner(bytes: [UInt8](html))
        scanner.spoken = []
        scanner.run()
        return String(decoding: scanner.spoken ?? [], as: UTF8.self)
    }

    /// Goes through a chapter's markup once, from start to end.
    private struct Scanner {
        let bytes: [UInt8]
        var at = 0
        var length = 0
        var lines: [Line] = []
        var marks: [String: Int] = [:]
        /// Marks passed since the last character.
        private var unplaced: [String] = []
        /// All of the text, when it is wanted.
        var spoken: [UInt8]?
        private var gap = false
        /// The gap is between two blocks, and not two words.
        private var parted = false
        private var raised = 0
        private var skipping: String?
        private var strong = 0
        private var big = 0
        private var enclosed = 0
        private var stack: [(tag: String, attributes: String)] = []
        private var line = Line()
        private var pending: [UInt8] = []

        init(bytes: [UInt8]) { self.bytes = bytes }

        mutating func run() {
            // The mark some files begin with is not text.
            if bytes.starts(with: [0xEF, 0xBB, 0xBF]) { at = 3 }
            while at < bytes.count {
                if bytes[at] == 60 { // <
                    markup()
                } else if skipping != nil {
                    at += 1
                } else {
                    character(entities: true)
                }
            }
            flush()
            for mark in unplaced { marks[mark] = length }
        }

        /// The names a tag gives to its place.
        private mutating func note(_ inside: ArraySlice<UInt8>, tag: String) {
            var index = inside.startIndex
            while index < inside.endIndex {
                defer { index += 1 }
                guard Self.isSpace(inside[index]) else { continue }
                let rest = inside[(index + 1)...]
                guard rest.starts(with: "id=".utf8) || (tag == "a" && rest.starts(with: "name=".utf8)),
                      let quote = rest.firstIndex(where: { $0 == 34 || $0 == 39 }) else { continue }
                let name = String(decoding: inside[(quote + 1)...].prefix { $0 != inside[quote] }, as: UTF8.self)
                if marks[name] == nil, !unplaced.contains(name) { unplaced.append(name) }
            }
        }

        private mutating func flush() {
            if line.letters > 0 {
                line.text = String(decoding: pending, as: UTF8.self)
                lines.append(line)
            }
            pending.removeAll(keepingCapacity: true)
            line = Line()
            line.tag = stack.last?.tag ?? ""
            line.attributes = stack.last?.attributes ?? ""
            line.enclosed = enclosed > 0
        }

        /// One character that is not white space, `units` UTF-16 units long.
        private mutating func add(_ character: some Collection<UInt8>, units: Int) {
            if gap, length > 0 {
                length += 1
                if line.letters > 0 { pending.append(32) }
                spoken?.append(parted ? 10 : 32)
            }
            gap = false
            parted = false
            if spoken != nil {
                // The number of a note is not read out.
                let isNumber = raised > 0 && character.count == 1 && character.allSatisfy { ($0 >= 48 && $0 <= 57) || [40, 41, 42, 91, 93].contains($0) }
                spoken?.append(contentsOf: isNumber ? [32] : Array(character))
            }
            if line.letters == 0 { line.offset = length }
            if !unplaced.isEmpty {
                for mark in unplaced { marks[mark] = length }
                unplaced.removeAll()
            }
            length += units
            line.letters += 1
            if strong > 0 { line.strongLetters += 1 }
            if big > 0 { line.bigLetters += 1 }
            // Long paragraphs are only measured; headings are short.
            if line.letters <= 200 { pending.append(contentsOf: character) }
        }

        private static func isSpace(_ byte: UInt8) -> Bool { byte == 32 || (byte >= 9 && byte <= 13) }

        private mutating func character(entities: Bool) {
            let byte = bytes[at]
            if Self.isSpace(byte) {
                gap = true
                at += 1
                return
            }
            if byte == 38, entities, let end = bytes[at..<min(at + 12, bytes.count)].firstIndex(of: 59) { // &...;
                let name = String(decoding: bytes[(at + 1)..<end], as: UTF8.self)
                at = end + 1
                let found = ChapterText.entity(name)
                if found.utf8.count == 1, let only = found.utf8.first, Self.isSpace(only) {
                    gap = true
                } else {
                    add(Array(found.utf8), units: found.utf16.count)
                }
                return
            }
            let size = byte < 0xC0 ? 1 : byte < 0xE0 ? 2 : byte < 0xF0 ? 3 : 4
            let end = min(bytes.count, at + size)
            add(bytes[at..<end], units: size == 4 ? 2 : 1)
            at = end
        }

        private func follows(_ text: String, at start: Int) -> Bool { bytes[min(start, bytes.count)...].starts(with: text.utf8) }

        /// Where some text next begins, or the end of the file.
        private func find(_ text: String, from start: Int) -> Int {
            var index = start
            while index < bytes.count, !follows(text, at: index) { index += 1 }
            return min(index, bytes.count)
        }

        private mutating func markup() {
            if follows("<!--", at: at) {
                at = min(bytes.count, find("-->", from: at + 4) + 3)
                return
            }
            if follows("<![CDATA[", at: at) {
                let end = find("]]>", from: at + 9)
                at += 9
                while at < end { if skipping == nil { character(entities: false) } else { at += 1 } }
                at = min(bytes.count, end + 3)
                return
            }
            // To the end of the tag, over any ">" inside quotes.
            var end = at + 1
            var quote: UInt8 = 0
            while end < bytes.count {
                let c = bytes[end]
                if quote != 0 {
                    if c == quote { quote = 0 }
                } else if c == 34 || c == 39 {
                    quote = c
                } else if c == 62 {
                    break
                }
                end += 1
            }
            let inside = bytes[(at + 1)..<max(at + 1, end)]
            at = min(bytes.count, end + 1)
            let closing = inside.first == 47
            let closed = inside.last == 47
            let name = String(decoding: inside.drop { $0 == 47 }.prefix { $0 > 32 && $0 != 47 }, as: UTF8.self).lowercased()
            if let skip = skipping {
                if closing, name == skip { skipping = nil }
                return
            }
            if ChapterText.skipped.contains(name) {
                if !closing, !closed { skipping = name }
                return
            }
            if !closing { note(inside, tag: name) }
            let step = closing ? -1 : closed ? 0 : 1
            if name == "b" || name == "strong" { strong = max(0, strong + step) }
            if name == "sup" { raised = max(0, raised + step) }
            if name == "big" { big = max(0, big + step) }
            if ChapterText.enclosing.contains(name) { enclosed = max(0, enclosed + step) }
            guard ChapterText.blocks.contains(name) else { return }
            gap = true
            parted = true
            if name == "br" { return }
            if closing {
                if let open = stack.lastIndex(where: { $0.tag == name }) { stack.removeSubrange(open...) }
                flush()
            } else if !closed {
                stack.append((name, String(decoding: inside.dropFirst(name.utf8.count).prefix(400), as: UTF8.self)))
                flush()
            }
        }
    }

    fileprivate static func entity(_ name: String) -> String {
        guard name.hasPrefix("#") else { return entities[name] ?? "?" }
        let digits = name.dropFirst()
        let code = digits.lowercased().hasPrefix("x") ? UInt32(digits.dropFirst(), radix: 16) : UInt32(digits)
        return code.flatMap(Unicode.Scalar.init).map { String(Character($0)) } ?? "?"
    }

    /// The headings of the chapter as its file describes them: by their tags,
    /// else by lines that look the part.
    public func headings() -> [Heading] {
        let tagged = lines.compactMap { line -> Heading? in
            guard let level = ["h1": 0, "h2": 1, "h3": 2][line.tag] else { return nil }
            return Heading(title: String(line.text.prefix(120)), level: level, offset: line.offset)
        }
        if !tagged.isEmpty { return tagged }
        return lines.compactMap { line in
            guard line.tag == "p" || line.tag == "div", !line.enclosed, line.letters <= 110 else { return nil }
            let look = HeadingRules.Look(
                text: line.text,
                scale: line.bigLetters == line.letters ? 1.3 : 1,
                bold: line.strongLetters == line.letters || line.attributes.range(of: "font-weight:\\s*(bold|[6-9]00)", options: .regularExpression) != nil,
                centred: line.attributes.range(of: "text-align:\\s*center|align=[\"']center", options: .regularExpression) != nil,
                name: Self.className(line.attributes))
            guard HeadingRules.looksLikeHeading(look) else { return nil }
            return Heading(title: line.text, level: HeadingRules.saysChapter(line.text) ? 0 : 1, offset: line.offset)
        }
    }

    private static func className(_ attributes: String) -> String {
        guard let found = attributes.range(of: "class\\s*=\\s*[\"'][^\"']*", options: .regularExpression) else { return "" }
        return String(attributes[found].drop { $0 != "\"" && $0 != "'" }.dropFirst())
    }
}

/// A heading found in the text of a book that has no contents list.
public struct Heading: Equatable, Sendable {
    public var title: String
    public var level: Int
    /// How many characters of the chapter come before it.
    public var offset: Int
    public init(title: String, level: Int, offset: Int) {
        self.title = title
        self.level = level
        self.offset = offset
    }
}
