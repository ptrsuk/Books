import BooksCore
import SwiftUI

struct LibraryView: View {
    @Environment(AppModel.self) private var model
    @Environment(AppModel.WindowState.self) private var window
    @Environment(\.openWindow) private var openWindow
    @Environment(\.supportsMultipleWindows) private var supportsMultipleWindows
    @Environment(\.wideScreen) private var wide
    @Environment(\.unit) private var unit

    enum Filter: String, CaseIterable, Identifiable {
        case all = "All", books = "Books", audio = "Audiobooks", downloaded = "Downloaded"
        var id: String { rawValue }
    }

    enum Sort: String, CaseIterable, Identifiable {
        case title = "Title", author = "Author", series = "Series", recent = "Recently added"
        case opened = "Recently opened", along = "How far along", rating = "Your rating"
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
    /// Searching what the books say, not what they are called.
    @State private var inside = false
    @AppStorage("library.asList") private var asList = false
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
        [GridItem(.adaptive(minimum: typeSize.isAccessibilitySize || wide ? 140 : 96, maximum: 240), spacing: 18, alignment: .top)]
    }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 20) {
                #if os(iOS)
                if window.searching || !search.isEmpty { SearchLine(words: $search) { window.searching = false }.padding(.horizontal, margin) }
                #endif
                if !search.isEmpty {
                    HStack(spacing: 8) {
                        chip("Titles", selected: !inside) { inside = false }
                        chip("Inside books", selected: inside) { inside = true }
                    }
                    .padding(.horizontal, margin)
                }
                if inside, !search.isEmpty { InsideView(words: search) } else { titles }
            }
            .padding(.vertical)
        }
        .safeAreaInset(edge: .bottom) {
            if model.player.book == nil, search.isEmpty, let item = model.continuing.first {
                BackToBook(item: item, other: model.counterpart(of: item.edition)?.edition) { edition in
                    model.focus(window)
                    model.carryOn(item.work, edition)
                }
            }
        }
        #if os(iOS)
        .screenTop(.library, "Library") { sorting }
        #else
        .navigationTitle("Library")
        .searchable(text: $search, prompt: "Title, author, series or narrator")
        #endif
        .navigationDestination(for: String.self) { id in
            if let name = LibraryRoute.seriesName(id) {
                SeriesView(name: name).environment(model).opensOutOfCover(id)
            } else {
                WorkDetailView(workID: id).environment(model).opensOutOfCover(id)
            }
        }
        .refreshable { await model.refreshNow() }
        .placeLook(model.bookInHand)
        #if DEBUG
        .onChange(of: model.debugSearch) { _, words in
            search = words ?? ""
            inside = words != nil
        }
        #endif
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
        #if !os(iOS)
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
            ToolbarItem(placement: .primaryAction) { sorting }
        }
        #endif
    }

    private var margin: CGFloat { wide ? 44 * unit : 16 }

    private var sorting: some View {
        Menu {
            Picker("View", selection: $asList) {
                Label("Covers", systemImage: "square.grid.2x2").tag(false)
                Label("List", systemImage: "list.bullet").tag(true)
            }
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
                #if os(iOS)
                .labelStyle(.iconOnly).frame(minWidth: 42, minHeight: 44).contentShape(.rect)
                #endif
        }
    }

    @ViewBuilder private var titles: some View {
        if search.isEmpty { PairPrompt().padding(.horizontal, margin - 16) }
        shelfRow

        if shown.isEmpty {
            emptyState
        } else if asList {
            LazyVStack(spacing: 0) {
                ForEach(shown) { work in
                    BookLink(id: work.id, spot: "library") { WorkRow(work: work) }
                    Divider().padding(.leading, 60)
                }
            }
            .padding(.horizontal, margin)
        } else {
            LazyVGrid(columns: columns, spacing: 20) {
                ForEach(items) { item in
                    BookLink(id: item.id, spot: "library") {
                        switch item {
                        case .work(let work): WorkCell(work: work, bare: !typeSize.isAccessibilitySize)
                        case .series(let name, let works): SeriesCell(name: name, works: works)
                        }
                    }
                    .contextMenu {
                        if case .work(let work) = item, supportsMultipleWindows {
                            Button("Open in New Window", systemImage: "macwindow.badge.plus") {
                                openWindow(value: work.id)
                            }
                        }
                    }
                }
            }
            .padding(.horizontal, margin)
        }
    }

    // MARK: Collections

    private var selectedShelf: CollectionRow? {
        model.snapshot.collections.first { $0.id == collectionID }
    }

    private func chip(_ title: String, selected: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) { Text(title).modifier(ChipLook(selected: selected)) }
            .buttonStyle(.plain)
            .accessibilityAddTraits(selected ? .isSelected : [])
    }

    /// What to show, and the user's own shelves: one row of chips, each narrowing the grid.
    private var shelfRow: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(Filter.allCases) { each in
                    chip(each.rawValue, selected: filter == each) { filter = each }
                }
                ForEach(model.snapshot.collections) { shelf in
                    let selected = shelf.id == collectionID
                    Button {
                        collectionID = selected ? "" : shelf.id
                    } label: {
                        HStack(spacing: 6) {
                            Image(systemName: selected ? "folder.fill" : "folder")
                            Text(shelf.name)
                            Text("\(shelf.workIDs.count)").opacity(0.75).monospacedDigit()
                        }
                        .modifier(ChipLook(selected: selected))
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
            .padding(.horizontal, margin)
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
        case .series: works.sort(by: Self.bySeries)
        case .opened:
            let when = Dictionary(uniqueKeysWithValues: works.map { ($0.id, model.lastOpened($0)) })
            works.sort { (when[$0.id] ?? 0) > (when[$1.id] ?? 0) }
        case .along:
            // Under way first, the furthest along at the top; then the finished; then the untouched.
            let far = Dictionary(uniqueKeysWithValues: works.map { ($0.id, model.isFinished($0) ? 0 : model.startedPart(of: $0) ?? -1) })
            works.sort { (far[$0.id] ?? -1) > (far[$1.id] ?? -1) }
        case .rating: works.sort { (model.rating(of: $0) ?? 0) > (model.rating(of: $1) ?? 0) }
        }
        return works
    }

    /// Books in no series come after those that are in one.
    private static func bySeries(_ a: Work, _ b: Work) -> Bool {
        let one = a.series ?? "", other = b.series ?? ""
        if one.isEmpty != other.isEmpty { return !one.isEmpty }
        let order = one.localizedStandardCompare(other)
        if order != .orderedSame { return order == .orderedAscending }
        return !one.isEmpty && (a.seriesIndex ?? .infinity) < (b.seriesIndex ?? .infinity)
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
            Button("Look inside the books") { inside = true }.buttonStyle(.quiet).frame(maxWidth: .infinity)
        } else {
            ContentUnavailableView("Nothing here", systemImage: "tray",
                                   description: Text(selectedShelf != nil && status == .any && filter == .all ? "This collection is empty. Add books to it from a book's page."
                                                        : status != .any ? "No titles match the \"\(status.rawValue)\" filter."
                                                        : filter == .downloaded ? "Books you download appear here and work offline." : "No titles of this kind."))
                .padding(.top, 60)
        }
    }
}

/// A chip in a row of them: filled with the accent colour when it is on.
struct ChipLook: ViewModifier {
    let selected: Bool
    var small = false
    @Environment(\.onAccent) private var onAccent
    @Environment(\.colorScheme) private var colorScheme

    func body(content: Content) -> some View {
        content
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(selected ? onAccent ?? (colorScheme == .dark ? .black : .white) : .primary)
            .padding(.horizontal, small ? 13 : 15)
            .padding(.vertical, small ? 7 : 9)
            .background(selected ? Color.accentColor : Color.primary.opacity(0.12), in: Capsule())
            .contentShape(Capsule())
    }
}

#if os(iOS)
/// Where to write what is looked for.
private struct SearchLine: View {
    @Binding var words: String
    let close: () -> Void
    @FocusState private var writing: Bool

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "magnifyingglass").foregroundStyle(.secondary).accessibilityHidden(true)
            TextField("Title, author, series or narrator", text: $words)
                .focused($writing).autocorrectionDisabled().submitLabel(.search)
                .accessibilityLabel("Search the library")
            Button {
                words = ""
                close()
            } label: {
                Image(systemName: "xmark").font(.subheadline.weight(.semibold)).frame(width: 40, height: 44).contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Close search")
        }
        .padding(.leading, 16).padding(.trailing, 4)
        .background(.primary.opacity(0.12), in: .capsule)
        .onAppear { if words.isEmpty { writing = true } }
    }
}
#endif

/// The way back to the book in hand from anywhere in the library.
private struct BackToBook: View {
    let item: AppModel.ContinueItem
    let other: Edition?
    let open: (Edition) -> Void

    var body: some View {
        let left = LeftInBook.words(item)?.replacingOccurrences(of: "about ", with: "") ?? "\(Int((item.progress.percent * 100).rounded()))%"
        // To hear, then to read, as on the first screen the other way about: the thumb is at the right.
        let ways = [item.edition, other].compactMap { $0 }.sorted { $0.kind == .audio && $1.kind != .audio }
        HStack(spacing: 6) {
            Button { open(item.edition) } label: {
                HStack(spacing: 14) {
                    CoverView(work: item.work, tiny: true).frame(width: 34).environment(\.spot, "bar")
                    VStack(alignment: .leading, spacing: 1) {
                        Text(item.work.title).font(.subheadline.weight(.bold)).lineLimit(1)
                        Text(left.prefix(1).uppercased() + left.dropFirst()).font(.subheadline).lineLimit(1)
                    }
                    Spacer(minLength: 8)
                }
                .frame(maxHeight: .infinity)
                .contentShape(.rect)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityAddTraits(.isButton)
            .accessibilityLabel("\(item.isAudio ? "Listen to" : "Read") \(item.work.title), \(left)")
            ForEach(ways, id: \.id) { edition in
                Button { open(edition) } label: {
                    Image(systemName: edition.kind == .audio ? "headphones" : "book").font(.system(size: 23, weight: .medium))
                        .frame(width: 48, height: 56).contentShape(.rect)
                }
                .accessibilityLabel(edition.kind == .audio ? "Listen" : "Read")
            }
        }
        .buttonStyle(.plain)
        .modifier(OnAccent())
        .padding(.leading, 12).padding(.trailing, 8)
        .frame(height: 70)
        .background(Color.accentColor, in: .rect(cornerRadius: 20, style: .continuous))
        .shadow(color: .black.opacity(0.3), radius: 14, y: 6)
        .padding(.horizontal, 16).padding(.bottom, 8)
        .accessibilityElement(children: .contain)
    }
}

struct WorkCell: View {
    @Environment(AppModel.self) private var model
    let work: Work
    /// The cover alone, and how far along.
    var bare = false

    var body: some View {
        VStack(alignment: .leading, spacing: bare ? 9 : 6) {
            // Every cover fills the same 2:3 slot, so a row's titles line up.
            Color.clear
                .aspectRatio(2.0 / 3.0, contentMode: .fit)
                .overlay(alignment: .bottom) {
                    CoverView(work: work)
                        .overlay(alignment: .topTrailing) { if !bare { badges } }
                }
            if bare {
                ThinBar(part: finished ? 1 : started ?? 0).opacity(finished || started != nil ? 1 : 0)
            } else {
                if let percent = started { ThinBar(part: percent) }
                Text(work.title)
                    .font(.footnote.weight(.semibold))
                    .lineLimit(2)
                Text(work.authorLine)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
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

    private var started: Double? { model.startedPart(of: work) }
    private var finished: Bool { model.isFinished(work) }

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
            .environment(\.spot, nil)
            .zoomSource(LibraryRoute.series(name))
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
                    BookLink(id: work.id, spot: "series") {
                        VStack(alignment: .leading, spacing: 4) {
                            WorkCell(work: work)
                            if let index = work.seriesIndex {
                                Text("Book \(index.rounded() == index ? String(Int(index)) : String(index))")
                                    .font(.caption2).foregroundStyle(.tertiary)
                            }
                        }
                    }
                }
            }
            .padding()
        }
        .navigationTitle(name)
        .inlineTitle()
        .bookLook(model.bookInHand, faint: true)
    }
}
