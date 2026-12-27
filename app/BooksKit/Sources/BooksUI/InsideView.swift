import BooksCore
import SwiftUI

/// Which books say the words that are being looked for, and where.
struct InsideView: View {
    @Environment(AppModel.self) private var model
    let words: String
    @State private var found: InsideResults?
    @State private var foundFor = ""
    @State private var problem: String?
    /// Books of which every place is wanted, not only the first few.
    @State private var whole: [String: InsideResults.Book] = [:]
    @State private var fetching: String?

    private var asked: String { words.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        VStack(alignment: .leading, spacing: 22) {
            if asked.count < 2 {
                ContentUnavailableView("Search inside your books", systemImage: "text.magnifyingglass", description: Text("Type a word or a few words from a book."))
                    .padding(.top, 40)
            } else if let problem, foundFor == asked {
                ContentUnavailableView("The search needs the server", systemImage: "wifi.slash", description: Text(problem)).padding(.top, 40)
            } else if let found {
                results(found)
            } else {
                ProgressView().frame(maxWidth: .infinity).padding(.top, 60)
            }
        }
        .padding(.horizontal)
        .task(id: asked) { await look() }
    }

    @ViewBuilder private func results(_ found: InsideResults) -> some View {
        if found.waiting > 0 {
            Label(found.waiting == 1 ? "The words of 1 book are still being taken in." : "The words of \(found.waiting) books are still being taken in.", systemImage: "hourglass")
                .font(.footnote).foregroundStyle(.secondary)
        }
        if found.results.isEmpty, foundFor == asked {
            ContentUnavailableView.search(text: asked).padding(.top, 40)
        }
        ForEach(found.results) { book in
            section(whole[book.id] ?? book)
        }
        if found.more {
            Text("There are more books than these. Another word or two will narrow it down.").font(.footnote).foregroundStyle(.secondary)
        }
    }

    private func section(_ book: InsideResults.Book) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 12) {
                if let work = model.work(id: book.work.id) {
                    CoverView(work: work, tiny: true).frame(width: 32, height: 46)
                }
                VStack(alignment: .leading, spacing: 1) {
                    Text(book.work.title).font(.headline).lineLimit(2)
                    Text(book.count == 1 ? "1 place" : "\(book.count) places").font(.caption).foregroundStyle(.secondary)
                }
            }
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)
            ForEach(Array(book.places.enumerated()), id: \.offset) { _, place in row(place, in: book) }
            if book.count > book.places.count, whole[book.id] == nil {
                Button("Show all in this book") { Task { await all(of: book) } }
                    .font(.subheadline).disabled(fetching != nil)
            }
        }
    }

    private func row(_ place: InsideResults.Place, in book: InsideResults.Book) -> some View {
        Button { model.open(place, in: book) } label: {
            VStack(alignment: .leading, spacing: 4) {
                Text(Self.marked(place)).font(.callout).multilineTextAlignment(.leading).lineLimit(4)
                Text(place.whereabouts).font(.caption).foregroundStyle(.secondary)
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.secondary.opacity(0.1), in: .rect(cornerRadius: 14, style: .continuous))
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityHint("Opens the book there")
    }

    private static func marked(_ place: InsideResults.Place) -> AttributedString {
        var text = AttributedString()
        for piece in place.pieces {
            var part = AttributedString(piece.text)
            if piece.found {
                part.font = .callout.bold()
                part.foregroundColor = .accentColor
            }
            text += part
        }
        return text
    }

    private func look() async {
        let words = asked
        guard words.count >= 2, words != foundFor || problem != nil else { return }
        // Not with every letter.
        try? await Task.sleep(for: .milliseconds(350))
        guard !Task.isCancelled else { return }
        do {
            let now = try await model.searchInside(words)
            guard !Task.isCancelled else { return }
            found = now
            problem = nil
        } catch {
            guard !Task.isCancelled else { return }
            problem = error.localizedDescription
        }
        whole = [:]
        foundFor = words
    }

    private func all(of book: InsideResults.Book) async {
        fetching = book.id
        defer { fetching = nil }
        let words = foundFor
        guard let more = try? await model.searchInside(words, workID: book.work.id), foundFor == words,
              let same = more.results.first(where: { $0.editionID == book.editionID }) else { return }
        whole[book.id] = same
    }
}

/// A book in the library's list: a small cover, and beside it what there is to say.
struct WorkRow: View {
    @Environment(AppModel.self) private var model
    let work: Work

    var body: some View {
        HStack(spacing: 14) {
            CoverView(work: work, tiny: true).frame(width: 46, height: 68)
            VStack(alignment: .leading, spacing: 3) {
                Text(work.title).font(.headline).lineLimit(2)
                Text([work.authorLine, series].filter { !$0.isEmpty }.joined(separator: " · "))
                    .font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
                if let line { Text(line).font(.caption).foregroundStyle(.secondary).monospacedDigit() }
            }
            Spacer(minLength: 0)
            HStack(spacing: 6) {
                if work.edition(.audio) != nil { Image(systemName: "headphones") }
                if model.isDownloaded(work) { Image(systemName: "arrow.down.circle.fill") }
                Image(systemName: "chevron.forward").foregroundStyle(.tertiary)
            }
            .font(.footnote).foregroundStyle(.secondary)
        }
        .padding(.vertical, 8)
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
    }

    private var series: String {
        guard let name = work.series, !name.isEmpty else { return "" }
        guard let index = work.seriesIndex else { return name }
        return "\(name) \(index.rounded() == index ? String(Int(index)) : String(index))"
    }

    private var line: String? {
        var parts: [String] = []
        if model.isFinished(work) { parts.append("Finished") } else if let part = model.startedPart(of: work) { parts.append("\(Int((part * 100).rounded()))%") }
        if let rating = model.rating(of: work) { parts.append("★ \(rating.formatted())") }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }
}

extension AppModel {
    /// How far the edition used last is, if it is started and not finished.
    func startedPart(of work: Work) -> Double? {
        let rows = work.editions.compactMap { snapshot.progress[$0.id] }
        guard !rows.contains(where: \.finished) else { return nil }
        return rows.max { $0.updatedAt < $1.updatedAt }.flatMap { $0.percent > 0.001 ? $0.percent : nil }
    }

    func isFinished(_ work: Work) -> Bool { work.editions.contains { snapshot.progress[$0.id]?.finished == true } }
    func isDownloaded(_ work: Work) -> Bool { work.editions.contains { snapshot.downloads[$0.id]?.isComplete == true } }
    func lastOpened(_ work: Work) -> Millis { work.editions.compactMap { snapshot.progress[$0.id]?.updatedAt }.max() ?? 0 }
}

#if DEBUG
extension AppModel {
    /// For the app's self-test: opens a place where words were found; the book's title and the place.
    public func debugOpenFound(_ words: String, in title: String) async -> (href: String, offset: Int)? {
        guard let found = try? await searchInside(words), let book = found.results.first(where: { $0.work.title.contains(title) }),
              let place = book.places.last else { return nil }
        open(place, in: book)
        return (place.href, place.offset)
    }
}
#endif
