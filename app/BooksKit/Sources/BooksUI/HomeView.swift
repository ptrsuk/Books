import BooksCore
import SwiftUI

/// What the app opens on: the book in hand, the others under way, what is
/// new in the library, and what the user has said they want to read.
struct HomeView: View {
    @Environment(AppModel.self) private var model
    @Environment(AppModel.WindowState.self) private var window
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var width: CGFloat = 0
    /// Room for the cover and the words side by side.
    private var isWide: Bool { width >= 600 && !typeSize.isAccessibilitySize }

    var body: some View {
        // One entry a book: whichever of its ebook and audiobook was used last.
        var seen = Set<String>()
        let continuing = model.continuing.filter { seen.insert($0.work.id).inserted }
        let recent = model.recentlyAdded
        let wanted = model.wanted
        let upNext = model.nextInSeries
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 28) {
                if let first = continuing.first {
                    hero(first)
                }
                Group {
                    ExpiryNotice()
                    PairPrompt()
                }
                .padding(.horizontal, margin - 16)
                if continuing.count > 1 {
                    shelf("Continue") {
                        ForEach(continuing.dropFirst(), id: \.edition.id) { item in
                            Button { resume(item.work, item.edition) } label: {
                                VStack(alignment: .leading, spacing: 6) {
                                    CoverView(work: item.work)
                                        .frame(height: 150)
                                        .overlay(alignment: .bottomTrailing) {
                                            Image(systemName: item.isAudio ? "headphones" : "book")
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
                            .accessibilityLabel("Continue \(item.isAudio ? "listening to" : "reading") \(item.work.title), \(Int((item.progress.percent * 100).rounded())) percent through")
                        }
                    }
                }
                if !upNext.isEmpty {
                    shelf("Next in series") { covers(upNext) }
                }
                if !wanted.isEmpty {
                    shelf("Want to read") { covers(wanted) }
                }
                if !recent.isEmpty {
                    shelf("Recently added") { covers(recent) }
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
            .padding(.vertical)
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        .navigationTitle("Home")
        // The name of the book is the title here.
        .inlineTitle()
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

    /// A titled row that scrolls sideways.
    private func shelf(_ title: String, @ViewBuilder content: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(title).font(.big(25, relativeTo: .title3)).padding(.horizontal, margin)
                .accessibilityAddTraits(.isHeader)
            ScrollView(.horizontal, showsIndicators: false) {
                LazyHStack(alignment: .top, spacing: 14) { content() }
                    .padding(.horizontal, margin)
            }
        }
    }
    private var margin: CGFloat { isWide ? 36 : 16 }

    private func covers(_ works: [Work]) -> some View {
        ForEach(works) { work in
            NavigationLink(value: work.id) {
                WorkCell(work: work).frame(width: 112)
            }
            .buttonStyle(.plain)
        }
    }

    /// Read and Listen when the title has both, the one used last standing out.
    private func heroButtons(_ item: AppModel.ContinueItem) -> some View {
        let other = model.counterpart(of: item.edition)?.edition
        let book = item.isAudio ? other : item.edition
        let audio = item.isAudio ? item.edition : other
        return HStack(spacing: 12) {
            if let book { carryOnButton("Read", "book.fill", item.work, book, first: !item.isAudio) }
            if let audio { carryOnButton("Listen", "headphones", item.work, audio, first: item.isAudio) }
        }
    }

    @ViewBuilder
    private func carryOnButton(_ title: String, _ icon: String, _ work: Work, _ edition: Edition, first: Bool) -> some View {
        let button = Button { resume(work, edition) } label: {
            Label(title, systemImage: icon).font(.headline).lineLimit(1).fixedSize()
        }
        if first { button.buttonStyle(.bigAccent) } else { button.buttonStyle(.glass).buttonBorderShape(.capsule).controlSize(.large) }
    }

    /// The book the user was in last, over the whole screen, with the ways to carry on.
    private func hero(_ item: AppModel.ContinueItem) -> some View {
        let work = item.work
        let cover = NavigationLink(value: work.id) {
            CoverView(work: work, thumb: false, even: true)
                .frame(maxWidth: isWide ? min(310, width * 0.29) : min(230, width * 0.56))
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(work.title), details")
        // The longer the name, the smaller: it fills its place and never spills out of it.
        let long = work.title.count
        let size: CGFloat = isWide ? (long > 60 ? 46 : long > 26 ? 62 : 80) * min(1, max(0.72, width / 1100)) : (long > 60 ? 30 : long > 26 ? 36 : 46)
        let words = VStack(alignment: isWide ? .leading : .center, spacing: 0) {
            Text(work.title)
                .font(.big(size, relativeTo: .largeTitle))
                .kerning(-size * 0.012)
                .lineSpacing(-size * 0.06)
                .lineLimit(4)
                .minimumScaleFactor(0.6)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
            Text(work.authorLine).font(isWide ? .title3 : .body).foregroundStyle(.secondary).lineLimit(1).padding(.top, 8)
            heroButtons(item).padding(.top, isWide ? 26 : 20)
            VStack(alignment: isWide ? .leading : .center, spacing: 9) {
                ProgressView(value: item.progress.percent).tint(.accentColor)
                Text(["\(Int((item.progress.percent * 100).rounded()))%", LeftInBook.words(item)].compactMap { $0 }.joined(separator: ", "))
                    .font(.subheadline).foregroundStyle(.secondary).monospacedDigit()
            }
            .frame(maxWidth: 360)
            .padding(.top, isWide ? 28 : 22)
        }
        .multilineTextAlignment(isWide ? .leading : .center)
        return Group {
            if isWide {
                HStack(spacing: min(56, width * 0.045)) {
                    cover
                    words.frame(maxWidth: .infinity, alignment: .leading)
                }
                .padding(.vertical, 10)
            } else {
                VStack(spacing: 22) {
                    cover
                    words
                }
                .frame(maxWidth: .infinity)
            }
        }
        .padding(.horizontal, margin)
        .accessibilityElement(children: .contain)
    }
}
