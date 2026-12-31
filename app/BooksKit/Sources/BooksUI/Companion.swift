import BooksCore
import SwiftUI

// People, the story so far and questions, for the book that is open: read or
// heard. Everything here goes only as far as the reader has got.

// MARK: What the server and this device know

extension AppModel {
    private static let aiKey = "ai.about"

    /// What the server last said about its AI service.
    func recallAi() {
        ai = UserDefaults.standard.data(forKey: Self.aiKey).flatMap { try? JSONDecoder().decode(AiAbout.self, from: $0) } ?? .off
    }

    func forgetAi() {
        UserDefaults.standard.removeObject(forKey: Self.aiKey)
        ai = .off
    }

    func learnAi(_ found: AiAbout) {
        // The settings are for the settings page; they are not kept.
        let kept = AiAbout(on: found.on, allowed: found.allowed, model: found.model, host: found.host, plan: found.plan)
        if ai != kept { ai = kept }
        UserDefaults.standard.set(try? JSONEncoder().encode(kept), forKey: Self.aiKey)
    }

    func refreshAi() async {
        guard let api else { return }
        do {
            learnAi(try await api.ai())
        } catch APIError.server(404, _, _) {
            learnAi(.off) // a server from before this existed
        } catch {} // out of reach, what it said last stands
    }

    // MARK: Notes kept for reading without a connection

    private func notesFile(_ editionID: String) -> URL? { files?.notesFolder.appendingPathComponent("\(editionID).json") }

    func storedNotes(_ editionID: String) async -> BookNotes? {
        guard let file = notesFile(editionID) else { return nil }
        return await Task.detached { (try? Data(contentsOf: file)).flatMap { try? JSONDecoder().decode(BookNotes.self, from: $0) } }.value
    }

    /// Fetches what is known of a book and keeps it here. Nil when nothing was read ahead.
    @discardableResult
    func fetchNotes(_ editionID: String) async throws -> BookNotes? {
        guard let api, let file = notesFile(editionID) else { return nil }
        do {
            let found = try await api.bookNotes(editionID)
            guard self.api === api else { return nil } // signed out meanwhile
            await Task.detached {
                guard let data = try? JSONEncoder().encode(found) else { return }
                try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
                try? data.write(to: file, options: .atomic)
            }.value
            return found
        } catch APIError.server(let status, _, _) where status == 404 || status == 409 {
            try? FileManager.default.removeItem(at: file)
            return nil
        }
    }

    /// Notes how long a book lay untouched, before opening it saves a new place.
    func noteDaysAway(_ work: Work) {
        let latest = work.editions.compactMap { snapshot.progress[$0.id] }.max { $0.updatedAt < $1.updatedAt }
        daysAway = Away.days(since: latest, now: Date().millis).map { (work.id, $0) }
    }

    /// Offered once, by whichever screen comes up with the book.
    fileprivate func takeDaysAway(_ work: Work) -> Int? {
        defer { daysAway = nil }
        return daysAway?.work == work.id ? daysAway?.days : nil
    }

    /// With a download come its people and story.
    func fetchNotesQuietly(_ edition: Edition) {
        guard ai.on else { return }
        Task { _ = try? await fetchNotes(edition.id) }
    }
}

/// What is known of the open book, and what was asked about it.
@MainActor
@Observable
final class Companion {
    struct Turn: Identifiable {
        let id = UUID()
        var question: String
        var answer: AiAnswer?
        var problem: String?
        var isWaiting: Bool { answer == nil && problem == nil }
    }

    let editionID: String
    let work: Work
    fileprivate let model: AppModel
    private(set) var notes: BookNotes?
    private(set) var turns: [Turn] = []
    /// Days the book lay untouched, while the reminder is still on offer.
    var away: Int?

    init(edition: Edition, work: Work, model: AppModel) {
        editionID = edition.id
        self.work = work
        self.model = model
        away = model.takeDaysAway(work)
    }

    var canAsk: Bool { model.ai.canAsk }
    /// There is something to show or somebody to ask.
    var isUseful: Bool { canAsk || notes != nil }

    /// From this device at once, then from the server, and again while the book is still being read ahead.
    func follow() async {
        if notes == nil { notes = await model.storedNotes(editionID) }
        while !Task.isCancelled, model.ai.on {
            await reload()
            guard notes?.state.isWorking == true else { return }
            try? await Task.sleep(for: .seconds(20))
        }
    }

    func reload() async {
        do {
            let found = try await model.fetchNotes(editionID)
            if found != notes { notes = found }
        } catch {} // out of reach, what is here stands
    }

    func answer(_ ask: AiAsk) async throws -> AiAnswer {
        guard let api = model.api else { throw APIError.notSignedIn }
        return try await api.askBook(editionID, ask)
    }

    func ask(_ question: String, here: ReadSoFar) {
        let question = question.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !question.isEmpty, turns.last?.isWaiting != true else { return }
        let before = turns.compactMap { turn in turn.answer.map { AiAsk.Before(question: turn.question, answer: $0.answer) } }.suffix(3)
        let turn = Turn(question: question)
        turns.append(turn)
        Task {
            var done = turn
            do {
                done.answer = try await answer(AiAsk(kind: .question, here: here, text: question, before: Array(before)))
            } catch {
                done.problem = error.localizedDescription
            }
            if let index = turns.firstIndex(where: { $0.id == turn.id }) { turns[index] = done }
        }
    }
}

// MARK: The sheet

/// How places are named and gone to, which a page and an audiobook do differently.
struct PlaceLinks {
    /// "Page 47", "2:03:11".
    var label: @MainActor (BookSpot) -> String?
    var go: @MainActor (BookSpot) -> Void
}

struct CompanionSheet: View {
    enum Tab: String, CaseIterable, Hashable { case people = "People", story = "Story", ask = "Ask" }

    let companion: Companion
    let links: PlaceLinks
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var tab: Tab
    @State private var path: [Int]
    @State private var kind: AskKind?
    /// Where the reader was when this was opened, not wherever a playing audiobook has got to since.
    @State private var opened: ReadSoFar
    /// Set where it stands beside the page: puts it away. Then it goes along with the page, and stays when a place is gone to.
    private let close: (() -> Void)?
    private let live: ReadSoFar
    private var here: ReadSoFar { close == nil ? opened : live }

    init(companion: Companion, here: ReadSoFar, links: PlaceLinks, tab: Tab = .people, person: Int? = nil, ask: AskKind? = nil, close: (() -> Void)? = nil) {
        self.close = close
        live = here
        self.companion = companion
        self.links = links
        _opened = State(initialValue: here)
        _tab = State(initialValue: tab)
        _path = State(initialValue: person.map { [$0] } ?? [])
        _kind = State(initialValue: ask)
    }

    private var going: PlaceLinks {
        PlaceLinks(label: links.label) { spot in
            if close == nil { dismiss() }
            links.go(spot)
        }
    }

    var body: some View {
        let people = companion.notes?.people(at: here) ?? []
        NavigationStack(path: $path) {
            Group {
                switch tab {
                case .people: PeopleList(people: people, companion: companion, here: here)
                case .story: StoryList(companion: companion, here: here, links: going, kind: $kind)
                case .ask: QuestionList(companion: companion, here: here, links: going)
                }
            }
            .bookPanel(companion.work)
            .navigationTitle(close == nil ? "About this book" : "About this page")
            .inlineTitle()
            .safeAreaInset(edge: .top) {
                PanelTabs(tabs: Tab.allCases, chosen: $tab, work: companion.work)
            }
            .toolbar {
                if let close {
                    ToolbarItem(placement: .primaryAction) { Button("Hide panel", systemImage: "sidebar.right", action: close) }
                } else {
                    ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
                }
            }
            .navigationDestination(for: Int.self) { id in
                if let person = people.first(where: { $0.id == id }) {
                    BookForm { PersonDetails(person: person, links: going) { path.append($0) } }
                        .formStyle(.grouped)
                        .bookPanel(companion.work)
                        .navigationTitle(person.name)
                        .inlineTitle()
                }
            }
        }
        .modifier(Quieter(on: close != nil))
        .task(id: companion.notes?.state.isWorking) { await companion.follow() }
    }
}

/// Said under everything a model wrote.
private struct WrittenBy: View {
    @Environment(AppModel.self) private var model
    var body: some View {
        if model.ai.canAsk {
            Text("Written by \(model.ai.model ?? "a model")\(model.ai.plan.map { " (\($0.title.lowercased()))" } ?? ""), from the pages up to where you are. It can be wrong.")
        }
    }
}

/// What stands in for notes that are not there yet.
private struct NotYet: View {
    @Environment(AppModel.self) private var model
    let companion: Companion
    let text: String

    var body: some View {
        if let notes = companion.notes, notes.state != .failed {
            Text(text).foregroundStyle(.secondary)
        } else if companion.canAsk {
            ReadAhead(editionID: companion.editionID) { await companion.reload() }
        } else {
            Text("This book has not been read ahead, so there is nothing to show here.").foregroundStyle(.secondary)
        }
    }
}

private struct PeopleList: View {
    let people: [BookName]
    let companion: Companion
    let here: ReadSoFar

    var body: some View {
        BookList {
            if people.isEmpty {
                Section {
                    NotYet(companion: companion, text: companion.notes?.done == 0
                           ? "The book is being read ahead. The first people show up here in a few minutes."
                           : "Nobody yet. The list grows as you read.")
                }
            }
            if !people.isEmpty, let notes = companion.notes, !notes.audio {
                let now = notes.onPage(people, at: here)
                Section {
                    if now.isEmpty { Text("Nobody you have met is named here.").foregroundStyle(.secondary) }
                    ForEach(now) { person in
                        NavigationLink(value: person.id) { NameRow(person: person) }
                    }
                } header: { PanelTitle("On this page") }
                let lately = notes.lately(at: here)
                if !lately.told.isEmpty {
                    Section {
                        ForEach(Array(lately.told.enumerated()), id: \.offset) { Text($0.element).textSelection(.enabled) }
                    } header: { PanelTitle(lately.inChapter ? "This chapter so far" : "Just before") }
                }
            }
            ForEach(BookName.Kind.allCases, id: \.self) { kind in
                let some = people.filter { $0.kind == kind }
                if !some.isEmpty {
                    Section {
                        ForEach(some) { person in
                            NavigationLink(value: person.id) { NameRow(person: person) }
                        }
                    } header: { PanelTitle(kind == .person ? "Everyone so far" : kind == .place ? "Places" : "Other") }
                }
            }
            Section {
                if !people.isEmpty, let notes = companion.notes {
                    if notes.state.isWorking {
                        Label("Still reading ahead: \(notes.done) of \(notes.total) parts.", systemImage: "hourglass").foregroundStyle(.secondary)
                    } else if notes.state == .failed, companion.canAsk {
                        ReadAhead(editionID: companion.editionID) { await companion.reload() }
                    }
                }
            } footer: { WrittenBy() }
        }
    }
}

/// The name of a part of the panel.
private struct PanelTitle: View {
    let title: String
    init(_ title: String) { self.title = title }
    var body: some View {
        Text(title).font(.big(23, relativeTo: .title3)).foregroundStyle(.primary).textCase(nil).accessibilityAddTraits(.isHeader)
    }
}

/// Beside the page the panel keeps its voice down: two sizes under the text
/// size of the device, unless that is one of the very large ones.
private struct Quieter: ViewModifier {
    let on: Bool
    @Environment(\.dynamicTypeSize) private var size
    func body(content: Content) -> some View {
        let all = DynamicTypeSize.allCases
        let at = all.firstIndex(of: size) ?? 0
        content.dynamicTypeSize(on && !size.isAccessibilitySize ? all[max(0, at - 2)] : size)
    }
}

private struct NameRow: View {
    let person: BookName
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(person.name).font(.body.weight(.semibold)).foregroundStyle(.primary)
            if let about = person.notes.last ?? person.ties.first?.how {
                Text(about).font(.subheadline).foregroundStyle(.secondary).lineLimit(2)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

private struct PersonDetails: View {
    let person: BookName
    let links: PlaceLinks
    var brief = false
    let open: (Int) -> Void

    var body: some View {
        Section {
            let notes = brief ? Array(person.notes.suffix(2)) : person.notes
            if notes.isEmpty { Text("Mentioned, and no more than that so far.").foregroundStyle(.secondary) }
            ForEach(Array(notes.enumerated()), id: \.offset) { Text($0.element).textSelection(.enabled) }
        } footer: {
            if !brief, !person.also.isEmpty { Text("Also called \(person.also.joined(separator: ", "))") }
        }
        if !person.ties.isEmpty {
            Section("To others") {
                ForEach(person.ties.prefix(brief ? 3 : 50)) { tie in
                    Button { open(tie.id) } label: {
                        LabeledContent(tie.name, value: tie.how).contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        if person.last != nil || (!brief && person.first != nil) {
            Section {
                place(person.last, "Last seen")
                if !brief { place(person.first, "First met") }
            }
        }
    }

    @ViewBuilder private func place(_ spot: BookSpot?, _ title: String) -> some View {
        if let spot {
            Button { links.go(spot) } label: {
                LabeledContent(title) { Text(links.label(spot) ?? "Go there") }.contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityHint("Goes to that place")
        }
    }
}

private struct StoryList: View {
    let companion: Companion
    let here: ReadSoFar
    let links: PlaceLinks
    @Binding var kind: AskKind?

    var body: some View {
        let story = companion.notes?.story(at: here.end) ?? []
        BookList {
            if companion.canAsk {
                Section {
                    choice(.recent, "What just happened?", "clock.arrow.circlepath")
                    if here.chapter != nil { choice(.chapter, "This chapter", "bookmark") }
                    choice(.story, "The story so far", "book")
                    if kind == .recap { choice(.recap, "Previously on…", "arrow.counterclockwise") }
                }
            }
            if story.isEmpty {
                Section { NotYet(companion: companion, text: "A summary is added here for every few pages you read.") }
            } else {
                Section {
                    ForEach(Array(story.enumerated()), id: \.offset) { _, part in
                        VStack(alignment: .leading, spacing: 6) {
                            Text(part.text).textSelection(.enabled)
                            Button(links.label(part.from).map { "From \($0.prefix(1).lowercased() + $0.dropFirst())" } ?? "Go there") { links.go(part.from) }
                                .buttonStyle(.borderless)
                                .font(.footnote.weight(.semibold))
                        }
                    }
                } header: { PanelTitle("As you read") }
            }
            Section {} footer: { WrittenBy() }
        }
    }

    @ViewBuilder private func choice(_ each: AskKind, _ title: String, _ icon: String) -> some View {
        Button { kind = kind == each ? nil : each } label: {
            Label(title, systemImage: icon).fontWeight(kind == each ? .semibold : nil)
        }
        .accessibilityAddTraits(kind == each ? .isSelected : [])
        if kind == each { Answered(companion: companion, ask: AiAsk(kind: each, here: here), links: links).id(each) }
    }
}

/// Asks once, and shows the answer.
private struct Answered: View {
    let companion: Companion
    let ask: AiAsk
    let links: PlaceLinks
    @State private var answer: AiAnswer?
    @State private var problem: String?
    @State private var round = 0

    var body: some View {
        Group {
            if let answer {
                AnswerText(answer: answer, links: links)
            } else if let problem {
                Trouble(problem: problem) { round += 1 }
            } else {
                Thinking()
            }
        }
        .task(id: round) {
            guard answer == nil else { return }
            problem = nil
            do {
                answer = try await companion.answer(ask)
            } catch is CancellationError {
            } catch {
                problem = error.localizedDescription
            }
        }
    }
}

private struct Trouble: View {
    let problem: String
    var again: (() -> Void)?
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Label(problem, systemImage: "exclamationmark.triangle").font(.subheadline)
            if let again { Button("Try again", action: again).buttonStyle(.bordered).font(.subheadline) }
        }
    }
}

private struct Thinking: View {
    @State private var slow = false
    var body: some View {
        HStack(spacing: 10) {
            ProgressView()
            Text(slow ? "Still thinking. A model at home can take a minute." : "Thinking…").foregroundStyle(.secondary)
        }
        .task {
            try? await Task.sleep(for: .seconds(12))
            if !Task.isCancelled { slow = true }
        }
    }
}

/// An answer, with the pages it rests on as links in the text.
private struct AnswerText: View {
    let answer: AiAnswer
    let links: PlaceLinks

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(Array(answer.lines.enumerated()), id: \.offset) { _, line in Text(styled(line)) }
            if let used = answer.used { Text(used.line).font(.caption).foregroundStyle(.secondary) }
        }
        .textSelection(.enabled)
        .environment(\.openURL, OpenURLAction { url in
            guard url.scheme == "earmark-passage", let number = url.host().flatMap(Int.init),
                  let place = answer.places.first(where: { $0.number == number }) else { return .discarded }
            links.go(place.spot)
            return .handled
        })
    }

    private func styled(_ line: [AiAnswer.Piece]) -> AttributedString {
        line.reduce(into: AttributedString()) { all, piece in
            guard let number = piece.to, let place = answer.places.first(where: { $0.number == number }) else {
                all += AttributedString(piece.text)
                return
            }
            var mark = AttributedString(links.label(place.spot).map { $0.replacingOccurrences(of: "Page ", with: "p.\u{a0}") } ?? piece.text)
            mark.link = URL(string: "earmark-passage://\(number)")
            mark.font = .footnote.weight(.semibold)
            all += AttributedString("\u{a0}")
            all += mark
        }
    }
}

private struct QuestionList: View {
    let companion: Companion
    let here: ReadSoFar
    let links: PlaceLinks
    @State private var text = ""
    @FocusState private var typing: Bool

    private static let suggestions = ["Who are the main characters so far?", "Why did that just happen?", "What do we know about where this takes place?"]

    var body: some View {
        if companion.canAsk {
            ScrollViewReader { proxy in
                BookList {
                    if companion.turns.isEmpty {
                        Section {
                            ForEach(Self.suggestions, id: \.self) { each in
                                Button(each) { companion.ask(each, here: here) }
                            }
                        } header: {
                            Text("Ask anything about the pages you have read. What comes later stays a secret.").textCase(nil)
                        }
                    }
                    ForEach(companion.turns) { turn in
                        Section {
                            Text(turn.question).font(.body.weight(.semibold))
                            if let answer = turn.answer {
                                AnswerText(answer: answer, links: links)
                            } else if let problem = turn.problem {
                                Trouble(problem: problem)
                            } else {
                                Thinking()
                            }
                        }
                        .id(turn.id)
                    }
                    if companion.turns.contains(where: { $0.answer != nil }) { Section {} footer: { WrittenBy() } }
                }
                .onChange(of: companion.turns.count) { _, _ in
                    if let last = companion.turns.last { withAnimation { proxy.scrollTo(last.id, anchor: .top) } }
                }
            }
            .safeAreaInset(edge: .bottom) {
                HStack(spacing: 10) {
                    TextField("Ask about the book", text: $text)
                        .focused($typing)
                        .submitLabel(.send)
                        .onSubmit(send)
                        .padding(.horizontal, 16).padding(.vertical, 10)
                        .glassEffect(.regular, in: .rect(cornerRadius: 22, style: .continuous))
                    Button(action: send) { Image(systemName: "arrow.up").font(.body.weight(.semibold)).frame(width: 24, height: 24) }
                        .buttonStyle(.accent)
                        .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || companion.turns.last?.isWaiting == true)
                        .accessibilityLabel("Ask")
                }
                .padding(.horizontal).padding(.vertical, 10)
            }
        } else {
            ContentUnavailableView("Asking needs the server and its AI service", systemImage: "questionmark.bubble")
        }
    }

    private func send() {
        guard companion.turns.last?.isWaiting != true else { return }
        companion.ask(String(text.prefix(900)), here: here)
        text = ""
        typing = false
    }
}

/// What to show of an open book: a name that was pointed at, or everything.
enum CompanionView: Identifiable, Equatable {
    /// Whose name it is, when that is known.
    case who(String, person: Int? = nil)
    case book(tab: CompanionSheet.Tab = .people, person: Int? = nil, ask: AskKind? = nil)

    var id: String {
        switch self {
        case .who(let name, let person): "who \(name) \(person ?? -1)"
        case .book(let tab, let person, let ask): "book \(tab.rawValue) \(person ?? -1) \(ask?.rawValue ?? "")"
        }
    }
}

extension View {
    /// The same sheets over a page and over the player.
    func companionSheet(_ shown: Binding<CompanionView?>, companion: Companion?, here: @escaping () -> ReadSoFar?, links: PlaceLinks) -> some View {
        sheet(item: shown) { view in
            if let companion, let now = here() {
                Group {
                switch view {
                case .who(let name, let person):
                    WhoSheet(name: name, whose: person, companion: companion, here: now, links: links) { shown.wrappedValue = .book(person: $0) }
                case .book(let tab, let person, let ask):
                    CompanionSheet(companion: companion, here: now, links: links, tab: tab, person: person, ask: ask)
                }
                }
                .bookSheet(companion.work)
                .environment(companion.model)
            }
        }
    }
}

// MARK: Who's this?

struct WhoSheet: View {
    let name: String
    var whose: Int?
    let companion: Companion
    let here: ReadSoFar
    let links: PlaceLinks
    /// Everything known of them, in the big sheet.
    let more: (Int) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var picked: Int?
    @State private var asking = false

    var body: some View {
        let met = companion.notes?.people(at: here) ?? []
        let one = met.filter { $0.id == whose }
        let people = one.isEmpty ? NameText.called(name, among: met) : one
        // Two people may share a name: the reader picks.
        let person = people.count == 1 ? people.first : people.first { $0.id == picked }
        let going = PlaceLinks(label: links.label) { spot in
            dismiss()
            links.go(spot)
        }
        NavigationStack {
            BookForm {
                if let person {
                    PersonDetails(person: person, links: going, brief: true) { more($0) }
                } else if people.count > 1 {
                    Section("Which one?") {
                        ForEach(people.prefix(6)) { each in
                            Button { picked = each.id } label: { NameRow(person: each).contentShape(.rect) }.buttonStyle(.plain)
                        }
                    }
                } else if !companion.canAsk {
                    Text("Nothing is known about this name yet.").foregroundStyle(.secondary)
                }
                if companion.canAsk, asking || people.isEmpty {
                    Section { Answered(companion: companion, ask: AiAsk(kind: .who, here: here, text: name), links: going) } footer: { WrittenBy() }
                } else if let person {
                    Section {
                        if companion.canAsk { Button("Tell me more", systemImage: "text.bubble") { asking = true } }
                        Button("Everything so far", systemImage: "person.text.rectangle") { more(person.id) }
                    }
                }
            }
            .formStyle(.grouped)
            .bookPanel(companion.work)
            .navigationTitle(person?.name ?? name)
            .inlineTitle()
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "xmark") { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
    }
}

/// "Previously on…", after some days away.
struct RecapBar: View {
    let title: String
    let days: Int
    let remind: () -> Void
    let dismiss: () -> Void

    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 1) {
                Text("Previously on \(title)…").font(.subheadline.weight(.semibold)).lineLimit(1)
                Text("You were last here \(days) days ago.").font(.footnote).foregroundStyle(.secondary).lineLimit(1).minimumScaleFactor(0.85)
            }
            Button("Remind me", action: remind).buttonStyle(.accent).font(.subheadline.weight(.semibold)).lineLimit(1).fixedSize()
            Button(action: dismiss) { Image(systemName: "xmark").font(.subheadline.weight(.semibold)) }
                .buttonStyle(.plain)
                .accessibilityLabel("No reminder")
        }
        .padding(.leading, 20).padding(.trailing, 16).padding(.vertical, 10)
        .bookFloat(26)
        .frame(maxWidth: 480)
        .padding(.horizontal, 12)
        .accessibilityElement(children: .contain)
    }
}

// MARK: Reading ahead

/// Has the server read a book ahead, for who is who and the story so far; and how far it is.
struct ReadAhead: View {
    @Environment(AppModel.self) private var model
    let editionID: String
    var changed: () async -> Void = {}
    @State private var found: AiBookAbout?
    @State private var problem: String?
    @State private var busy = false
    @State private var confirming = false

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let found {
                switch found.book?.state {
                case nil:
                    words("People and story", offer(found))
                    Button("Prepare", action: prepare).buttonStyle(.accent).disabled(busy)
                case .queued, .running:
                    if let book = found.book {
                        words("Reading ahead", progressLine(book))
                        ProgressView(value: Double(book.done), total: Double(max(1, book.total))).accessibilityLabel("Reading ahead")
                        Button("Stop") { confirming = true }.buttonStyle(.glass)
                    }
                case .failed:
                    words("Reading ahead stopped", found.book?.problem ?? "Something went wrong.")
                    Button("Try again", action: prepare).buttonStyle(.accent).disabled(busy)
                case .done:
                    words("People and story", "Ready. In the book, use the people button, tap a name with a dotted line, or select a name and choose “Who's this?”." + took(found.book))
                    if model.canEditLibrary { Button("Remove") { confirming = true }.buttonStyle(.glass) }
                }
            } else if let problem {
                Text(problem).font(.subheadline).foregroundStyle(.secondary)
            } else {
                ProgressView().frame(maxWidth: .infinity)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .task(id: found?.book?.state.isWorking) {
            repeat {
                await load()
                if found?.book?.state.isWorking == true { try? await Task.sleep(for: .seconds(5)) }
            } while !Task.isCancelled && found?.book?.state.isWorking == true
            if !Task.isCancelled, found?.book != nil { await changed() }
        }
        .confirmationDialog("Forget the people and the story of this book?", isPresented: $confirming, titleVisibility: .visible) {
            Button(found?.book?.state.isWorking == true ? "Stop, and forget what was found" : "Remove", role: .destructive, action: forget)
        }
    }

    private func words(_ title: String, _ text: String) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(title).font(.headline)
            Text(text).font(.subheadline).foregroundStyle(.secondary)
        }
    }

    private func offer(_ found: AiBookAbout) -> String {
        var text = "\(model.ai.model ?? "The AI service") can read this book ahead and note who is who and what happens. You only ever see what you have read up to."
        if let estimate = found.estimate {
            let line = AiWords.estimate(model.ai.plan, estimate)
            if !line.isEmpty { text += " " + line }
        }
        return text + " The book's text is sent to \(model.ai.host ?? "it")."
    }

    private func took(_ book: AiBook?) -> String {
        guard let book, (book.requests ?? 0) > 0, let took = book.took else { return "" }
        return " It took \(took)."
    }

    private func progressLine(_ book: AiBook) -> String {
        if let problem = book.problem { return "Waiting: \(problem). It goes on by itself." }
        if book.state == .queued, book.done == 0 { return "Waiting for its turn." }
        return "\(book.done) of \(book.total) parts. What is found already shows, as far as you have read."
    }

    private func load() async {
        guard let api = model.api else { return }
        do {
            found = try await api.aiBook(editionID)
            problem = nil
        } catch is CancellationError {
        } catch {
            if found == nil { problem = error.localizedDescription }
        }
    }

    private func prepare() {
        guard let api = model.api else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                found = try await api.prepareBook(editionID)
                await changed()
            } catch {
                model.alertMessage = error.localizedDescription
            }
        }
    }

    private func forget() {
        guard let api = model.api else { return }
        Task {
            do {
                try await api.forgetBook(editionID)
                await load()
                await changed()
            } catch {
                model.alertMessage = error.localizedDescription
            }
        }
    }
}

#if DEBUG
/// For the app's self-test.
extension AppModel {
    /// Uses the service at an address, or none.
    public func debugSetAi(_ address: String?) async -> String? {
        guard let api else { return "signed out" }
        var draft = AiDraft(provider: address == nil ? nil : .custom)
        draft.baseURL = address
        draft.key = "sk-pretend"
        do {
            if address != nil {
                guard let first = try await api.aiModels(draft).first else { return "no models" }
                draft.model = first.id
                (draft.priceIn, draft.priceOut) = (1, 5)
                _ = try await api.testAi(draft)
            }
            learnAi(try await api.setAi(draft))
            return nil
        } catch {
            return error.localizedDescription
        }
    }

    public func debugAiUsage() async -> AiUsage? { try? await api?.aiUsage() }

    /// Has a book read ahead and waits for it.
    public func debugReadAhead(_ edition: Edition) async -> BookNotes? {
        guard let api, (try? await api.prepareBook(edition.id)) != nil else { return nil }
        for _ in 0..<240 {
            if let book = try? await api.aiBook(edition.id).book, !book.state.isWorking { break }
            try? await Task.sleep(for: .milliseconds(500))
        }
        return try? await fetchNotes(edition.id)
    }

    public func debugForgetNotes(_ edition: Edition) async { try? await api?.forgetBook(edition.id) }
    public func debugStoredNotes(_ edition: Edition) async -> BookNotes? { await storedNotes(edition.id) }
}
#endif
