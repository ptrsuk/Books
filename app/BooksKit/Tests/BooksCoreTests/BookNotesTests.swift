@testable import BooksCore
import Foundation
import Testing

/// The same book, and the same answers, as the web reader's `ai/notes.test.ts`.
private let json = """
{"source":"e","audio":false,"model":"m","state":"done","done":3,"total":3,
 "sections":["text/one%201.xhtml","text/two.xhtml"],
 "parts":[{"start":[0,0],"end":[0,500],"summary":"Marta lights the lamp."},
          {"start":[0,500],"end":[1,100],"summary":"Tobin arrives."},
          {"start":[1,100],"end":[1,900],"summary":"Tobin is the thief."}],
 "names":[
  {"id":0,"kind":"person","names":[{"part":0,"text":"Marta"},{"part":1,"text":"Marta Quill"}],
   "called":[{"part":0,"text":"Marta"},{"part":1,"text":"Mrs. Quill"},{"part":2,"text":"the widow"}],
   "notes":[{"part":0,"text":"Keeps the light."},{"part":2,"text":"Was robbed by Tobin."}],
   "ties":[{"part":1,"to":1,"how":"grandmother"},{"part":2,"to":1,"how":"victim"}],
   "seen":[[0,10],[0,400],[1,50],[1,300]]},
  {"id":1,"kind":"person","names":[{"part":1,"text":"Tobin"}],"called":[{"part":1,"text":"Tobin"}],
   "notes":[{"part":1,"text":"Carries the oil."},{"part":2,"text":"The thief."}],"ties":[],
   "seen":[[0,600],[1,20],[1,60],[1,200],[1,210],[1,220]]}]}
"""
private let notes = try! JSONDecoder().decode(BookNotes.self, from: Data(json.utf8))
private func page(_ from: Int, _ to: Int, _ href: String = "text/two.xhtml") -> ReadSoFar {
    ReadSoFar(page: BookSpot(href: href, offset: from), end: BookSpot(href: href, offset: to))
}

@Test func nothingIsKnownOnTheFirstPage() {
    #expect(notes.people(at: page(0, 300, "text/one 1.xhtml")).isEmpty)
    #expect(notes.story(at: page(0, 300, "text/one 1.xhtml").end).isEmpty)
    #expect(notes.people(at: page(0, 9, "elsewhere")).isEmpty)
}

@Test func aPartShowsOnceItsLastWordWasOnThePageAndNothingOfTheNext() {
    let people = notes.people(at: page(60, 200))
    #expect(people.map(\.name) == ["Marta Quill", "Tobin"])
    #expect(people[0].notes == ["Keeps the light."])
    #expect(people[0].also == ["Mrs. Quill"])
    #expect(people[0].ties == [.init(id: 1, name: "Tobin", how: "grandmother")])
    #expect(people[0].last == BookSpot(href: "text/two.xhtml", offset: 50))
    #expect(people[0].first == BookSpot(href: "text/one%201.xhtml", offset: 10))
    #expect(people[1].notes == ["Carries the oil."])
    #expect(people[1].seen == 3)
    let shown = "\(notes.people(at: page(60, 899)))\(notes.story(at: page(60, 899).end))"
    for secret in ["thief", "robbed", "victim", "widow"] { #expect(!shown.contains(secret)) }
}

@Test func nobodyIsNamedByATieBeforeTheyAreMet() {
    var early = notes
    early.names[0].ties = [.init(part: 0, to: 1, how: "grandmother")]
    #expect(early.people(at: page(400, 520, "text/one 1.xhtml"))[0].ties.isEmpty)
}

/// Who is named on the page itself, in the order they come.
@Test func thoseOnThePageComeInOrder() {
    func at(_ from: Int, _ to: Int) -> [String] { notes.onPage(notes.people(at: page(from, to)), at: page(from, to)).map(\.name) }
    #expect(at(10, 100) == ["Tobin", "Marta Quill"])
    #expect(at(40, 55) == ["Marta"])
    #expect(at(60, 200) == ["Tobin"])
    #expect(at(110, 200).isEmpty)
}

/// This chapter up to the page, and at its beginning what came before.
@Test func theChapterIsToldAsFarAsThePage() {
    func at(_ offset: Int, _ chapter: BookSpot) -> (inChapter: Bool, told: [String]) {
        notes.lately(at: ReadSoFar(page: BookSpot(href: "text/two.xhtml", offset: 0), end: BookSpot(href: "text/two.xhtml", offset: offset), chapter: chapter))
    }
    let second = BookSpot(href: "text/two.xhtml", offset: 100)
    #expect(at(899, second) == (false, ["Tobin arrives."]))
    #expect(at(900, second) == (true, ["Tobin is the thief."]))
    #expect(at(900, BookSpot(href: "text/one 1.xhtml", offset: 0)).told.count == 3)
}

/// Only people already met, once a page or so, under names and not under "the widow".
@Test func namesInTheChapterAreThoseOfPeopleMet() {
    #expect(notes.names(in: page(0, 300, "text/one 1.xhtml").end).isEmpty)
    let marks = notes.names(in: page(60, 200).end)
    #expect(marks == [.init(id: 1, at: 20, words: ["Tobin"]), .init(id: 0, at: 50, words: ["Marta", "Mrs. Quill", "Marta Quill"])])
    var far = notes
    far.names[1].seen = [.init(1, 20), .init(1, 1400), .init(1, 1600), .init(1, 3200)]
    far.names[1].seenFrom = [1, 1, 1, 2]
    #expect(far.names(in: page(60, 200).end).filter { $0.id == 1 }.map(\.at) == [20, 1600])
    far.names[1].kind = "place"
    #expect(far.names(in: page(60, 200).end).map(\.id) == [0])
}

/// Somebody named on the first pages turns out, two parts on, to be Tobin.
@Test func aNameIsKeptBackUntilItIsToldWhoseItIs() {
    var later = notes
    later.names[1].seenFrom = [2, 1, 1, 1, 1, 1]
    #expect(later.people(at: page(60, 200))[1].first == BookSpot(href: "text/two.xhtml", offset: 20))
    #expect(later.people(at: page(800, 900))[0].first == BookSpot(href: "text/one%201.xhtml", offset: 600))
}

@Test func theWholeStoryAtTheEndTheLatestFirst() {
    #expect(notes.story(at: BookSpot(href: "text/two.xhtml", progression: 1)).first?.text == "Tobin is the thief.")
}

@Test func anAudiobookGoesByTheClock() {
    var heard = notes
    heard.audio = true
    heard.sections = []
    for index in heard.parts.indices { heard.parts[index].start = .init(0, index * 1000); heard.parts[index].end = .init(0, index * 1000 + 1000) }
    #expect(heard.spot(of: BookSpot(audioMs: 1500)) == .init(0, 1500))
    #expect(heard.partsBefore(.init(0, 1999)) == 1)
    #expect(heard.story(at: BookSpot(audioMs: 2000)).first == ToldPart(text: "Tobin arrives.", from: BookSpot(audioMs: 1000)))
}

@Test func aPDFGoesByItsPages() {
    var pdf = notes
    pdf.sections = ["page=1", "page=2"]
    #expect(pdf.story(at: BookSpot(href: "page=1", progression: 1)).map(\.text) == ["Marta lights the lamp."])
    #expect(pdf.story(at: BookSpot(href: "page=2", progression: 1)).count == 3)
}

@Test func namesAreFoundHoweverTheyAreCalled() {
    let people = notes.people(at: page(60, 200))
    for text in ["Marta", "Marta’s", "Mrs. Quill,", "Quill", "Miss Quill", "Old Marta Quill"] {
        #expect(NameText.called(text, among: people).map(\.id) == [0], "\(text)")
    }
    #expect(NameText.called("lamp", among: people).isEmpty)
    #expect(NameText.called("the", among: people).isEmpty)
    #expect(NameText.name(in: "“Sir Henry Baskerville,” ") == "Sir Henry Baskerville")
    #expect(NameText.name(in: "Every evening she told him that he was late again.") == nil)
    #expect(NameText.name(in: " … ") == nil)
}

@Test func numbersInAnAnswerLeadSomewhereOrAreLeftOut() throws {
    let answer = try JSONDecoder().decode(AiAnswer.self, from: Data(#"{"answer":"**She** keeps it [1].\n\n## He left [7].","places":[{"number":1,"text":"x","href":"a","offset":4,"percent":0.1}]}"#.utf8))
    #expect(answer.lines == [[.init(text: "She keeps it"), .init(text: "1", to: 1), .init(text: ".")], [.init(text: "He left"), .init(text: ".")]])
}

@Test func aReminderAfterThreeDaysInTheMiddleOfABook() {
    let row = ProgressRow(editionID: "e", locator: JSON.object([:]), percent: 0.4, finished: false, updatedAt: 0)
    let day: Millis = 86_400_000
    #expect(Away.days(since: row, now: 3 * day - 1) == nil)
    #expect(Away.days(since: row, now: 5 * day + 5) == 5)
    var early = row
    early.percent = 0.01
    #expect(Away.days(since: early, now: 9 * day) == nil)
    var done = row
    done.finished = true
    #expect(Away.days(since: done, now: 9 * day) == nil)
}

@Test func turningItOffSendsNothingElseAndTheOldKeyIsNotSentAgain() throws {
    #expect(String(decoding: try JSONEncoder().encode(AiDraft(provider: nil)), as: UTF8.self) == #"{"provider":null}"#)
    var draft = AiDraft(provider: .google)
    draft.model = "m"
    let sent = String(decoding: try JSONEncoder().encode(draft), as: UTF8.self)
    #expect(!sent.contains("api_key"))
    #expect(sent.contains(#""month_limit":null"#))
}

/// The same words as the web reader's `ai/usage.test.ts`, with commas for its dots.
@Test func whatWasUsedIsPutIntoWords() throws {
    #expect([0, 950, 1000, 12_340, 99_960, 250_400, 999_600, 1_240_000].map(AiWords.short) == ["0", "950", "1k", "12.3k", "100k", "250k", "1M", "1.2M"])
    #expect(AiWords.amount(requests: 63, tokens: 250_400) == "63 requests, 250k tokens")
    #expect(AiWords.amount(requests: 1, tokens: 950) == "1 request, 950 tokens")
    let answer = #"{"answer":"Yes.","places":[],"used":{"plan":"free","tokens_in":1000,"tokens_out":100,"cost":0.0}}"#
    let used = try JSONDecoder().decode(AiAnswer.self, from: Data(answer.utf8)).used
    #expect(used?.line == "Free plan · 1.1k tokens · nothing charged")
    let old = try JSONDecoder().decode(AiAnswer.self, from: Data(#"{"answer":"Yes.","places":[]}"#.utf8))
    #expect(old.used == nil)
}

@Test func usageOfAMonthNeverShowsMoneyThatIsNotCharged() throws {
    let sum = #""requests":63,"tokens_in":240000,"tokens_out":10400,"cost":0.21,"worth":0.21"#
    let text = """
    {"today":{\(sum)},"month":{\(sum)},"by":[{"what":"book",\(sum)}],"models":[],"months":[{"month":"2026-12",\(sum)}],
     "account":{"used_today":0.25,"used_month":1.5,"limit":10.0,"left":8.5,"free_used":3,"free_limit":50}}
    """
    let usage = try JSONDecoder().decode(AiUsage.self, from: Data(text.utf8))
    #expect(usage.by.first?.title == "Preparing books")
    #expect(usage.month.line(plan: .paid, limit: 5) == "$0.21 of $5.00")
    #expect(usage.month.line(plan: .unknown, limit: nil) == "Up to $0.21")
    #expect(usage.account?.line(.paid) == "OpenRouter says of this key: $1.50 this month, $0.25 today, $8.50 left of its limit of $10.00.")
    #expect(usage.month.line(plan: .free, limit: nil) == "$0.21, all of it from before this plan")
    var free = usage.month
    free.cost = 0
    #expect(free.line(plan: .free, limit: 5) == "Nothing charged. On a paid plan it would be $0.21")
    #expect(free.line(plan: .unknown, limit: nil) == "Price not known")
}

@Test func thePlanIsKnownOrSaidToBeUnknown() throws {
    let about = { (plan: String) in try JSONDecoder().decode(AiAbout.self, from: Data(#"{"on":true,"allowed":true\#(plan)}"#.utf8)).plan }
    #expect(try about(#","plan":"home""#) == .home)
    #expect(try about(#","plan":"family""#) == .unknown)
    #expect(try about("") == nil)
    var draft = AiDraft(provider: .google)
    draft.plan = .free
    #expect(String(decoding: try JSONEncoder().encode(draft), as: UTF8.self).contains(#""plan":"free""#))
    let found = AiBookAbout.Estimate(requests: 66, tokensIn: 240_000, tokensOut: 10_000, cost: 0)
    #expect(AiWords.estimate(.free, found) == "It takes about 66 requests and 250k tokens of the free plan, and nothing is charged.")
    #expect(AiWords.estimate(nil, .init(cost: 0.05)) == "This costs about $0.05, once.")
}
