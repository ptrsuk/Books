import Foundation

/// Searching the library on the device, by the same rule as the server's
/// `GET /api/search`: every word typed must begin a word in the title,
/// authors, series, narrators or description; case, accents and punctuation
/// do not matter; a match in the title counts for most.
public enum LibrarySearch {
    public struct Hit: Sendable {
        public var work: Work
        /// "title", "authors", "series", "narrators", "description".
        public var matched: [String]
        public var score: Int
    }

    /// Lower case, no accents, punctuation as spaces: "Émile Zola's" becomes ["emile", "zola", "s"].
    public static func words(_ text: String) -> [String] {
        let folded = text.folding(options: [.diacriticInsensitive, .caseInsensitive, .widthInsensitive], locale: nil)
        return folded.split { !($0.isLetter || $0.isNumber) }.map(String.init)
    }

    public static func search(_ works: [Work], for query: String) -> [Hit] {
        let wanted = words(query)
        guard !wanted.isEmpty else { return works.map { Hit(work: $0, matched: [], score: 0) } }
        var hits: [Hit] = []
        for work in works {
            let fields: [(name: String, weight: Int, words: [String])] = [
                ("title", 16, words(work.title)),
                ("authors", 8, work.authors.flatMap(words)),
                ("series", 4, words(work.series ?? "")),
                ("narrators", 2, work.editions.flatMap { $0.narrators ?? [] }.flatMap(words)),
                ("description", 1, words(work.description ?? "")),
            ]
            var matched = Set<String>()
            var score = 0
            var all = true
            for word in wanted {
                // The best field this word is found in.
                guard let field = fields.first(where: { $0.words.contains { $0.hasPrefix(word) } }) else {
                    all = false
                    break
                }
                matched.insert(field.name)
                score += field.weight
            }
            if all {
                hits.append(Hit(work: work, matched: fields.map(\.name).filter(matched.contains), score: score))
            }
        }
        return hits.sorted {
            $0.score != $1.score ? $0.score > $1.score
                : $0.work.title.localizedCaseInsensitiveCompare($1.work.title) == .orderedAscending
        }
    }
}
