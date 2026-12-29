#if os(iOS)
import BooksCore
import SwiftUI

/// Everything the user has marked, in every book: highlights, notes and
/// bookmarks, grouped by book with the most recently marked book first.
/// It reads this device's own copy, so it works offline.
struct AllNotesView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var books: [MarkedBook] = []
    @State private var removed: AnnotationRow?
    @State private var card: QuoteCard.Quote?
    @State private var undoTask: Task<Void, Never>?

    struct MarkedBook: Identifiable {
        var id: String
        var title: String
        var author: String
        var marks: [AnnotationRow]
    }

    var body: some View {
        Group {
            if books.isEmpty {
                ContentUnavailableView("Nothing marked yet", systemImage: "highlighter",
                                       description: Text("Highlights, notes and bookmarks from every book are gathered here."))
            } else {
                BookList {
                    ForEach(books) { book in
                        Section {
                            ForEach(book.marks) { mark in
                                Button { model.open(mark: mark) } label: { MarkRow(mark: mark) }
                                    .buttonStyle(.plain)
                                    .contextMenu {
                                        if let quote = mark.quote {
                                            Button("Make a quote card", systemImage: "quote.opening") { card = .init(text: quote, title: book.title, author: book.author) }
                                        }
                                    }
                                    .swipeActions {
                                        Button("Remove", role: .destructive) { remove(mark) }
                                        if let quote = mark.quote {
                                            Button("Card") { card = .init(text: quote, title: book.title, author: book.author) }.tint(.orange)
                                        }
                                    }
                            }
                        } header: {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(book.title)
                                if !book.author.isEmpty { Text(book.author).font(.caption).foregroundStyle(.secondary) }
                            }
                        }
                    }
                }
            }
        }
        .navigationTitle("Highlights and notes")
        .bookLook(model.bookInHand, faint: true)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if !books.isEmpty {
                ToolbarItem(placement: .primaryAction) {
                    ShareLink(item: Self.markdown(books)) { Label("Export", systemImage: "square.and.arrow.up") }
                }
            }
        }
        .safeAreaInset(edge: .bottom) {
            if let removed {
                HStack(spacing: 14) {
                    Text(removed.kind == AnnotationRow.bookmark ? "Bookmark removed" : removed.kind == AnnotationRow.note ? "Note removed" : "Highlight removed")
                    Button("Undo") { undo() }.fontWeight(.semibold)
                }
                .font(.callout)
                .padding(.horizontal, 18).padding(.vertical, 12)
                .glassEffect(.regular.interactive(), in: .capsule)
                .padding(.bottom, 8)
            }
        }
        .sheet(item: $card) { QuoteCardSheet(quote: $0) }
        .onAppear(perform: load)
        .onChange(of: model.snapshot.lastSyncAt) { _, _ in load() }
    }

    private func load() {
        books = Self.group(model.allAnnotations(), works: model.snapshot.works)
    }

    private func remove(_ mark: AnnotationRow) {
        var gone = mark
        gone.deleted = true
        _ = model.saveAnnotation(gone)
        removed = mark
        load()
        undoTask?.cancel()
        undoTask = Task {
            try? await Task.sleep(for: .seconds(8))
            if !Task.isCancelled { removed = nil }
        }
    }

    private func undo() {
        guard let mark = removed else { return }
        undoTask?.cancel()
        removed = nil
        _ = model.saveAnnotation(mark)
        load()
    }

    /// Books in order of their newest mark; marks in reading order where the place is known.
    static func group(_ marks: [AnnotationRow], works: [Work]) -> [MarkedBook] {
        var names: [String: (String, String)] = [:]
        for work in works {
            for edition in work.editions { names[edition.id] = (work.title, work.authorLine) }
        }
        func inReadingOrder(_ a: AnnotationRow, _ b: AnnotationRow) -> Bool {
            // Marks in one book are all of one sort, so the two scales never meet.
            let x: Double = a.audioMs.map(Double.init) ?? a.bookFraction ?? 2
            let y: Double = b.audioMs.map(Double.init) ?? b.bookFraction ?? 2
            return x == y ? a.createdAt < b.createdAt : x < y
        }
        func newest(_ book: MarkedBook) -> Millis { book.marks.map(\.updatedAt).max() ?? 0 }
        var books: [MarkedBook] = []
        for (id, rows) in Dictionary(grouping: marks, by: \.editionID) {
            let name = names[id]
            books.append(MarkedBook(id: id, title: name?.0 ?? "A book no longer in the library", author: name?.1 ?? "",
                                    marks: rows.sorted(by: inReadingOrder)))
        }
        return books.sorted { newest($0) > newest($1) }
    }

    /// The same marks as a Markdown document, for the share sheet.
    static func markdown(_ books: [MarkedBook]) -> String {
        var out = "# Highlights and notes\n"
        for book in books {
            out += "\n## \(book.title)\n"
            if !book.author.isEmpty { out += "*\(book.author)*\n" }
            for mark in book.marks {
                let place = mark.placeText(separator: ", ")
                out += "\n"
                if mark.kind == AnnotationRow.bookmark {
                    out += "- \(mark.noteText ?? "Bookmark")\(place.isEmpty ? "" : " (\(place))")\n"
                    continue
                }
                if let quote = mark.quote, !quote.isEmpty {
                    out += quote.split(separator: "\n").map { "> \($0)" }.joined(separator: "\n") + "\n"
                }
                if let note = mark.noteText { out += "\n\(note)\n" }
                if !place.isEmpty { out += "\n\(place)\n" }
            }
        }
        return out
    }
}

private struct MarkRow: View {
    let mark: AnnotationRow

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            if mark.kind == AnnotationRow.bookmark {
                Image(systemName: "bookmark.fill").foregroundStyle(.tint).frame(width: 4).padding(.horizontal, 4)
            } else {
                RoundedRectangle(cornerRadius: 2).fill(SwiftUI.Color(HighlightColor.named(mark.color).uiColor)).frame(width: 4)
            }
            VStack(alignment: .leading, spacing: 4) {
                Text(mark.quote ?? (mark.isBookmark ? mark.noteText ?? "Bookmark" : "Highlight")).font(.callout).lineLimit(4)
                if let note = mark.noteText, mark.quote != nil || !mark.isBookmark {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Image(systemName: "note.text")
                        Text(note).lineLimit(3)
                    }
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                }
                let place = mark.placeText(separator: " · ")
                if !place.isEmpty { Text(place).font(.caption).foregroundStyle(.tertiary) }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
    }
}
#endif
