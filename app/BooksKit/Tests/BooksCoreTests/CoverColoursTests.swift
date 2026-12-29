@testable import BooksCore
import Foundation
import Testing

/// So many dots of each colour.
private func cover(_ parts: (Int, String)...) -> [UInt8] {
    parts.flatMap { count, colour in
        let (red, green, blue) = PageColors.parts(colour)!
        let dot = [red, green, blue, 1].map { UInt8(($0 * 255).rounded()) }
        return (0..<count).flatMap { _ in dot }
    }
}

/// The same covers and answers as the web's coverColours.test.ts.
@Test func aCoverGivesTheSameColoursAsOnTheWeb() {
    let covers: [(String, [UInt8], String)] = [
        ("gold on blue", cover((60, "#1d4e6b"), (40, "#c9a24a")), "#0e2939 #eec763 #0a1d29 #184762"),
        ("red with a little green", cover((80, "#a01c22"), (20, "#2c6b3a")), "#390e10 #eec963 #290a0c #6a1b1e"),
        ("black and white", cover((70, "#101010"), (30, "#f2f2f2")), "#1f2428 #eec963 #161a1d #3a444a"),
        ("all yellow", cover((100, "#f2d43c")), "#39320e #f3cf5e #29240a #494012"),
        ("all purple", cover((100, "#5a2d82")), "#251038 #eec963 #1a0b28 #441d67"),
        ("nothing at all", [], "#1f2428 #eec963 #161a1d #3a444a"),
    ]
    for (name, dots, wanted) in covers {
        let found = CoverColours(dots: dots)
        #expect([found.ground, found.accent, found.onAccent, found.heading].joined(separator: " ") == wanted, "\(name)")
        #expect(PageColors(page: found.ground, ink: found.accent).contrast > 7, "\(name)")
        #expect(PageColors(page: found.accent, ink: found.onAccent).contrast > 7, "\(name)")
        #expect(PageColors(page: "#F3EAD6", ink: found.heading).contrast > 6, "\(name)")
    }
}

@Test func aBookWithoutACoverHasColoursToo() {
    for hue in stride(from: 0.0, to: 1, by: 0.05) {
        let found = CoverColours(binding: hue)
        #expect(PageColors(page: found.ground, ink: found.accent).contrast > 7, "\(hue)")
    }
}

@Test func settingsFromBeforeEarmarkHadALookOfItsOwn() throws {
    func read(_ text: String) throws -> ReaderSettings { try JSONDecoder().decode(ReaderSettings.self, from: Data(text.utf8)) }
    let untouched = #""fontSize":1,"lineHeight":1.4,"pageMargins":1,"justify":false,"publisherStyles":true,"lightTheme":"light""#
    // Nothing was chosen: the new look.
    #expect(try read("{\(untouched)}") == ReaderSettings())
    // Something was: it stays, and the names of chapters stay the book's.
    let chosen = try read(#"{"fontFamily":"Georgia","fontSize":1.3,"publisherStyles":true,"lightTheme":"sepia"}"#)
    #expect(chosen.fontFamily == "Georgia" && chosen.fontSize == 1.3 && chosen.publisherStyles && !chosen.earmarkTitles && chosen.lightTheme == .sepia)
    // Whoever goes back to the book's own look keeps it.
    let own = ReaderSettings().applying(ReaderSettings.presets.first { $0.name == "Book's own" }!)
    #expect(own.fontFamily == nil && own.publisherStyles && !own.earmarkTitles)
    #expect(try JSONDecoder().decode(ReaderSettings.self, from: JSONEncoder().encode(own)) == own)
    #expect(ReaderSettings().matches(ReaderSettings.presets[0]))
}
