import BooksCore
import SwiftUI

// Making a book and its audiobook one title: the server joins the certain
// ones by itself; the likely ones are asked about here, and any two can be
// linked and unlinked by hand. For administrators.

extension AppModel {
    func loadSuggestions() async {
        guard canEditLibrary, let api else { suggestions = []; return }
        // Offline, or a server from before suggestions: nothing to ask about.
        let found = (try? await api.pairSuggestions()) ?? []
        if found != suggestions { suggestions = found }
    }

    /// Makes the two one title. The book's own title and details stand. Returns what went wrong, or nil.
    func link(ebook: Work, audiobook: Work) async -> String? {
        if let problem = await combine(audiobook, into: ebook) { return problem }
        suggestions.removeAll { $0.ebook.id == ebook.id || $0.audiobook.id == audiobook.id }
        say(audiobook.editions.contains { $0.kind == .audio } ? "Linked. \(ebook.title) now has its audiobook." : "Linked. The two are one book now, at one place.")
        return nil
    }

    func refuse(_ suggestion: PairSuggestion) async {
        guard let api else { return }
        do {
            try await api.refusePair(ebook: suggestion.ebook.id, audiobook: suggestion.audiobook.id)
            suggestions.removeAll { $0.id == suggestion.id }
        } catch {
            alertMessage = Self.editMessage(for: error)
        }
    }

    /// Whether any title could be linked with this one.
    func hasPartner(for work: Work) -> Bool {
        guard !work.editions.isEmpty else { return false }
        let wantsAudio = work.editions.contains { $0.kind != .audio }
        return snapshot.works.contains { other in
            other.id != work.id && !other.editions.isEmpty && other.editions.allSatisfy { ($0.kind == .audio) == wantsAudio }
        }
    }

    /// The titles this one could be linked with: those that lack the form it has, the most alike first.
    func linkable(with work: Work, matching search: String) -> [Work] {
        let wantsAudio = work.editions.contains { $0.kind != .audio }
        func words(_ text: String) -> Set<String> {
            let folded = text.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: nil).lowercased()
            return Set(folded.split { !$0.isLetter && !$0.isNumber }.map(String.init))
        }
        let others = snapshot.works.filter { other in
            other.id != work.id && !other.editions.isEmpty && other.editions.allSatisfy { ($0.kind == .audio) == wantsAudio }
        }
        let wanted = words(search)
        if !wanted.isEmpty {
            return others.filter { other in
                let text = words("\(other.title) \(other.series ?? "") \(other.authorLine)")
                return wanted.allSatisfy { word in text.contains { $0.hasPrefix(word) } }
            }
        }
        let own = words("\(work.title) \(work.authorLine)").filter { $0.count > 2 && $0 != "the" && $0 != "and" }
        let scored = others.map { ($0, words("\($0.title) \($0.authorLine)").intersection(own).count) }
        return scored.sorted { $0.1 != $1.1 ? $0.1 > $1.1 : ($0.0.sortTitle ?? $0.0.title) < ($1.0.sortTitle ?? $1.0.title) }.map(\.0)
    }

    func alignmentJobs() async -> AlignmentJobs? { try? await api?.alignmentJobs() }

    func lineUp(_ book: Edition, _ audio: Edition) async {
        do { try await api?.lineUp(ebook: book.id, audio: audio.id) } catch { alertMessage = Self.editMessage(for: error) }
    }
}

/// On Home: is this audiobook that book? One question at a time.
struct PairPrompt: View {
    @Environment(AppModel.self) private var model
    @State private var later = false
    @State private var working = false

    var body: some View {
        if let first = model.suggestions.first, !later {
            HStack(alignment: .center, spacing: 16) {
                HStack(alignment: .bottom, spacing: -14) {
                    CoverView(work: first.ebook, tiny: true).frame(width: 58, height: 86)
                    CoverView(work: first.audiobook, tiny: true).frame(width: 58, height: first.isAudio ? 58 : 86)
                }
                .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 6) {
                    Text("Are these the same book?").font(.headline)
                    Text("\(first.ebook.title), and the \(first.isAudio ? "audiobook" : "PDF") \(first.audiobook.title)")
                        .font(.subheadline)
                    Text(first.reason + (model.suggestions.count > 1 ? ". \(model.suggestions.count - 1) more to look at." : "."))
                        .font(.caption).foregroundStyle(.secondary)
                    HStack(spacing: 8) {
                        Button("Yes") {
                            act { if let problem = await model.link(ebook: first.ebook, audiobook: first.audiobook) { model.alertMessage = problem } }
                        }
                        .buttonStyle(.glassProminent)
                        Button("No") { act { await model.refuse(first) } }.buttonStyle(.glass)
                        Button("Later") { withAnimation { later = true } }.buttonStyle(.glass)
                    }
                    .font(.subheadline.weight(.semibold))
                    .lineLimit(1)
                    .disabled(working)
                    .padding(.top, 4)
                }
                Spacer(minLength: 0)
            }
            .padding(16)
            .glassEffect(.regular, in: .rect(cornerRadius: 24, style: .continuous))
            .padding(.horizontal)
            .accessibilityElement(children: .contain)
        }
    }

    private func act(_ work: @escaping () async -> Void) {
        working = true
        Task {
            await work()
            working = false
        }
    }
}

/// On a book's page: link its audiobook (or the book to an audiobook), or see whether the two are lined up.
struct PairingCard: View {
    @Environment(AppModel.self) private var model
    let work: Work
    /// Told once two are linked; true when this title has become part of the other.
    let onLinked: (Bool) -> Void

    @State private var choosing = false
    @State private var working = false
    @State private var jobs: AlignmentJobs?
    @State private var wasActive = false

    private var hasBook: Bool { work.editions.contains { $0.kind != .audio } }
    private var hasAudio: Bool { work.editions.contains { $0.kind == .audio } }

    var body: some View {
        Group {
            // With nothing to link it to, there is nothing to say.
            VStack(spacing: 12) {
            ForEach(model.suggestions.filter { !$0.isAudio && ($0.ebook.id == work.id || $0.audiobook.id == work.id) }) { sameBook($0) }
            if hasBook, hasAudio { linked } else if !likely.isEmpty || model.hasPartner(for: work) { unlinked }
            }
        }
        .sheet(isPresented: $choosing) {
            LinkSheet(work: work, link: join).environment(model)
        }
    }

    private var likely: [PairSuggestion] {
        model.suggestions.filter { $0.isAudio && (hasBook ? $0.ebook : $0.audiobook).id == work.id }
    }

    /// An EPUB and a PDF that look like one book.
    private func sameBook(_ pair: PairSuggestion) -> some View {
        let isEPUB = pair.ebook.id == work.id
        let other = isEPUB ? pair.audiobook : pair.ebook
        return VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 12) {
                CoverView(work: other, tiny: true).frame(width: 44, height: 60)
                VStack(alignment: .leading, spacing: 2) {
                    Text(isEPUB ? "Is this the same book as a PDF?" : "Is this the same book as an ebook?").font(.headline)
                    Text(other.title).font(.subheadline).lineLimit(2)
                    Text(pair.reason).font(.caption).foregroundStyle(.secondary)
                }
                Spacer(minLength: 0)
            }
            HStack(spacing: 8) {
                Button("Same book") {
                    working = true
                    Task {
                        let problem = await model.link(ebook: pair.ebook, audiobook: pair.audiobook)
                        working = false
                        if let problem { model.alertMessage = problem } else { onLinked(!isEPUB) }
                    }
                }
                .buttonStyle(.glassProminent)
                Button("No") { Task { await model.refuse(pair) } }.buttonStyle(.glass)
            }
            .lineLimit(1)
        }
        .disabled(working)
        .padding()
        .frame(maxWidth: .infinity, alignment: .leading)
        .glassEffect(.regular, in: .rect(cornerRadius: 22, style: .continuous))
    }

    @ViewBuilder private var unlinked: some View {
        let form = hasBook ? "audiobook" : "book"
        VStack(alignment: .leading, spacing: 12) {
            if let first = likely.first {
                let other = hasBook ? first.audiobook : first.ebook
                HStack(spacing: 12) {
                    CoverView(work: other, tiny: true).frame(width: 44, height: 60)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Is this its \(form)?").font(.headline)
                        Text(other.title).font(.subheadline).lineLimit(2)
                        Text(first.reason).font(.caption).foregroundStyle(.secondary)
                    }
                    Spacer(minLength: 0)
                }
                HStack(spacing: 8) {
                    Button("Link") { join(other) }.buttonStyle(.glassProminent)
                    Button("No") { Task { await model.refuse(first) } }.buttonStyle(.glass)
                    Button("Choose another") { choosing = true }.buttonStyle(.glass)
                }
                .lineLimit(1)
            } else {
                HStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Have the \(form) too?").font(.headline)
                        Text("Link them and you can stop reading and carry on listening.").font(.footnote).foregroundStyle(.secondary)
                    }
                    Spacer(minLength: 0)
                    Button("Link") { choosing = true }.buttonStyle(.glass)
                }
            }
        }
        .disabled(working)
        .padding()
        .frame(maxWidth: .infinity, alignment: .leading)
        .glassEffect(.regular, in: .rect(cornerRadius: 22, style: .continuous))
    }

    @ViewBuilder private var linked: some View {
        if let book = work.editions.first(where: { $0.kind == .epub }) ?? work.editions.first(where: { $0.kind == .pdf }), let audio = work.editions.first(where: { $0.kind == .audio }) {
            let job = jobs?.jobs.first { $0.ebookEditionID == book.id && $0.audioEditionID == audio.id }
            let active = job?.status == "queued" || job?.status == "running"
            HStack(spacing: 12) {
                if model.isLinedUp(book), !active {
                    Label("Reading and listening are lined up, sentence by sentence.", systemImage: "checkmark.circle")
                } else if model.isDifferentVersion(book), !active {
                    Label("A different version: this audiobook tells the book too differently to follow it. Reading and listening each keep their own place.",
                          systemImage: "arrow.triangle.branch")
                } else if let job, active {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(job.status == "running" ? "Lining up the book and its audiobook" : "Waiting to be lined up with its audiobook")
                        if job.status == "running" { ProgressView(value: min(1, max(0, job.progress))) }
                    }
                } else if jobs != nil {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(job?.status == "failed" ? "Lining up did not work" : "Not lined up yet, so switching goes to about the right place.")
                        if let message = job?.message, job?.status == "failed" { Text(message).font(.caption).foregroundStyle(.secondary) }
                    }
                    Spacer(minLength: 0)
                    Button(job?.status == "failed" ? "Try again" : "Line up") {
                        Task {
                            await model.lineUp(book, audio)
                            jobs = await model.alignmentJobs()
                        }
                    }
                    .buttonStyle(.glass)
                }
                Spacer(minLength: 0)
            }
            .font(.footnote)
            .foregroundStyle(.secondary)
            .padding(.horizontal, 4)
            .task(id: active) {
                guard active else {
                    jobs = await model.alignmentJobs()
                    // Just finished: the library says which pairs are lined up.
                    if wasActive { wasActive = false; await model.refreshLibrary() }
                    return
                }
                wasActive = true
                // While there is work, watch it; this ends when the work does.
                while !Task.isCancelled {
                    try? await Task.sleep(for: .seconds(6))
                    if !Task.isCancelled, let fresh = await model.alignmentJobs() { jobs = fresh }
                }
            }
        }
    }

    private func join(_ other: Work) {
        working = true
        Task {
            let problem = hasBook ? await model.link(ebook: work, audiobook: other) : await model.link(ebook: other, audiobook: work)
            working = false
            if let problem { model.alertMessage = problem } else { onLinked(!hasBook) }
        }
    }
}

/// Any title that lacks this one's form, found by name.
private struct LinkSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let work: Work
    let link: (Work) -> Void
    @State private var search = ""

    var body: some View {
        NavigationStack {
            let others = model.linkable(with: work, matching: search)
            List(others) { other in
                Button {
                    dismiss()
                    link(other)
                } label: {
                    HStack(spacing: 12) {
                        CoverView(work: other, tiny: true).frame(width: 36, height: 54)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(other.title).foregroundStyle(.primary).lineLimit(2)
                            Text(other.authorLine).font(.footnote).foregroundStyle(.secondary).lineLimit(1)
                        }
                    }
                }
                .buttonStyle(.plain)
            }
            .overlay {
                if others.isEmpty { ContentUnavailableView("Nothing to link", systemImage: "link", description: Text(search.isEmpty ? "Every other title already has both." : "No title by that name lacks one.")) }
            }
            .searchable(text: $search, prompt: "Title or author")
            .navigationTitle(work.editions.contains { $0.kind != .audio } ? "Its audiobook" : "Its book")
            .inlineTitle()
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        }
    }
}

#if DEBUG
/// For the app's self-test: linking without a finger.
extension AppModel {
    public func debugLink(ebook: Work, audiobook: Work) async -> String? { await link(ebook: ebook, audiobook: audiobook) }
    public func debugSeparate(_ edition: Edition) async -> String? { await separate(edition) }
    public func debugLinkable(with work: Work) -> [Work] { linkable(with: work, matching: "") }
    /// Puts a question on Home, for a picture of it.
    public func debugSuggest(ebook: Work, audiobook: Work) {
        suggestions = [PairSuggestion(ebook: ebook, audiobook: audiobook, confidence: 0.8, reason: "Same author and nearly the same title")]
    }
    public func debugReadAlong(from reading: Reading, href: String, progression: Double, until: Double?) {
        readAlong(from: reading, href: href, progression: progression, until: until)
    }
    public func debugMissed(minutes: Int) { showMissed(minutes: minutes) }
}
#endif
