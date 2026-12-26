@testable import BooksCore
import Foundation
import Testing

@Test func eveningsWarmThePageSlowly() {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "UTC")!
    func at(_ hour: Int, _ minute: Int = 0) -> Double {
        PageWarmth.evenings.amount(at: calendar.date(from: DateComponents(year: 2026, month: 1, day: 5, hour: hour, minute: minute))!, calendar: calendar)
    }
    #expect(at(12) == 0)
    #expect(at(19, 59) == 0)
    #expect(at(20, 30) == 0.5)
    #expect(at(21) == 1)
    #expect(at(2) == 1)
    #expect(at(6, 30) == 0.5)
    #expect(at(7) == 0)
    #expect(PageWarmth.off.amount(at: Date()) == 0)
    #expect(PageWarmth.always.amount(at: Date()) == 1)
}

private func picture(_ box: PageTrim.Box?, paper: UInt8 = 250, speck: Bool = false) -> [UInt8] {
    var dots = [UInt8](repeating: paper, count: 100 * 140)
    if let box {
        for y in Int(box.top * 140)..<Int(box.bottom * 140) { for x in Int(box.left * 100)..<Int(box.right * 100) { dots[y * 100 + x] = 20 } }
    }
    if speck { dots[5 * 100 + 5] = 0 }
    return dots
}

@Test func thePrintingIsFoundOnAPage() throws {
    let box = PageTrim.Box(left: 0.2, top: 0.1, right: 0.8, bottom: 0.9)
    let found = try #require(PageTrim.ink(picture(box, speck: true), width: 100, height: 140))
    #expect(abs(found.left - 0.2) < 0.02 && abs(found.right - 0.8) < 0.02 && abs(found.top - 0.1) < 0.02 && abs(found.bottom - 0.9) < 0.02)
    #expect(PageTrim.ink(picture(nil, paper: 230, speck: true), width: 100, height: 140) == nil)
}

@Test func pagesAreTrimmedAlikeAndNothingIsCutOff() {
    let odd = PageTrim.Box(left: 0.20, top: 0.1, right: 0.85, bottom: 0.9), even = PageTrim.Box(left: 0.15, top: 0.1, right: 0.80, bottom: 0.9)
    var inks: [PageTrim.Box?] = (0..<40).map { $0 % 2 == 0 ? odd : even }
    inks[0] = .whole                                                                    // the cover
    inks[7] = nil                                                                       // an empty page
    inks[12] = PageTrim.Box(left: 0.05, top: 0.1, right: 0.95, bottom: 0.6)             // a wide picture
    inks[20] = PageTrim.Box(left: 0.20, top: 0.1, right: 0.6, bottom: 0.3)              // the end of a chapter
    let boxes = PageTrim.boxes(for: inks)
    #expect(boxes[0] == .whole)
    #expect(boxes[7] == .whole)
    #expect(boxes[12].left <= 0.05 && boxes[12].right >= 0.95)
    #expect(boxes[20] == boxes[2])
    #expect(boxes[2].left < 0.2 && boxes[2].left > 0.12 && boxes[2].right > 0.85 && boxes[2].right < 0.93)
    #expect(abs(boxes[2].width - boxes[3].width) < 0.0001 && boxes[2].height == boxes[3].height)
    for (ink, box) in zip(inks, boxes) {
        guard let ink else { continue }
        #expect(box.left <= ink.left && box.right >= ink.right && box.top <= ink.top && box.bottom >= ink.bottom)
    }
    // Too few pages to tell, and pages with no edges.
    #expect(PageTrim.boxes(for: [odd, even]) == [.whole, .whole])
    #expect(PageTrim.boxes(for: Array(repeating: .whole, count: 10)).allSatisfy { $0 == .whole })
}

@Test func theMorningAfterASleepTimerOffersAWayBack() {
    let now = Date()
    let mark = SleepMark(editionID: "a", from: 1_000_000, to: 2_800_000, at: now.addingTimeInterval(-8 * 3600))
    #expect(mark.isWorthOffering(editionID: "a", positionMs: 2_800_000, now: now))
    #expect(mark.choices.map(\.positionMs) == [2_500_000, 2_200_000, 1_600_000, 1_000_000])
    #expect(!mark.isWorthOffering(editionID: "b", positionMs: 2_800_000, now: now))
    // Already somewhere else, straight away, or long ago.
    #expect(!mark.isWorthOffering(editionID: "a", positionMs: 3_500_000, now: now))
    #expect(!mark.isWorthOffering(editionID: "a", positionMs: 2_800_000, now: mark.at.addingTimeInterval(60)))
    #expect(!mark.isWorthOffering(editionID: "a", positionMs: 2_800_000, now: mark.at.addingTimeInterval(5 * 86_400)))
    // A short timer has only one place to go back to.
    #expect(SleepMark(editionID: "a", from: 0, to: 300_000, at: now).choices.map(\.positionMs) == [0])
}

@Test func aQuietVoiceIsLiftedAndALoudOneLeftAlone() {
    var quiet = VoiceBoost(), loud = VoiceBoost()
    for _ in 0..<200 {
        _ = quiet.next(rms: 0.06, seconds: 0.05)
        _ = loud.next(rms: 0.25, seconds: 0.05)
    }
    #expect(abs(quiet.gain - VoiceBoost.target / 0.06) < 0.1)
    #expect(loud.gain == 1)
    // A pause does not turn the hiss up.
    let before = quiet.gain
    _ = quiet.next(rms: 0.001, seconds: 3)
    #expect(quiet.gain == before)
    // Nothing gets past full scale, and ordinary sound is not bent.
    #expect(VoiceBoost.limit(3) <= 1 && VoiceBoost.limit(-3) >= -1 && VoiceBoost.limit(0.5) == 0.5)
}

@Test func liftingWorksOnTheSoundItself() {
    var boost = VoiceBoost()
    var last: Float = 0
    for _ in 0..<100 {
        var samples = (0..<2205).map { 0.08 * sinf(Float($0) * 0.06) }
        samples.withUnsafeMutableBufferPointer { boost.lift([$0], seconds: 0.05) }
        last = samples.map(abs).max() ?? 0
    }
    #expect(last > 0.24 && last < 0.34, "peak \(last)")
}

@Test func theWordBeingSaidIsFound() {
    var map = AlignmentMap(resources: [.init(href: "one.xhtml", chars: 60)], points: [[0, 0, 1000], [0, 30, 9000]], words: [[6, 400, 7, 500], []])
    #expect(map.word(at: 500) == nil)
    #expect(map.word(at: 1000) == SpokenWord(href: "one.xhtml", at: 0))
    #expect(map.word(at: 1400)?.at == 6)
    #expect(map.word(at: 1950)?.at == 13)
    #expect(map.word(at: 7000) == nil)
    #expect(map.word(at: 9100)?.at == 30)
    map.words = nil
    #expect(map.word(at: 1000) == nil)
}

@Test func aScannedBookIsSearchedByTheWordsReadOffItsPages() throws {
    let json = #"{"pages":[{"page":2,"lines":[["The lighthouse keeper",0.1,0.2,0.42,0.03],["climbed the stairs.",0.1,0.24,0.38,0.03]]}]}"#
    let scan = try JSONDecoder().decode(ScanText.self, from: Data(json.utf8))
    #expect(try JSONDecoder().decode(ScanText.self, from: JSONEncoder().encode(scan)) == scan)
    let hit = try #require(scan.find("Keeper  climbed").first)
    #expect(hit.page == 2 && hit.match == "keeper climbed" && hit.before == "The lighthouse " && hit.after == " the stairs.")
    #expect(hit.boxes.count == 2)
    #expect(abs(hit.boxes[0].x - 0.4) < 0.001 && hit.boxes[0].y == 0.2)
    #expect(hit.boxes[1].x == 0.1 && abs(hit.boxes[1].width - 0.14) < 0.001)
    #expect(scan.find("whale").isEmpty && scan.find("  ").isEmpty && scan.find("(").isEmpty)
}

@Test func aChapterIsReadOutSentenceBySentence() {
    let html = Data("<html><head><title>x</title></head><body><h1>The Sea</h1><p>It  rose.<sup>1</sup> We <b>ran</b>!</p><p>* * *</p><p>Caf\u{e9} \u{1F600} open.</p></body></html>".utf8)
    let text = ChapterText.spoken(html: html)
    #expect(text.utf16.count == ChapterText(html: html).length)
    let phrases = SpeechText.phrases(in: text, language: "en")
    #expect(phrases.map(\.say) == ["The Sea", "It rose.", "We ran!", "Caf\u{e9} \u{1F600} open."])
    let units = Array(text.utf16)
    #expect(phrases.allSatisfy { $0.at.count == $0.say.utf16.count && units[$0.from] == $0.say.utf16.first })
}

@Test func aPrintedPageIsReadAsParagraphs() {
    let rows: [(String, Double, Double, Double)] = [
        ("THE SEA", 180, 60, 16), ("The light-", 160, 170, 10), ("house was dark. No one", 148, 172, 10),
        ("had come.", 136, 60, 10), ("Then a bell rang in the", 124, 171, 10), ("bay", 112, 30, 10), ("12", 20, 10, 10),
    ]
    let text = rows.map(\.0).joined(separator: "\n")
    var at = 0
    let lines = rows.map { row in
        defer { at += row.0.utf16.count + 1 }
        return SpeechText.Line(from: at, to: at + row.0.utf16.count, y: row.1, size: row.3, right: row.2)
    }
    let flowing = SpeechText.flowing(text, lines: lines)
    #expect(flowing.utf16.count == text.utf16.count)
    #expect(SpeechText.phrases(in: flowing, language: "en").map(\.say)
        == ["THE SEA", "The lighthouse was dark.", "No one had come.", "Then a bell rang in the bay"])
}

@Test func goalsSayHowFarAlongTheyAre() throws {
    let json = #"{"minutes_a_day":20,"books_a_year":null,"today_ms":456000,"days_met":3,"books_this_year":9}"#
    var goals = try JSONDecoder().decode(ReadingGoals.self, from: Data(json.utf8))
    #expect(goals.dayText == "7 of 20 minutes today. 3 days in a row.")
    #expect(goals.yearText == "9 finished this year")
    goals.todayMs = 1_300_000
    goals.daysMet = 1
    goals.booksAYear = 9
    #expect(goals.dayText == "Done for today." && goals.dayPart == 1)
    #expect(goals.yearText == "Reached: 9 books this year")
}

@Test func aQuoteLosesTheMarksAroundIt() {
    #expect(QuoteText.tidy("“Call me\n Ishmael.”") == "Call me Ishmael.")
    #expect(QuoteText.tidy("“Yes,” he said. “No.”") == "“Yes,” he said. “No.”")
}

@Test func theDayThisCopyStopsIsReadFromItsProfile() throws {
    let plist = """
    <?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>ExpirationDate</key><date>2026-12-31T12:00:00Z</date></dict></plist>
    """
    let profile = Data([0x30, 0x80, 0xFF]) + Data(plist.utf8) + Data([0x00, 0x31])
    let date = try #require(AppExpiry.expiry(in: profile))
    #expect(date.timeIntervalSince1970 == 1_798_718_400)
    #expect(AppExpiry.expiry(in: Data("nothing".utf8)) == nil)
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "UTC")!
    #expect(AppExpiry.reminder(for: date, now: date.addingTimeInterval(-5 * 86_400), calendar: calendar) == date.addingTimeInterval(-18 * 3600))
    #expect(AppExpiry.reminder(for: date, now: date.addingTimeInterval(-60), calendar: calendar) == nil)
    #expect(AppExpiry.isNear(date, now: date.addingTimeInterval(-86_400)) && !AppExpiry.isNear(date, now: date.addingTimeInterval(-3 * 86_400)))
}
