import Foundation

/// Speed reading: one word at a time in one place, so the eyes need not move.
/// The same rules as the web reader's (`reader/aids/speed.ts`).
public struct SpeedWord: Equatable, Sendable {
    public var text: String
    /// Where it begins in the chapter's text.
    public var at: Int
    /// How long it stays, as a multiple of the usual word.
    public var weight: Double
    /// It begins a sentence.
    public var first: Bool
}

public enum SpeedText {
    /// Longer than this and a word is shown in parts.
    private static let longest = 18
    private static let closing = Set("\"'”’)]»")
    private static let short: Set<String> = ["Mr.", "Mrs.", "Ms.", "Dr.", "St.", "Prof.", "Mme.", "etc.", "vs."]

    public static func words(in text: String) -> [SpeedWord] {
        let units = Array(text.utf16)
        var out: [SpeedWord] = []
        var first = true
        var from = 0
        func isSpace(_ unit: UInt16) -> Bool { unit == 32 || (unit >= 9 && unit <= 13) || unit == 0xA0 || unit == 0x3000 || unit == 0x2028 || unit == 0x2029 || (unit >= 0x2000 && unit <= 0x200A) || unit == 0x202F }
        while from < units.count {
            guard !isSpace(units[from]) else {
                from += 1
                continue
            }
            var to = from
            while to < units.count, !isSpace(units[to]) { to += 1 }
            let plain = String(decoding: units[from..<to].filter { $0 != 0xAD }, as: UTF16.self)
            let start = from
            from = to
            guard plain.contains(where: { $0.isLetter || $0.isNumber }) else {
                // A dash or a row of stars is a pause, not a word.
                if let last = out.indices.last { out[last].weight = max(out[last].weight, 2) }
                continue
            }
            var core = Substring(plain)
            while let last = core.last, closing.contains(last) { core.removeLast() }
            let ends = core.last.map { ".!?…".contains($0) } == true && !isShortened(plain)
            let pause = core.last.map { ",;:—–".contains($0) } == true
            let pieces = parts(of: plain)
            for (index, part) in pieces.enumerated() {
                let last = index == pieces.count - 1
                let length = part.count > 8 ? 1 + Double(part.count - 8) * 0.06 : 1
                out.append(SpeedWord(text: part, at: start, weight: length * (last && ends ? 2.2 : (last && pause) || (!last && part.last == "—") ? 1.5 : 1), first: first && index == 0))
            }
            first = ends
        }
        return out
    }

    /// "Mr." and an initial end no sentence.
    private static func isShortened(_ word: String) -> Bool {
        short.contains(word) || (word.count == 2 && word.last == "." && word.first?.isUppercase == true)
    }

    private static func parts(of word: String) -> [String] { apart(word).flatMap(cut) }

    /// The words on either side of a long dash: "precisely—having" is two.
    private static func apart(_ word: String) -> [String] {
        var pieces: [String] = []
        for letter in word {
            // A new piece begins with whatever follows a dash.
            if let last = pieces.last, last.last != "—" || letter == "—" { pieces[pieces.count - 1].append(letter) } else { pieces.append(String(letter)) }
        }
        var out: [String] = []
        var open = ""
        for piece in pieces {
            if piece.contains(where: { $0.isLetter || $0.isNumber }) {
                out.append(open + piece)
                open = ""
            } else if out.isEmpty { open += piece } else { out[out.count - 1] += piece }
        }
        return out
    }

    private static func cut(_ word: String) -> [String] {
        var found: [String] = []
        var rest = Array(word)
        while !rest.isEmpty {
            guard rest.count > longest else {
                found.append(String(rest))
                break
            }
            // At a dash inside it where there is one: "bush-from".
            let dash = rest[..<longest].lastIndex { "-–/".contains($0) }
            let cut = dash.map { $0 > 2 ? $0 + 1 : longest } ?? longest
            found.append(String(rest[..<cut]))
            rest.removeFirst(cut)
        }
        return found
    }

    /// The letter the eye rests on, counted in characters: a little before the middle.
    public static func pivot(of word: String) -> Int {
        let letters = Array(word)
        guard let lead = letters.firstIndex(where: { $0.isLetter || $0.isNumber }),
              let end = letters.lastIndex(where: { $0.isLetter || $0.isNumber }) else { return 0 }
        let length = end - lead + 1
        return lead + (length <= 1 ? 0 : length <= 5 ? 1 : length <= 9 ? 2 : length <= 13 ? 3 : 4)
    }

    /// The word a place in the text falls in, or the next one; past the end when there is none.
    public static func index(in words: [SpeedWord], at offset: Int) -> Int {
        words.indices.first { words[$0].at >= offset || ($0 + 1 < words.count ? words[$0 + 1].at : Int.max) > offset } ?? words.count
    }

    /// The start of this sentence, or of the one before when it has only just begun.
    public static func sentenceBack(in words: [SpeedWord], from index: Int) -> Int {
        var at = min(index, words.count - 1)
        guard at > 0 else { return 0 }
        if words[at].first { at -= 1 } else if words[at - 1].first { at -= 2 }
        while at > 0, !words[at].first { at -= 1 }
        return max(0, at)
    }

    public static func sentenceOn(in words: [SpeedWord], from index: Int) -> Int {
        words.indices.first { $0 > index && words[$0].first } ?? words.count
    }
}

/// How fast the reading aids go.
public enum AidPace {
    public static let pages = 60...600
    public static let words = 100...1000
    private static let charsAWord = 6.0
    /// Seconds for this much text. A page with next to nothing on it still gets a moment.
    public static func seconds(for chars: Int, at wordsAMinute: Int) -> Double {
        max(4, Double(chars) / charsAWord / Double(max(1, wordsAMinute)) * 60)
    }
}
