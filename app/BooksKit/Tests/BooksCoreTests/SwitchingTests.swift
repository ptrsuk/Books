import Foundation
import Testing
@testable import BooksCore

// The same cases as the web reader's tests (web/src/align, web/src/reader),
// so the two switch, number pages and find headings alike.

private let map = AlignmentMap(
    resources: [.init(href: "front.xhtml", chars: 1000), .init(href: "ch1.xhtml", chars: 10000),
                .init(href: "ch2.xhtml", chars: 20000), .init(href: "notes.xhtml", chars: 50000)],
    points: [[1, 0, 30_000], [1, 500, 60_000], [1, 9000, 600_000], [2, 200, 700_000], [2, 10000, 1_300_000]])

@Test func findsTheAudioForAPlaceInTheBook() {
    #expect(map.toAudio(href: "ch1.xhtml", progression: 0) == 30_000)
    #expect(map.toAudio(href: "ch1.xhtml", progression: 0.06) == 60_000)
    #expect(map.toAudio(href: "ch1.xhtml", progression: 0.95) == 600_000)
    #expect(map.toAudio(href: "ch2.xhtml", progression: 0.5) == 1_300_000)
    #expect(map.toAudio(href: "ch2.xhtml", progression: 0) == 700_000)
    #expect(map.toAudio(href: "front.xhtml", progression: 0.5) == nil)
    #expect(map.toAudio(href: "missing.xhtml", progression: 0) == nil)
}

@Test func startsFromTheFirstSentenceThatBeginsOnThePage() {
    #expect(map.firstOnPage(href: "ch1.xhtml", from: 0.01, to: 0.1) == 60_000)
    #expect(map.firstOnPage(href: "ch1.xhtml", from: 0.1, to: 0.2) == nil)
    let pair = ReadListenPair(bookID: "b", audioID: "a", map: map)
    #expect(pair.audioMs(at: BookPlace(href: "ch1.xhtml", progression: 0, offset: 100), until: 0.1) == 60_000)
    // No sentence begins on the page: the one still being said.
    #expect(pair.audioMs(at: BookPlace(href: "ch1.xhtml", progression: 0.1), until: 0.2) == 60_000)
}

@Test func goesOnFromTheWordsLastHeardWhenTheyAreOnThePage() {
    let pair = ReadListenPair(bookID: "b", audioID: "a", map: map)
    let page = BookPlace(href: "ch1.xhtml", progression: 0)
    #expect(pair.audioMs(at: page, until: 0.1, heard: 65_000) == 65_000)
    #expect(pair.audioMs(at: page, until: 0.1, heard: 610_000) == 30_000)
    #expect(pair.audioMs(at: page, until: 0.1) == 30_000)
}

@Test func findsThePlaceInTheBookForATime() {
    #expect(map.toBook(ms: 61_000) == BookPlace(href: "ch1.xhtml", progression: 0.05, offset: 500))
    #expect(map.toBook(ms: 10_000) == BookPlace(href: "ch1.xhtml", progression: 0, offset: 0))
    #expect(map.toBook(ms: 300_000) == nil)
    #expect(map.toBook(ms: 2_000_000) == nil)
}

@Test func aPlaceSurvivesBeingStored() throws {
    let place = BookPlace(href: "ch1.xhtml", progression: 0.05, offset: 500, percent: 0.2)
    let locator = try #require(ReadListenPair.locator(place))
    #expect(ReadListenPair.place(try #require(JSON(text: locator.text)), percent: 0.2) == place)
}

@Test func readsChapterNumbersHoweverTheyAreWritten() {
    #expect(RoughMatch.key("Chapter 12: The Whale") == ("the whale", 12))
    #expect(RoughMatch.key("CHAPTER XIV.") == ("", 14))
    #expect(RoughMatch.key("Chapter Seven") == ("", 7))
    #expect(RoughMatch.key("Epilogue") == ("epilogue", nil))
    #expect(RoughMatch.key("Chapter Mix") == ("chapter mix", nil))
}

private func edition(_ kind: String, _ titles: [String], href: (Int) -> String? = { _ in nil }, durationMs: Int? = nil) throws -> Edition {
    let chapters: [[String: Any]] = titles.enumerated().map { index, title in
        var chapter: [String: Any] = ["index": index, "title": title]
        if let href = href(index) { chapter["href"] = href } else { chapter["start_ms"] = index * 1000 }
        return chapter
    }
    var body: [String: Any] = ["id": kind, "work_id": "w", "kind": kind, "chapters": chapters]
    body["duration_ms"] = durationMs
    return try JSONDecoder().decode(Edition.self, from: JSONSerialization.data(withJSONObject: body))
}

@Test func pairsChaptersByTitleThenByNumber() throws {
    let book = try edition("epub", ["Title Page", "I", "Chapter 1. Loomings", "Chapter II", "Epilogue"], href: { "c\($0).xhtml#top" })
    let audio = try edition("audio", ["Opening Credits", "Loomings", "Chapter 2", "Epilogue"], durationMs: 5000)
    #expect(RoughMatch.anchors(book: book, audio: audio) == [
        .init(href: "c2.xhtml", startMs: 1000, endMs: 2000),
        .init(href: "c3.xhtml", startMs: 2000, endMs: 3000),
        .init(href: "c4.xhtml", startMs: 3000, endMs: 5000),
    ])
    let shared = try edition("epub", ["Loomings", "Epilogue"], href: { "all.xhtml#\($0)" })
    #expect(RoughMatch.anchors(book: shared, audio: audio).isEmpty)
}

@Test func guessesNearThePlaceWhenNothingIsLinedUp() {
    let pair = ReadListenPair(bookID: "b", audioID: "a", anchors: [.init(href: "c1.xhtml", startMs: 1000, endMs: 3000)], durationMs: 10_000)
    #expect(pair.audioMs(at: BookPlace(href: "c1.xhtml", progression: 0.25, percent: 0.9)) == 1500)
    #expect(pair.audioMs(at: BookPlace(href: "c9.xhtml", progression: 0.25, percent: 0.9)) == 9000)
    #expect(pair.bookPlace(ms: 1500)?.progression == 0.25)
    #expect(pair.bookPlace(ms: 9000) == BookPlace(href: nil, progression: 0, percent: 0.9))
}

@Test func numbersPagesByTheLengthOfTheText() {
    let pages = PageMap([("a.xhtml", 100), ("b.xhtml", 4500), ("c.xhtml", 1501)])
    #expect(pages.total == 6)
    #expect(pages.page(href: "a.xhtml", fraction: 1) == 1)
    #expect(pages.page(href: "b.xhtml", offset: 1499) == 2)
    #expect(pages.page(href: "b.xhtml", offset: 1500) == 3)
    #expect(pages.page(href: "x.xhtml", fraction: 0) == nil)
    for page in 1...6 {
        let place = pages.place(page: page)
        #expect(pages.page(href: place?.href ?? "", offset: place?.offset ?? -1) == page)
    }
}

@Test func measuresAChaptersTextAsTheAlignmentToolDoes() {
    func length(_ html: String) -> Int { ChapterText(html: Data(html.utf8)).length }
    #expect(length("<html><head><title>Not this</title><style>p{}</style></head><body><p>One  two</p>\n<p>three</p></body></html>") == "One two three".count)
    #expect(length("<p>a<br/>b</p><!-- <p>no</p> --><p title=\"a>b\">&amp;&#8212;&#x20;c</p>") == "a b &— c".count)
    #expect(length("<p>\u{1F600}é</p>") == 3)
    #expect(length("<ruby>字<rt>ji</rt></ruby>") == 1)
    #expect(length("<p>one<i> two</i>three</p>") == "one twothree".count)
    #expect(length("") == 0)
    #expect(length("<p>cut off <b") == "cut off".count)
}

@Test func findsHeadingsInAChapter() {
    let long = "<p>\(String(repeating: "Words and more words. ", count: 60))</p>"
    let tagged = ChapterText(html: Data("<body><h1>One</h1>\(long)<h2 class=\"x\">Ins<i>ide</i></h2></body>".utf8)).headings()
    #expect(tagged.map(\.title) == ["One", "Inside"])
    #expect(tagged.map(\.level) == [0, 1])
    #expect(tagged[1].offset == 4 + 22 * 60)
    let plain = ChapterText(html: Data("<p align=\"center\"><b>Chapter 1</b></p>\(long)<p class=\"chapter-head\"><b>The Sea</b></p><p>Yes</p><ul><li><p><b>LISTED</b></p></li></ul>".utf8)).headings()
    #expect(plain.map(\.title) == ["Chapter 1", "The Sea"])
}

@Test func knowsALineThatNamesAChapter() {
    for line in ["Chapter 4", "CHAPTER XII.", "Chapter Seven: The Whale", "Part Two", "Epilogue", "Book One The Gathering", "Chapter 3 – Home"] {
        #expect(HeadingRules.saysChapter(line), "\(line)")
    }
    for line in ["Part one of the plan was simple.", "Chapter and verse", "Introduction to the art of war in the north", "He read chapter 4", "Book a table"] {
        #expect(!HeadingRules.saysChapter(line), "\(line)")
    }
}

@Test func aHeadingNeedsMoreThanOneSign() {
    func look(_ text: String = "The Long Way Home", scale: Double = 1, bold: Bool = false, centred: Bool = false, name: String = "") -> Bool {
        HeadingRules.looksLikeHeading(.init(text: text, scale: scale, bold: bold, centred: centred, name: name))
    }
    #expect(!look())
    #expect(!look(bold: true))
    #expect(look(bold: true, centred: true))
    #expect(look(scale: 1.5))
    #expect(look(centred: true, name: "chapter-title"))
    #expect(look("Chapter 2", centred: true))
    #expect(!look("Chapter 2"))
    #expect(!look("He was gone.", bold: true, centred: true))
    #expect(!look("* * *", scale: 1.5, centred: true))
}

@Test func makesContentsForAPDFFromItsHeadings() {
    func line(_ page: Int, _ text: String, size: Double = 10, bold: Bool = false, down: Double = 0.5, centred: Bool = false) -> PDFContents.Line {
        .init(page: page, text: text, size: size, bold: bold, down: down, centred: centred)
    }
    let lines: [PDFContents.Line] = (1...12).flatMap { page -> [PDFContents.Line] in
        var out = [line(page, "A HISTORY OF RIVERS", size: 14, bold: true, down: 0.04, centred: true)]
        if page % 4 == 1 { out += [line(page, "Chapter \((page + 3) / 4)", size: 18, down: 0.15), line(page, "The Source", size: 16, down: 0.2)] }
        if page == 3 { out.append(line(page, "1.2 Mills and Weirs", bold: true)) }
        out.append(line(page, "The river ran on past the mill and nobody in the valley hurried to follow it down."))
        out.append(line(page, String(page), down: 0.96, centred: true))
        return out
    }
    #expect(PDFContents.runningLines(lines, pages: 12) == ["a history of rivers", "#"])
    #expect(PDFContents.entries(lines, pages: 12) == [
        .init(title: "Chapter 1: The Source", level: 0, page: 1),
        .init(title: "1.2 Mills and Weirs", level: 1, page: 3),
        .init(title: "Chapter 2: The Source", level: 0, page: 5),
        .init(title: "Chapter 3: The Source", level: 0, page: 9),
    ])
    #expect(PDFContents.entries([line(1, "Only text here")], pages: 1).isEmpty)
}

@Test func findsTheSentenceBeingSpoken() throws {
    let said = try #require(map.sentence(at: 61_000))
    #expect(said.text == Passage(href: "ch1.xhtml", from: 500, to: 9000))
    #expect(said.startMs == 60_000 && said.endMs == 600_000)
    #expect(said.character(at: 60_000) == 500)
    #expect(said.character(at: 330_000) == 4750)
    // The last sentence of a chapter ends with it.
    #expect(map.sentence(at: 601_000)?.text == Passage(href: "ch1.xhtml", from: 9000, to: 10_000))
    #expect(map.sentence(at: 10_000) == nil)
    #expect(map.sentence(at: 300_000) == nil)
}

@Test func gathersWhatWasSaidBetweenTwoMomentsAcrossChapters() {
    #expect(map.heard(from: 65_000, to: 90_000) == [Passage(href: "ch1.xhtml", from: 500, to: 9000)])
    #expect(map.heard(from: 610_000, to: 705_000) == [Passage(href: "ch1.xhtml", from: 9000, to: 10_000),
                                                      Passage(href: "ch2.xhtml", from: 200, to: 10_000)])
    #expect(map.heard(from: 0, to: 10_000).isEmpty)
}

@Test func timeLeftGoesByTheReadersOwnSpeed() {
    var pace = ReadingPace()
    #expect(pace.time(for: 1500) == 60_000)
    for _ in 0..<40 { pace.read(chars: 1500, ms: 30_000) }
    #expect(pace.time(for: 1500) > 30_000 && pace.time(for: 1500) < 33_000)
    // Leafed through, left open, nearly empty: none of it is reading.
    let before = pace
    pace.read(chars: 1500, ms: 2000)
    pace.read(chars: 1500, ms: 1_200_000)
    pace.read(chars: 100, ms: 5000)
    #expect(pace == before)
    // A change of pace shows.
    for _ in 0..<400 { pace.read(chars: 1500, ms: 30_000) }
    for _ in 0..<200 { pace.read(chars: 1500, ms: 90_000) }
    #expect(pace.time(for: 1500) > 70_000)
}

@Test func timeLeftIsSaidNoMoreCloselyThanItIsKnown() {
    #expect(ReadingPace.left(ms: 20_000, in: "chapter") == "Less than a minute left in chapter")
    #expect(ReadingPace.left(ms: 264_000, in: "chapter") == "4 min left in chapter")
    #expect(ReadingPace.left(ms: 183 * 60_000, in: "book") == "3 hr 5 min left in book")
    #expect(ReadingPace.left(ms: 119 * 60_000, in: "book") == "2 hr left in book")
}
