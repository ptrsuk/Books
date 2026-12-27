@testable import BooksCore
import Foundation
import Testing

@Test func everyThemeCanBeRead() {
    for theme in ReaderSettings.Theme.lights + ReaderSettings.Theme.darks {
        let colors = theme.colors!
        #expect(colors.contrast > 6, "\(theme.label): \(colors.contrast)")
        #expect(colors.isDark == ReaderSettings.Theme.darks.contains(theme), "\(theme.label)")
    }
    // None is left out of the two lists.
    #expect(ReaderSettings.Theme.lights.count + ReaderSettings.Theme.darks.count + 2 == ReaderSettings.Theme.allCases.count)
}

@Test func autoFollowsTheDeviceToTheThemesChosenForIt() {
    var settings = ReaderSettings()
    #expect(settings.colors(systemDark: false).page == "#FFFFFF")
    #expect(settings.colors(systemDark: true).page == "#000000")
    settings.lightTheme = .cherry
    settings.darkTheme = .nord
    #expect(settings.colors(systemDark: false) == ReaderSettings.Theme.cherry.colors)
    #expect(settings.colors(systemDark: true) == ReaderSettings.Theme.nord.colors)
    settings.theme = .custom
    settings.ownColors = PageColors(page: "#112233", ink: "#FFFFFF")
    #expect(settings.colors(systemDark: false).isDark)
    settings.theme = .sepia
    #expect(settings.colors(systemDark: true) == ReaderSettings.Theme.sepia.colors)
}

@Test func settingsFromBeforeKeepWhatTheySaid() throws {
    let old = #"{"theme":"green","animatePageTurns":false,"fontSize":1.3}"#
    let read = try JSONDecoder().decode(ReaderSettings.self, from: Data(old.utf8))
    #expect(read.theme == .green && read.turnStyle == .none && read.fontSize == 1.3)
    #expect(try JSONDecoder().decode(ReaderSettings.self, from: Data("{}".utf8)) == ReaderSettings())
    var now = ReaderSettings()
    now.turnStyle = .curl
    now.texture = .linen
    now.ownColors.page = "#ABCDEF"
    now.leftLine = .clock
    #expect(try JSONDecoder().decode(ReaderSettings.self, from: JSONEncoder().encode(now)) == now)
    // A preset changes the text and nothing else.
    let large = now.applying(ReaderSettings.presets.last!)
    #expect(large.turnStyle == .curl && large.texture == .linen && large.leftLine == .clock && large.fontSize == 1.5)
    #expect(large.matches(ReaderSettings.presets.last!))
}

@Test func coloursAreReadAndWritten() {
    #expect(PageColors.hex(red: 1, green: 0.5, blue: 0) == "#FF8000")
    #expect(PageColors.parts("#FF8000")!.green == 128.0 / 255)
    #expect(PageColors.parts("red") == nil)
    #expect(abs(PageColors(page: "#FFFFFF", ink: "#000000").contrast - 21) < 0.01)
}

@Test func texturesAreFaintAndMeetAtTheEdges() {
    let side = PageTexture.side
    #expect(PageTexture.none.tile().allSatisfy { $0 == 0 })
    for texture in PageTexture.allCases where texture != .none {
        let tile = texture.tile()
        #expect(tile.count == side * side)
        // Seen, but never in the way of the words.
        #expect(Int(tile.max()!) - Int(tile.min()!) >= 8, "\(texture)")
        #expect(tile.max()! < 50, "\(texture)")
        #expect(tile == texture.tile())
        // No seam: across the edge dots differ no more than they do inside.
        func step(_ x: Int) -> Double {
            (0..<side).reduce(0.0) { $0 + abs(Double(tile[$1 * side + x]) - Double(tile[$1 * side + (x + 1) % side])) } / Double(side)
        }
        let inside = stride(from: 1, to: side - 1, by: 2).map(step).max()!
        #expect(step(side - 1) <= inside * 1.5 + 1, "\(texture)")
    }
}

@Test func aPageCurlsAwayWhole() {
    let flat = PageCurl(width: 800, progress: 0)
    #expect(flat.place(800).at == 800 && flat.place(800).height == 0)
    // Gone: nothing of it is left on the page.
    let gone = PageCurl(width: 800, progress: 1)
    for along in stride(from: 0.0, through: 800, by: 20) { #expect(gone.place(along).at <= 0.001) }
    for progress in stride(from: 0.0, through: 1, by: 0.1) {
        let curl = PageCurl(width: 800, progress: progress)
        let pieces = curl.pieces(16)
        #expect(pieces.first!.from == 0 && pieces.last!.to == 800)
        // Paper does not tear: neighbouring lines stay neighbours.
        for along in stride(from: 1.0, through: 800, by: 1) {
            #expect(abs(curl.place(along).at - curl.place(along - 1).at) <= 1.0001)
            #expect(abs(curl.place(along).height - curl.place(along - 1).height) <= 1.0001)
        }
        for (a, b) in zip(pieces, pieces.dropFirst()) { #expect(a.to == b.from && a.from <= a.to) }
    }
}

@Test func marksInAChapterHaveTheirPlaceInItsText() {
    let html = "<html><body><h1 id=\"one\">Ab c</h1><p>De<a name='two'/>f</p><div id=\"three\">\n<p id='four'>Gh</p></div><p id=\"end\"></p></body></html>"
    let text = ChapterText(html: Data(html.utf8))
    #expect(text.marks == ["one": 0, "two": 7, "three": 9, "four": 9, "end": 11])
    #expect(text.length == 11)
}
