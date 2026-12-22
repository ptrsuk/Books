import Foundation

/// Telling headings from ordinary text. The same rules as the web reader's
/// `reader/headings.ts` and `reader/pdf/headings.ts`.
public enum HeadingRules {
    private static let number = "(?:\\d{1,3}|[ivxlc]{1,8}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty(?:[- ]\\w+)?|thirty(?:[- ]\\w+)?|forty(?:[- ]\\w+)?|the first|the second|the third|the last)"
    private static let numbered = "^(?:chapter|part|book|section|act|scene|letter|volume|canto|stave)\\s+\(number)\\b"
    private static let named = "^(?:prologue|epilogue|introduction|foreword|preface|afterword|conclusion|acknowledge?ments|appendix(?:\\s+\\w{1,3})?|glossary|bibliography|index|interlude|postscript)[.:]?$"

    static func matches(_ text: String, _ pattern: String, ignoringCase: Bool = false) -> Bool {
        text.range(of: pattern, options: ignoringCase ? [.regularExpression, .caseInsensitive] : .regularExpression) != nil
    }

    /// True for "Chapter 4", "PART TWO: The Sea", "Epilogue": lines that say what they are.
    public static func saysChapter(_ text: String) -> Bool {
        let line = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if line.count > 90 { return false }
        if matches(line, named, ignoringCase: true) { return true }
        guard let found = line.range(of: numbered, options: [.regularExpression, .caseInsensitive]) else { return false }
        let rest = String(line[found.upperBound...])
        // "Chapter 4", "Chapter 4. The Whale"; not "Part one of the plan was simple, and" in running text.
        return rest.isEmpty || matches(rest, "^\\s*[.:–—-]") || (matches(rest, "^\\s+\\p{Lu}") && !matches(rest, "[.,;]$"))
    }

    /// What a line looks like beside the text around it.
    public struct Look {
        public var text: String
        /// Its size against the book's ordinary text.
        public var scale: Double
        public var bold: Bool
        public var centred: Bool
        /// The book's own name for the style: "chapter-title", "h2".
        public var name: String
        public init(text: String, scale: Double, bold: Bool, centred: Bool, name: String = "") {
            self.text = text
            self.scale = scale
            self.bold = bold
            self.centred = centred
            self.name = name
        }
    }

    public static func looksLikeHeading(_ look: Look) -> Bool {
        let line = look.text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        guard line.contains(where: { $0.isLetter || $0.isNumber }), line.count <= 110 else { return false }
        let caps = line.count > 3 && line == line.uppercased() && matches(line, "\\p{Lu}")
        let named = matches(look.name, "chap|head|title|(?:^|[^a-z])h[1-4](?:[^a-z]|$)", ignoringCase: true)
            && !matches(look.name, "subtitle-?page|author", ignoringCase: true)
        let signs = [look.scale >= 1.18, look.bold, look.centred, caps, named].filter { $0 }.count
        if saysChapter(line) { return signs >= 1 }
        // A line that ends like a sentence, or runs on, is one.
        if matches(line, "[.,;:]$"), !matches(line, "^\\p{N}+\\.$") { return false }
        if look.scale >= 1.45 { return signs >= 1 }
        return signs >= 2 && (look.scale >= 1.12 || named || (look.bold && (look.centred || caps)))
    }
}

/// A table of contents for a PDF that has none, from the lines set larger or
/// bolder than the rest. The title or chapter name printed along the top or
/// foot of every page is not a heading, however large.
public enum PDFContents {
    public struct Line: Sendable {
        /// Counted from 1.
        public var page: Int
        public var text: String
        public var size: Double
        public var bold: Bool
        /// How far down the page, 0 at the top.
        public var down: Double
        public var centred: Bool
        public init(page: Int, text: String, size: Double, bold: Bool, down: Double, centred: Bool) {
            self.page = page
            self.text = text
            self.size = size
            self.bold = bold
            self.down = down
            self.centred = centred
        }
    }

    public struct Entry: Equatable, Sendable {
        public var title: String
        public var level: Int
        public var page: Int
    }

    /// How near the top or foot of the page the printed headers and footers are.
    private static let edge = 0.12
    private static func atEdge(_ line: Line) -> Bool { line.down <= edge || line.down >= 1 - edge }
    private static func plain(_ text: String) -> String {
        text.lowercased().replacingOccurrences(of: "\\d+", with: "#", options: .regularExpression)
            .split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    /// Lines printed again and again at the edge of the pages: running heads, page numbers.
    static func runningLines(_ lines: [Line], pages: Int) -> Set<String> {
        var seen: [String: Set<Int>] = [:]
        for line in lines where atEdge(line) { seen[plain(line.text), default: []].insert(line.page) }
        // A chapter's name heads that chapter's pages only, so a few pages are enough.
        let enough = max(3, min(6, Int((Double(pages) * 0.05).rounded(.up))))
        return Set(seen.filter { $0.value.count >= enough }.keys)
    }

    public static func entries(_ lines: [Line], pages: Int) -> [Entry] {
        let running = runningLines(lines, pages: pages)
        let body = lines.filter { line in
            !(atEdge(line) && (running.contains(plain(line.text)) || HeadingRules.matches(line.text, "^[\\divxlc\\s.–-]+$", ignoringCase: true)))
        }
        var letters: [Double: Int] = [:]
        for line in body { letters[line.size, default: 0] += line.text.count }
        guard let ordinary = letters.max(by: { ($0.value, $1.key) < ($1.value, $0.key) })?.key, ordinary > 0 else { return [] }

        struct Found { var title: String; var page: Int; var size: Double; var down: Double }
        var found: [Found] = []
        for line in body {
            // "2.3 Results", in bold: a numbered section.
            let section = line.bold && line.text.count < 90 && HeadingRules.matches(line.text, "^\\d{1,2}(\\.\\d{1,2}){0,2}\\.?\\s+\\p{Lu}")
            guard section || HeadingRules.looksLikeHeading(.init(text: line.text, scale: line.size / ordinary, bold: line.bold, centred: line.centred))
            else { continue }
            let says = HeadingRules.saysChapter(line.text)
            // A heading over two lines, or "Chapter 4" with its name beneath.
            if let last = found.last, last.page == line.page, line.down - last.down < 0.09, !says,
               last.size == line.size || HeadingRules.saysChapter(last.title) {
                let colon = HeadingRules.saysChapter(last.title) && !HeadingRules.matches(last.title, "[.:]$") ? ":" : ""
                found[found.count - 1].title += "\(colon) \(line.text)"
                found[found.count - 1].down = line.down
                continue
            }
            found.append(Found(title: line.text, page: line.page, size: says ? .infinity : line.size, down: line.down))
        }
        // Headings on every other line are not headings: a form, a poster, slides.
        guard found.count >= 2, found.count <= pages * 4 else { return [] }
        let sizes = Set(found.map(\.size)).sorted(by: >)
        return found.map { Entry(title: String($0.title.prefix(120)), level: min(2, sizes.firstIndex(of: $0.size) ?? 0), page: $0.page) }
    }
}
