import BooksCore
import SwiftUI

struct LibraryView: View {
    @Environment(AppModel.self) private var model

    enum Filter: String, CaseIterable, Identifiable {
        case all = "All", books = "Books", audio = "Audiobooks", downloaded = "Downloaded"
        var id: String { rawValue }
    }

    enum Sort: String, CaseIterable, Identifiable {
        case title = "Title", author = "Author", recent = "Recently added"
        var id: String { rawValue }
    }

    @State private var search = ""
    @AppStorage("library.filter") private var filter = Filter.all
    @AppStorage("library.sort") private var sort = Sort.title

    private let columns = [GridItem(.adaptive(minimum: 104, maximum: 170), spacing: 16, alignment: .top)]

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 20) {
                if search.isEmpty, !continuing.isEmpty {
                    continueRow
                }
                Picker("Show", selection: $filter) {
                    ForEach(Filter.allCases) { Text($0.rawValue).tag($0) }
                }
                .pickerStyle(.segmented)
                .padding(.horizontal)

                if shown.isEmpty {
                    emptyState
                } else {
                    LazyVGrid(columns: columns, spacing: 20) {
                        ForEach(shown) { work in
                            NavigationLink(value: work.id) {
                                WorkCell(work: work)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .padding(.horizontal)
                }
            }
            .padding(.vertical)
        }
        .navigationTitle("Library")
        .navigationDestination(for: String.self) { id in
            WorkDetailView(workID: id).environment(model)
        }
        .searchable(text: $search, prompt: "Title, author or series")
        .refreshable { await model.refreshNow() }
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Menu {
                    Picker("Sort by", selection: $sort) {
                        ForEach(Sort.allCases) { Text($0.rawValue).tag($0) }
                    }
                } label: {
                    Label("Sort", systemImage: "arrow.up.arrow.down")
                }
            }
        }
    }

    // MARK: Content

    private var shown: [Work] {
        var works = model.snapshot.works
        switch filter {
        case .all: break
        case .books: works = works.filter { $0.edition(.epub) != nil || $0.edition(.pdf) != nil }
        case .audio: works = works.filter { $0.edition(.audio) != nil }
        case .downloaded: works = works.filter { $0.editions.contains { model.snapshot.downloads[$0.id]?.isComplete == true } }
        }
        let query = search.trimmingCharacters(in: .whitespaces).lowercased()
        if !query.isEmpty {
            works = works.filter {
                $0.title.lowercased().contains(query)
                    || $0.authorLine.lowercased().contains(query)
                    || ($0.series?.lowercased().contains(query) ?? false)
            }
        }
        switch sort {
        case .title: break // stored in title order
        case .author: works.sort { ($0.authors.first ?? "~", $0.sortTitle ?? $0.title) < ($1.authors.first ?? "~", $1.sortTitle ?? $1.title) }
        case .recent: works.sort { added($0) > added($1) }
        }
        return works
    }

    private func added(_ work: Work) -> Millis {
        work.editions.compactMap(\.addedAt).max() ?? work.createdAt ?? 0
    }

    /// Started and not finished, most recent first.
    private var continuing: [(work: Work, edition: Edition, progress: ProgressRow)] {
        var out: [(Work, Edition, ProgressRow)] = []
        for work in model.snapshot.works {
            for edition in work.editions {
                if let p = model.snapshot.progress[edition.id], !p.finished, p.percent > 0.001 {
                    out.append((work, edition, p))
                }
            }
        }
        return out.sorted { $0.2.updatedAt > $1.2.updatedAt }.prefix(12).map { $0 }
    }

    private var continueRow: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Continue").font(.title3.weight(.semibold)).padding(.horizontal)
            ScrollView(.horizontal, showsIndicators: false) {
                LazyHStack(alignment: .top, spacing: 14) {
                    ForEach(continuing, id: \.edition.id) { item in
                        Button {
                            item.edition.kind == .audio ? model.listen(item.work, item.edition) : model.openBook(item.work, item.edition)
                        } label: {
                            VStack(alignment: .leading, spacing: 6) {
                                CoverView(work: item.work)
                                    .frame(height: 150)
                                    .overlay(alignment: .bottomTrailing) {
                                        Image(systemName: item.edition.kind == .audio ? "headphones" : "book")
                                            .font(.caption.weight(.semibold))
                                            .padding(6)
                                            .glassEffect()
                                            .padding(5)
                                    }
                                ProgressView(value: item.progress.percent).tint(.accentColor)
                                Text("\(Int((item.progress.percent * 100).rounded()))%")
                                    .font(.caption2).foregroundStyle(.secondary)
                            }
                            .frame(width: 104)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Continue \(item.work.title)")
                    }
                }
                .padding(.horizontal)
            }
        }
    }

    @ViewBuilder private var emptyState: some View {
        if model.snapshot.works.isEmpty {
            ContentUnavailableView {
                Label(model.isSyncing ? "Loading your library" : "No books yet", systemImage: "books.vertical")
            } description: {
                Text(model.isSyncing ? "" : "Add EPUBs or audiobooks to the server's library folder, then pull down to refresh.")
            }
            .padding(.top, 60)
        } else if !search.isEmpty {
            ContentUnavailableView.search(text: search).padding(.top, 60)
        } else {
            ContentUnavailableView("Nothing here", systemImage: "tray",
                                   description: Text(filter == .downloaded ? "Books you download appear here and work offline." : "No titles of this kind."))
                .padding(.top, 60)
        }
    }
}

struct WorkCell: View {
    @Environment(AppModel.self) private var model
    let work: Work

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            CoverView(work: work)
                .frame(maxWidth: .infinity)
                .overlay(alignment: .topTrailing) { badges }
            Text(work.title)
                .font(.footnote.weight(.semibold))
                .lineLimit(2)
            Text(work.authorLine)
                .font(.caption)
                .foregroundStyle(.secondary)
                .lineLimit(1)
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var badges: some View {
        let downloaded = work.editions.contains { model.snapshot.downloads[$0.id]?.isComplete == true }
        HStack(spacing: 4) {
            if work.edition(.audio) != nil { Image(systemName: "headphones") }
            if downloaded { Image(systemName: "arrow.down.circle.fill") }
        }
        .font(.caption2.weight(.semibold))
        .padding(.horizontal, 6)
        .padding(.vertical, 4)
        .glassEffect()
        .padding(5)
        .opacity(work.edition(.audio) != nil || downloaded ? 1 : 0)
    }
}
