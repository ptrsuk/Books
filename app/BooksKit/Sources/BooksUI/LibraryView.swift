import BooksCore
import SwiftUI

struct LibraryView: View {
    private static var searchPlacement: SearchFieldPlacement {
        #if os(iOS)
        .navigationBarDrawer(displayMode: .always)
        #else
        .automatic
        #endif
    }

    @Environment(AppModel.self) private var model
    @Environment(AppModel.WindowState.self) private var window
    @Environment(\.openWindow) private var openWindow
    @Environment(\.supportsMultipleWindows) private var supportsMultipleWindows

    enum Filter: String, CaseIterable, Identifiable {
        case all = "All", books = "Books", audio = "Audiobooks", downloaded = "Downloaded"
        var id: String { rawValue }
    }

    enum Sort: String, CaseIterable, Identifiable {
        case title = "Title", author = "Author", recent = "Recently added"
        var id: String { rawValue }
    }

    enum Status: String, CaseIterable, Identifiable {
        case any = "Any", unread = "Not started", started = "In progress", finished = "Finished"
        case want = "Want to read", dropped = "Gave up"
        var id: String { rawValue }
    }

    /// One cell of the grid: a book, or a series standing in for its books.
    private enum Item: Identifiable {
        case work(Work)
        case series(String, [Work])
        var id: String {
            switch self {
            case .work(let work): return work.id
            case .series(let name, _): return LibraryRoute.series(name)
            }
        }
    }

    @State private var search = ""
    @AppStorage("library.status") private var status = Status.any
    @AppStorage("library.groupSeries") private var groupSeries = true
    @AppStorage("library.collection") private var collectionID = ""
    @State private var renaming: CollectionRow?
    @State private var newName = ""
    @State private var creating = false
    @State private var pickingFiles = false
    @AppStorage("library.filter") private var filter = Filter.all
    @AppStorage("library.sort") private var sort = Sort.title

    @Environment(\.dynamicTypeSize) private var typeSize
    /// Wider cells at the largest text sizes, so titles still fit under covers.
    private var columns: [GridItem] {
        [GridItem(.adaptive(minimum: typeSize.isAccessibilitySize ? 150 : 104, maximum: typeSize.isAccessibilitySize ? 240 : 170),
                  spacing: 16, alignment: .top)]
    }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 20) {
                Picker("Show", selection: $filter) {
                    ForEach(Filter.allCases) { Text($0.rawValue).tag($0) }
                }
                .pickerStyle(.segmented)
                .padding(.horizontal)

                if !model.snapshot.collections.isEmpty {
                    shelfRow
                }

                if shown.isEmpty {
                    emptyState
                } else {
                    LazyVGrid(columns: columns, spacing: 20) {
                        ForEach(items) { item in
                            NavigationLink(value: item.id) {
                                switch item {
                                case .work(let work): WorkCell(work: work)
                                case .series(let name, let works): SeriesCell(name: name, works: works)
                                }
                            }
                            .buttonStyle(.plain)
                            .contextMenu {
                                if case .work(let work) = item, supportsMultipleWindows {
                                    Button("Open in New Window", systemImage: "macwindow.badge.plus") {
                                        openWindow(value: work.id)
                                    }
                                }
                            }
                        }
                    }
                    .padding(.horizontal)
                }
            }
            .padding(.vertical)
        }
        .navigationTitle("Library")
        .navigationDestination(for: String.self) { id in
            if let name = LibraryRoute.seriesName(id) {
                SeriesView(name: name).environment(model)
            } else {
                WorkDetailView(workID: id).environment(model)
            }
        }
        // Always on show: on a phone a search field that hides until the list
        // is pulled down is easy never to find.
        .searchable(text: $search, placement: Self.searchPlacement, prompt: "Title, author, series or narrator")
        .refreshable { await model.refreshNow() }
        .alert("New collection", isPresented: $creating) {
            TextField("Name", text: $newName)
            Button("Create") { model.createCollection(named: newName) }
            Button("Cancel", role: .cancel) {}
        }
        .alert("Rename collection", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
            TextField("Name", text: $newName)
            Button("Rename") {
                if let shelf = renaming { model.rename(shelf, to: newName) }
                renaming = nil
            }
            Button("Cancel", role: .cancel) { renaming = nil }
        }
        .fileImporter(isPresented: $pickingFiles, allowedContentTypes: AppModel.importTypes, allowsMultipleSelection: true) { result in
            if case .success(let urls) = result { model.importFiles(urls) }
        }
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button {
                    if model.imports.isEmpty { pickingFiles = true } else { model.showImports = true }
                } label: {
                    if model.isImporting {
                        ProgressView()
                    } else {
                        Label("Add books", systemImage: "plus")
                    }
                }
                .accessibilityLabel(model.isImporting ? "Adding books" : "Add books")
            }
            ToolbarItem(placement: .primaryAction) {
                Menu {
                    Picker("Sort by", selection: $sort) {
                        ForEach(Sort.allCases) { Text($0.rawValue).tag($0) }
                    }
                    Picker("Show", selection: $status) {
                        ForEach(Status.allCases) { Text($0.rawValue).tag($0) }
                    }
                    Toggle("Group series", isOn: $groupSeries)
                    Button("New collection", systemImage: "plus.rectangle.on.folder") {
                        newName = ""
                        creating = true
                    }
                } label: {
                    Label("Sort and filter", systemImage: status == .any ? "line.3.horizontal.decrease" : "line.3.horizontal.decrease.circle.fill")
                }
            }
        }
    }

    // MARK: Collections

    private var selectedShelf: CollectionRow? {
        model.snapshot.collections.first { $0.id == collectionID }
    }

    /// The user's shelves as a row of chips; tapping one narrows the grid to it.
    private var shelfRow: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(model.snapshot.collections) { shelf in
                    let selected = shelf.id == collectionID
                    Button {
                        collectionID = selected ? "" : shelf.id
                    } label: {
                        HStack(spacing: 6) {
                            Image(systemName: selected ? "folder.fill" : "folder")
                            Text(shelf.name)
                            Text("\(shelf.workIDs.count)").foregroundStyle(.secondary).monospacedDigit()
                        }
                        .font(.subheadline)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 7)
                        .background(selected ? Color.accentColor.opacity(0.25) : Color.secondary.opacity(0.14), in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Collection \(shelf.name), \(shelf.workIDs.count) books")
                    .accessibilityAddTraits(selected ? .isSelected : [])
                    .contextMenu {
                        Button("Rename", systemImage: "pencil") {
                            newName = shelf.name
                            renaming = shelf
                        }
                        Button("Delete collection", systemImage: "trash", role: .destructive) {
                            if selected { collectionID = "" }
                            model.delete(shelf)
                        }
                    }
                }
            }
            .padding(.horizontal)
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
        if let shelf = selectedShelf {
            let wanted = Set(shelf.workIDs)
            works = works.filter { wanted.contains($0.id) }
        }
        switch status {
        case .any: break
        case .unread: works = works.filter { state(of: $0) == .unread }
        case .started: works = works.filter { state(of: $0) == .started }
        case .finished: works = works.filter { state(of: $0) == .finished }
        case .want: works = works.filter { state(of: $0) == .want }
        case .dropped: works = works.filter { state(of: $0) == .dropped }
        }
        // Best match first while searching, whatever the sort order says.
        if !LibrarySearch.words(search).isEmpty {
            return LibrarySearch.search(works, for: search).map(\.work)
        }
        switch sort {
        case .title: break // stored in title order
        case .author: works.sort { ($0.authors.first ?? "~", $0.sortTitle ?? $0.title) < ($1.authors.first ?? "~", $1.sortTitle ?? $1.title) }
        case .recent: works.sort { added($0) > added($1) }
        }
        return works
    }

    /// How far the user has got with a work, across its editions.
    private func state(of work: Work) -> Status {
        switch model.shelf(of: work) {
        case .want: return .want
        case .reading: return .started
        case .finished: return .finished
        case .dropped: return .dropped
        case nil: return .unread
        }
    }

    /// The grid: when grouping, a series of two or more books becomes one
    /// cell, placed where its first book would have been.
    private var items: [Item] {
        let works = shown
        guard groupSeries, search.isEmpty else { return works.map(Item.work) }
        var bySeries: [String: [Work]] = [:]
        for work in works { if let name = work.series, !name.isEmpty { bySeries[name, default: []].append(work) } }
        var placed = Set<String>()
        var out: [Item] = []
        for work in works {
            if let name = work.series, let group = bySeries[name], group.count > 1 {
                if placed.insert(name).inserted {
                    out.append(.series(name, group.sorted { ($0.seriesIndex ?? .infinity, $0.title) < ($1.seriesIndex ?? .infinity, $1.title) }))
                }
            } else {
                out.append(.work(work))
            }
        }
        return out
    }

    private func added(_ work: Work) -> Millis {
        work.editions.compactMap(\.addedAt).max() ?? work.createdAt ?? 0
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
                                   description: Text(selectedShelf != nil && status == .any && filter == .all ? "This collection is empty. Add books to it from a book's page."
                                                        : status != .any ? "No titles match the \"\(status.rawValue)\" filter."
                                                        : filter == .downloaded ? "Books you download appear here and work offline." : "No titles of this kind."))
                .padding(.top, 60)
        }
    }
}

struct WorkCell: View {
    @Environment(AppModel.self) private var model
    let work: Work

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            // Every cover sits on the floor of the same 2:3 slot, so a row's
            // titles line up whatever shape the pictures are.
            Color.clear
                .aspectRatio(2.0 / 3.0, contentMode: .fit)
                .overlay(alignment: .bottom) {
                    CoverView(work: work)
                        .overlay(alignment: .topTrailing) { badges }
                }
            if let percent = started {
                ProgressView(value: percent).tint(.accentColor)
            }
            Text(work.title)
                .font(.footnote.weight(.semibold))
                .lineLimit(2)
            Text(work.authorLine)
                .font(.caption)
                .foregroundStyle(.secondary)
                .lineLimit(1)
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(spokenLabel)
    }

    /// One sentence for VoiceOver: what it is, how far along, and what is on this device.
    private var spokenLabel: String {
        var parts = [work.title, work.authorLine].filter { !$0.isEmpty }
        if work.edition(.audio) != nil { parts.append(work.editions.count > 1 ? "book and audiobook" : "audiobook") }
        if finished {
            parts.append("finished")
        } else if let percent = started {
            parts.append("\(Int((percent * 100).rounded())) percent through")
        }
        if work.editions.contains(where: { model.snapshot.downloads[$0.id]?.isComplete == true }) { parts.append("downloaded") }
        return parts.joined(separator: ", ")
    }

    /// How far the edition used last is, if it is started and not finished.
    private var started: Double? {
        let rows = work.editions.compactMap { model.snapshot.progress[$0.id] }
        guard !rows.contains(where: \.finished) else { return nil }
        return rows.max { $0.updatedAt < $1.updatedAt }.flatMap { $0.percent > 0.001 ? $0.percent : nil }
    }

    private var finished: Bool {
        work.editions.contains { model.snapshot.progress[$0.id]?.finished == true }
    }

    @ViewBuilder private var badges: some View {
        let downloaded = work.editions.contains { model.snapshot.downloads[$0.id]?.isComplete == true }
        HStack(spacing: 4) {
            if finished { Image(systemName: "checkmark") }
            if work.edition(.audio) != nil { Image(systemName: "headphones") }
            if downloaded { Image(systemName: "arrow.down.circle.fill") }
        }
        .font(.caption2.weight(.semibold))
        .padding(.horizontal, 6)
        .padding(.vertical, 4)
        .glassEffect()
        .padding(5)
        .opacity(work.edition(.audio) != nil || downloaded || finished ? 1 : 0)
    }
}

/// Routes pushed on the library's navigation stack: a work id, or a series.
enum LibraryRoute {
    private static let prefix = "series:"
    static func series(_ name: String) -> String { prefix + name }
    static func seriesName(_ route: String) -> String? {
        route.hasPrefix(prefix) ? String(route.dropFirst(prefix.count)) : nil
    }
}

/// A series in the grid: its first covers fanned out, and how many books.
struct SeriesCell: View {
    let name: String
    let works: [Work]

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Color.clear.aspectRatio(2.0 / 3.0, contentMode: .fit).overlay(alignment: .bottomLeading) {
            ZStack(alignment: .bottomLeading) {
                ForEach(Array(works.prefix(3).enumerated().reversed()), id: \.element.id) { index, work in
                    CoverView(work: work)
                        .scaleEffect(1 - CGFloat(index) * 0.07, anchor: .bottomLeading)
                        .offset(x: CGFloat(index) * 12)
                        .opacity(index == 0 ? 1 : 0.85)
                        .shadow(radius: index == 0 ? 3 : 0, x: 2)
                }
            }
            .padding(.trailing, 24)
            }
            Text(name).font(.footnote.weight(.semibold)).lineLimit(2)
            Text("\(works.count) books").font(.caption).foregroundStyle(.secondary)
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(name), series of \(works.count) books")
    }
}

/// The books of one series, in reading order.
struct SeriesView: View {
    @Environment(AppModel.self) private var model
    let name: String

    @Environment(\.dynamicTypeSize) private var typeSize
    /// Wider cells at the largest text sizes, so titles still fit under covers.
    private var columns: [GridItem] {
        [GridItem(.adaptive(minimum: typeSize.isAccessibilitySize ? 150 : 104, maximum: typeSize.isAccessibilitySize ? 240 : 170),
                  spacing: 16, alignment: .top)]
    }

    private var works: [Work] {
        model.snapshot.works.filter { $0.series == name }
            .sorted { ($0.seriesIndex ?? .infinity, $0.title) < ($1.seriesIndex ?? .infinity, $1.title) }
    }

    var body: some View {
        ScrollView {
            LazyVGrid(columns: columns, spacing: 20) {
                ForEach(works) { work in
                    NavigationLink(value: work.id) {
                        VStack(alignment: .leading, spacing: 4) {
                            WorkCell(work: work)
                            if let index = work.seriesIndex {
                                Text("Book \(index.rounded() == index ? String(Int(index)) : String(index))")
                                    .font(.caption2).foregroundStyle(.tertiary)
                            }
                        }
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding()
        }
        .navigationTitle(name)
        .inlineTitle()
    }
}
