import Foundation
import NaturalLanguage

/// What a voice reads out at a time: a sentence, or part of a very long one.
/// The same rules as the web reader's (`reader/aloud/phrases.ts`).
public struct SpeechPhrase: Equatable, Sendable {
    /// Where it is in the chapter's text.
    public var from: Int
    public var to: Int
    /// What the voice is given to say, tidied up.
    public var say: String
    /// For each UTF-16 unit of that, where it is in the chapter's text.
    public var at: [Int]
}

public enum SpeechText {
    private static let longest = 400
    /// The end of a printed line within a paragraph, in a PDF.
    private static let lineEnd: UInt16 = 11

    private static func isSpace(_ unit: UInt16) -> Bool { unit == 32 || (unit >= 9 && unit <= 13) || unit == 0xA0 }

    /// The pieces a chapter is read out in. A line break in `text` parts two
    /// paragraphs; the end of a printed line within one is a vertical tab.
    public static func phrases(in text: String, language: String? = nil) -> [SpeechPhrase] {
        let units = Array(text.utf16)
        var found: [SpeechPhrase] = []
        var start = 0
        while start <= units.count {
            let end = units[start...].firstIndex(of: 10) ?? units.count
            if end > start {
                let line = String(decoding: units[start..<end].map { $0 == lineEnd ? 32 : $0 }, as: UTF16.self)
                for (from, to) in sentences(line, language: language) {
                    var begin = from
                    while to - begin > longest {
                        let cut = pause(in: units, from: start + begin, limit: longest)
                        if let phrase = tidy(units, start + begin, start + begin + cut) { found.append(phrase) }
                        begin += cut
                    }
                    if let phrase = tidy(units, start + begin, start + to) { found.append(phrase) }
                }
            }
            start = end + 1
        }
        return found
    }

    private static func sentences(_ line: String, language: String?) -> [(Int, Int)] {
        let tokenizer = NLTokenizer(unit: .sentence)
        tokenizer.string = line
        if let language { tokenizer.setLanguage(NLLanguage(rawValue: String(language.lowercased().prefix { $0 != "-" && $0 != "_" }))) }
        var found: [(Int, Int)] = []
        tokenizer.enumerateTokens(in: line.startIndex..<line.endIndex) { range, _ in
            found.append((range.lowerBound.utf16Offset(in: line), range.upperBound.utf16Offset(in: line)))
            return true
        }
        return found
    }

    /// How far to go in a very long sentence: to its last pause, else its last space.
    private static func pause(in units: [UInt16], from: Int, limit: Int) -> Int {
        let piece = units[from..<min(units.count, from + limit)]
        let marks = Set(",;:—–".utf16)
        if let mark = piece.lastIndex(where: { marks.contains($0) }), mark - from > limit / 3 { return mark - from + 1 }
        if let space = piece.lastIndex(where: isSpace), space > from { return space - from }
        return piece.count
    }

    /// A piece as it is said: white space made plain, words broken over two lines put together, no soft hyphens.
    private static func tidy(_ units: [UInt16], _ from: Int, _ to: Int) -> SpeechPhrase? {
        var say: [UInt16] = []
        var at: [Int] = []
        var index = from
        while index < to {
            let unit = units[index]
            defer { index += 1 }
            if unit == 0xAD { continue }
            if isSpace(unit) {
                guard let last = say.last, last != 32 else { continue }
                say.append(32)
            } else if unit == 45, index + 2 < units.count, units[index + 1] == lineEnd,
                      let next = Unicode.Scalar(units[index + 2]), CharacterSet.lowercaseLetters.contains(next) {
                index += 1
                continue
            } else {
                say.append(unit)
            }
            at.append(index)
        }
        while say.last == 32 {
            say.removeLast()
            at.removeLast()
        }
        let text = String(decoding: say, as: UTF16.self)
        guard let first = at.first, let last = at.last, text.unicodeScalars.contains(where: { CharacterSet.alphanumerics.contains($0) }) else { return nil }
        return SpeechPhrase(from: first, to: last + 1, say: text, at: at)
    }

    /// A printed line of a PDF's page.
    public struct Line: Sendable {
        /// Where its words are in the page's text, without the break after it.
        public var from, to: Int
        /// How far up the page it stands, how tall it is, and how far right it reaches.
        public var y, size, right: Double
        public init(from: Int, to: Int, y: Double, size: Double, right: Double) {
            self.from = from
            self.to = to
            self.y = y
            self.size = size
            self.right = right
        }
    }

    /// A page's text for the voice: of its line breaks, only those between
    /// paragraphs, headings and page numbers stay. A page's number is not read.
    public static func flowing(_ text: String, lines: [Line]) -> String {
        var units = Array(text.utf16)
        let margin = lines.map(\.right).max() ?? 0
        let numerals = Set("0123456789ivxlcIVXLC.-–— ".utf16)
        func words(_ line: Line) -> ArraySlice<UInt16> { units[max(0, line.from)..<min(units.count, line.to)] }
        let numbers = lines.map { line in line.to - line.from < 8 && words(line).allSatisfy { numerals.contains($0) || isSpace($0) } }
        let stops = Set(".!?:…".utf16), quotes = Set("\"'”’)]".utf16)
        for (index, line) in lines.enumerated() {
            guard index + 1 < lines.count else { break }
            let next = lines[index + 1]
            let small = min(line.size, next.size)
            let larger = max(line.size, next.size) > 1.3 * small
            let apart = abs(line.y - next.y) > 2.1 * small
            let last = words(line).last { !isSpace($0) && !quotes.contains($0) }
            let ended = last.map(stops.contains) == true && line.right < 0.8 * margin
            guard !larger, !apart, !ended, !numbers[index], !numbers[index + 1] else { continue }
            for at in line.to..<max(line.to, min(next.from, units.count)) where units[at] == 10 || units[at] == 13 { units[at] = lineEnd }
        }
        for (index, line) in lines.enumerated() where numbers[index] {
            for at in line.from..<min(units.count, line.to) { units[at] = 32 }
        }
        return String(decoding: units.map { $0 == 13 ? 10 : $0 }, as: UTF16.self)
    }
}
