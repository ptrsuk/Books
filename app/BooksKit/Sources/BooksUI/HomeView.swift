import BooksCore
import SwiftUI

/// Now: the book in hand over the whole screen, with the ways to carry on,
/// and what else there is along the foot. The web's first screen is laid out
/// the same (web/src/library/home.css).
struct HomeView: View {
    @Environment(AppModel.self) private var model
    @Environment(AppModel.WindowState.self) private var window
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.wideScreen) private var wide
    @Environment(\.unit) private var unit
    @State private var room = CGSize.zero
    /// The cover and the words side by side, on a screen lying down.
    private var isBeside: Bool { wide && room.width > room.height && !typeSize.isAccessibilitySize }
    private var margin: CGFloat { wide ? 44 * unit : 16 }

    var body: some View {
        // One entry a book: whichever of its ebook and audiobook was used last.
        var seen = Set<String>()
        let continuing = model.continuing.filter { seen.insert($0.work.id).inserted }
        let wanted = model.wanted
        let upNext = model.nextInSeries
        ScrollView {
            VStack(alignment: .leading, spacing: 28) {
                if let first = continuing.first {
                    VStack(spacing: 0) {
                        hero(first.work, first)
                        Spacer(minLength: 24 * unit)
                        ExpiryNotice().padding(.horizontal, margin).padding(.bottom, 20 * unit)
                        rail(continuing.dropFirst().map(\.work), without: first.work)
                    }
                    .frame(maxWidth: .infinity, minHeight: wide ? room.height : nil)
                } else if let newest = model.recentlyAdded.first {
                    // Nothing begun: the newest arrival is put forward.
                    VStack(spacing: 0) {
                        hero(newest, nil)
                        Spacer(minLength: 24 * unit)
                        ExpiryNotice().padding(.horizontal, margin).padding(.bottom, 20 * unit)
                        rail([], without: newest)
                    }
                    .frame(maxWidth: .infinity, minHeight: wide ? room.height : nil)
                } else {
                    ExpiryNotice().padding(.horizontal, margin)
                }
                if !upNext.isEmpty {
                    shelf("Next in series") { covers(upNext) }
                }
                if !wanted.isEmpty {
                    shelf("Want to read") { covers(wanted) }
                }
                if model.snapshot.works.isEmpty {
                    ContentUnavailableView {
                        Label(model.isSyncing ? "Loading your library" : "No books yet", systemImage: "books.vertical")
                    } description: {
                        Text(model.isSyncing ? "" : "Add EPUBs or audiobooks to the server's library folder, then pull down to refresh.")
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.top, 60)
                }
            }
            .padding(.bottom, wide ? 0 : 20)
        }
        .onGeometryChange(for: CGSize.self) { $0.size } action: { room = $0 }
        .screenTop(.home, "Home")
        .navigationDestination(for: String.self) { id in
            if let name = LibraryRoute.seriesName(id) {
                SeriesView(name: name).environment(model)
            } else {
                WorkDetailView(workID: id).environment(model)
            }
        }
        .refreshable { await model.refreshNow() }
        .bookLook(model.bookInHand)
    }

    private func resume(_ work: Work, _ edition: Edition) {
        model.focus(window)
        model.carryOn(work, edition)
    }

    // MARK: The book in hand

    @ViewBuilder private func hero(_ work: Work, _ item: AppModel.ContinueItem?) -> some View {
        let cover = NavigationLink(value: work.id) {
            CoverView(work: work, thumb: false, even: true)
                .frame(width: isBeside ? 248 * unit : wide ? 290 * unit : min(236, room.width * 0.54))
                .shadow(color: .black.opacity(0.45), radius: 25 * unit, y: 22 * unit)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(work.title), details")
        if isBeside {
            HStack(alignment: .top, spacing: 44 * unit) {
                cover.padding(.top, 8 * unit)
                words(work, item).padding(.top, 16 * unit).frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.horizontal, margin)
            .accessibilityElement(children: .contain)
        } else {
            VStack(spacing: 26 * unit) {
                cover
                words(work, item)
            }
            .frame(maxWidth: .infinity)
            .padding(.horizontal, margin)
            .accessibilityElement(children: .contain)
        }
    }

    private func words(_ work: Work, _ item: AppModel.ContinueItem?) -> some View {
        // The longer the name, the smaller: it fills its place and never spills out of it.
        let long = work.title.count
        let size: CGFloat = wide ? (long > 60 ? 46 : long > 26 ? 64 : 84) * unit : (long > 60 ? 30 : long > 26 ? 40 : 50)
        let side: HorizontalAlignment = isBeside ? .leading : .center
        return VStack(alignment: side, spacing: 0) {
            BigName(work.title, size: size)
                .lineLimit(4)
                .minimumScaleFactor(0.6)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: wide ? 580 * unit : nil, alignment: isBeside ? .leading : .center)
            Text(work.authorLine).font(.plain(wide ? 20 * unit : 17)).opacity(0.88).lineLimit(1).padding(.top, wide ? 14 * unit : 10)
            ways(work, item).padding(.top, wide ? 28 * unit : 22)
            if let item {
                VStack(alignment: side, spacing: wide ? 11 * unit : 10) {
                    ThinBar(part: item.progress.percent, height: wide ? 4 * unit : 4)
                    Text(whereabouts(item)).font(.plain(wide ? 16 * unit : 15)).monospacedDigit().opacity(0.88)
                }
                .frame(maxWidth: wide ? 440 * unit : 340)
                .padding(.top, wide ? 28 * unit : 24)
            }
        }
        .multilineTextAlignment(isBeside ? .leading : .center)
    }

    /// "Chapter 7, about 4 hours left".
    private func whereabouts(_ item: AppModel.ContinueItem) -> String {
        let locator = item.progress.locator
        let at = Int64(locator["position_ms"]?.intValue ?? 0)
        let name = item.isAudio ? item.edition.chapters?.last { ($0.startMs ?? 0) <= at }?.title : locator["title"]?.stringValue
        let place = chapterInPassing(name) ?? "\(Int((item.progress.percent * 100).rounded()))%"
        return [place, LeftInBook.words(item)].compactMap { $0 }.joined(separator: ", ")
    }

    /// Read and Listen when the title has both, the one used last standing out.
    private func ways(_ work: Work, _ item: AppModel.ContinueItem?) -> some View {
        let first = item?.edition ?? ([.epub, .pdf, .audio] as [EditionKind]).compactMap { work.edition($0) }.first { $0.isUsable }
        let other = first.flatMap { model.counterpart(of: $0)?.edition }
        return HStack(spacing: wide ? 12 * unit : 12) {
            ForEach([first, other].compactMap { $0 }, id: \.id) { edition in
                Button { resume(work, edition) } label: {
                    HStack(spacing: wide ? 10 * unit : 10) {
                        Image(systemName: edition.kind == .audio ? "headphones" : "book")
                        Text(edition.kind == .audio ? "Listen" : "Read").lineLimit(1).fixedSize()
                    }
                }
                .buttonStyle(PillStyle(filled: edition.id == first?.id, unit: wide ? unit : 0.95))
            }
        }
    }

    // MARK: What else there is

    /// The others under way, then the newest arrivals: covers alone, along the foot.
    @ViewBuilder private func rail(_ reading: [Work], without first: Work) -> some View {
        let newest = model.snapshot.works.sorted { ($0.createdAt ?? 0) > ($1.createdAt ?? 0) }
        let works = Self.few(reading + newest, without: first.id)
        let books = ForEach(works) { work in
            NavigationLink(value: work.id) { CoverView(work: work, even: true) }
                .buttonStyle(.plain)
                .accessibilityLabel(work.title)
                .frame(maxWidth: wide ? 73 * unit : 76)
        }
        if wide {
            // Ten of them reach from edge to edge.
            HStack(spacing: max(8, (room.width - 2 * margin - 730 * unit) / 9)) { books }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, margin).padding(.bottom, 24 * unit)
        } else {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 12) { books }.frame(height: 114).padding(.horizontal, margin)
            }
        }
    }

    static func few(_ works: [Work], without first: String) -> [Work] {
        var seen: Set<String> = [first]
        // Not lazily: that asks about each more than once, and the second time all of them have been seen.
        return Array(works.filter { seen.insert($0.id).inserted }.prefix(10))
    }

    /// A titled row that scrolls sideways.
    private func shelf(_ title: String, @ViewBuilder content: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(title).font(.big(28, relativeTo: .title3)).padding(.horizontal, margin)
                .accessibilityAddTraits(.isHeader)
            ScrollView(.horizontal, showsIndicators: false) {
                LazyHStack(alignment: .top, spacing: 16) { content() }
                    .padding(.horizontal, margin)
            }
        }
    }

    private func covers(_ works: [Work]) -> some View {
        ForEach(works) { work in
            NavigationLink(value: work.id) {
                WorkCell(work: work).frame(width: 112)
            }
            .buttonStyle(.plain)
        }
    }
}

#if DEBUG
extension ReaderDebug {
    /// How many covers stand along the foot of Now, for the self-test.
    public static func coversAtFoot(_ model: AppModel) -> Int {
        HomeView.few(model.snapshot.works, without: model.bookInHand?.id ?? "").count
    }
}
#endif

/// The two large ways into a book: one filled with the accent colour, the other see-through.
struct PillStyle: ButtonStyle {
    let filled: Bool
    var unit: CGFloat = 1

    func makeBody(configuration: Configuration) -> some View {
        let label = configuration.label
            .font(.plain(18 * unit, "SemiBold"))
            .padding(.horizontal, 26 * unit)
            .frame(minHeight: 52 * unit)
        Group {
            if filled {
                label.modifier(OnAccent()).background(Color.accentColor, in: Capsule())
            } else {
                label.background(.primary.opacity(0.14), in: Capsule())
            }
        }
        .contentShape(Capsule())
        .opacity(configuration.isPressed ? 0.75 : 1)
    }
}
