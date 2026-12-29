@testable import BooksCore
import Foundation
import Testing

@Test func wordsStayAsLongAsTheyNeed() {
    let words = SpeedText.words(in: "“Well,” said Mr. Bumble. He—paused  *** and sat.")
    #expect(words.map(\.text) == ["“Well,”", "said", "Mr.", "Bumble.", "He—", "paused", "and", "sat."])
    #expect(words.map(\.first) == [true, false, false, false, true, false, false, false])
    #expect(words[0].weight == 1.5 && words[1].weight == 1 && words[2].weight == 1 && words[3].weight == 2.2)
    // The stars after it are a pause.
    #expect(words[4].weight == 1.5 && words[5].weight == 2)
    #expect(words[1].at == 8)
}

@Test func aLongDashStandsBetweenTwoWords() {
    let words = SpeedText.words(in: "“—Well,” how long precisely—having no—”")
    #expect(words.map(\.text) == ["“—Well,”", "how", "long", "precisely—", "having", "no—”"])
    #expect(words[4].at == words[3].at)
}

@Test func aVeryLongWordComesInParts() {
    let words = SpeedText.words(in: "the bramble-bush-from-over-there Donaudampfschifffahrtsgesellschaft")
    #expect(words.allSatisfy { $0.text.count <= 18 })
    #expect(words[1].text == "bramble-bush-from-")
    #expect(Set(words.dropFirst().map(\.at)) == [4, 33])
}

@Test func theEyeRestsBeforeTheMiddle() {
    #expect(["a", "word", "reading", "“word”", "characteristics"].map(SpeedText.pivot) == [0, 1, 2, 2, 4])
}

@Test func sentencesAreGoneBackAndOnTo() {
    let words = SpeedText.words(in: "One two three. Four five six. Seven.")
    #expect(SpeedText.index(in: words, at: 0) == 0)
    #expect(SpeedText.index(in: words, at: 5) == 1)
    #expect(SpeedText.index(in: words, at: 14) == 2)
    #expect(SpeedText.sentenceBack(in: words, from: 5) == 3)
    #expect(SpeedText.sentenceBack(in: words, from: 3) == 0)
    #expect(SpeedText.sentenceBack(in: words, from: 4) == 0)
    #expect(SpeedText.sentenceOn(in: words, from: 1) == 3)
    #expect(SpeedText.sentenceOn(in: words, from: 6) == 7)
    #expect(SpeedText.sentenceBack(in: [], from: 0) == 0)
}

@Test func whatWasFoundIsMarked() throws {
    let json = #"{"results":[{"work":{"id":"w","title":"T","authors":[]},"edition_id":"e","kind":"epub","count":1,"places":[{"href":"a.xhtml","offset":5,"fraction":0.314,"chapter":"One","text":"…a crooked post stood by the post","marks":[[3,7],[11,4],[29,4]]}]}],"more":false,"waiting":2}"#
    let found = try JSONDecoder().decode(InsideResults.self, from: Data(json.utf8))
    let place = try #require(found.results.first?.places.first)
    #expect(place.pieces.filter(\.found).map(\.text) == ["crooked", "post", "post"])
    #expect(place.pieces.map(\.text).joined() == place.text)
    #expect(place.quote.before == "…a " && place.quote.match == "crooked post" && place.quote.after == " stood by the post")
    #expect(place.whereabouts == "One · 31%")
    #expect(InsideResults.Place(href: "page=12", offset: 0, fraction: 0.2, text: "x", marks: [[0, 9]]).whereabouts == "Page 12")
}

@Test func theYearIsInWeeks() {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "Europe/London")!
    calendar.firstWeekday = 2
    let today = calendar.date(from: DateComponents(year: 2026, month: 12, day: 27, hour: 1))!
    let year = YearCalendar(times: ["2026-12-27": 1_800_000, "2026-12-26": 20_000, "2025-12-28": 3_600_000, "2025-12-27": 9_000_000], today: today, calendar: calendar)
    let days = year.weeks.flatMap { $0 }.compactMap { $0 }
    #expect(days.count == 365 && days.first?.day == "2025-12-28" && days.last?.day == "2026-12-27")
    #expect(year.weeks.allSatisfy { $0.count == 7 } && year.weeks.last?.last??.day == "2026-12-27")
    #expect(days.last?.depth == 3 && days.first?.depth == 4)
    #expect(year.daysRead == 2 && year.months.count == 12)
}

@Test func fontsComeInFamilies() {
    let fonts = [OwnFont(id: "1", family: "lora"), OwnFont(id: "2", family: "Bitter", weights: "100 900"), OwnFont(id: "3", family: "lora", italic: true)]
    #expect(OwnFont.families(fonts) == ["Bitter", "lora"])
    #expect(fonts[1].weightRange == 100...900 && fonts[0].weightRange == nil)
}

@Test func coversFillTheFrameUnlessMuchWouldBeLost() {
    #expect(!CoverFit.showsWhole(width: 600, height: 900))
    #expect(!CoverFit.showsWhole(width: 590, height: 1000))
    #expect(!CoverFit.showsWhole(width: 3, height: 4))
    #expect(CoverFit.showsWhole(width: 1736, height: 2992))
    #expect(CoverFit.showsWhole(width: 1000, height: 1000))
    #expect(!CoverFit.showsWhole(width: 0, height: 0))
}
