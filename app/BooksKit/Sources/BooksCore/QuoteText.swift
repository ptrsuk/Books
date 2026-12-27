import Foundation

public enum QuoteText {
    /// One paragraph, without the quotation marks it may have come with.
    public static func tidy(_ text: String) -> String {
        let plain = text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        guard plain.count > 2, let first = plain.first, let last = plain.last,
              "“\"'‘".contains(first), "”\"'’".contains(last) else { return plain }
        let inner = String(plain.dropFirst().dropLast())
        return inner.contains(where: { "“”\"".contains($0) }) ? plain : inner
    }
}
