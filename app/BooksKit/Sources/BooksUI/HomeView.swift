import BooksCore
import SwiftUI

/// What the app opens on: the book in hand, the others under way, what is
/// new in the library, and what the user has said they want to read.
struct HomeView: View {
    @Environment(AppModel.self) private var model
    @Environment(AppModel.WindowState.self) private var window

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
                ExpiryNotice()
                PairPrompt()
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
        .navigationTitle("Home")
        .navigationDestination(for: String.self) { id in
            if let name = LibraryRoute.seriesName(id) {
                SeriesView(name: name).environment(model)
            } else {
                WorkDetailView(workID: id).environment(model)
            }
        }
        .refreshable { await model.refreshNow() }
    }

    private func resume(_ work: Work, _ edition: Edition) {
        model.focus(window)
        model.carryOn(work, edition)
    }

    /// A titled row that scrolls sideways.
    private func shelf(_ title: String, @ViewBuilder content: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(title).font(.title3.weight(.semibold)).padding(.horizontal)
                .accessibilityAddTraits(.isHeader)
            ScrollView(.horizontal, showsIndicators: false) {
                LazyHStack(alignment: .top, spacing: 14) { content() }
                    .padding(.horizontal)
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

    /// Read and Listen when the title has both, the one used last standing out.
    private func heroButtons(_ item: AppModel.ContinueItem) -> some View {
        let other = model.counterpart(of: item.edition)?.edition
        let book = item.isAudio ? other : item.edition
        let audio = item.isAudio ? item.edition : other
        return HStack(spacing: 10) {
            if let book { carryOnButton("Read", "book.fill", item.work, book, first: !item.isAudio) }
            if let audio { carryOnButton("Listen", "headphones", item.work, audio, first: item.isAudio) }
        }
    }

    @ViewBuilder
    private func carryOnButton(_ title: String, _ icon: String, _ work: Work, _ edition: Edition, first: Bool) -> some View {
        let button = Button { resume(work, edition) } label: {
            Label(title, systemImage: icon).font(.subheadline.weight(.semibold)).lineLimit(1).fixedSize().padding(.horizontal, 4)
        }
        if first { button.buttonStyle(.glassProminent) } else { button.buttonStyle(.glass) }
    }

    /// The book the user was in last, large, with the ways to carry on.
    private func hero(_ item: AppModel.ContinueItem) -> some View {
        HStack(spacing: 16) {
            NavigationLink(value: item.work.id) {
                CoverView(work: item.work).frame(height: 148)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("\(item.work.title), details")
            VStack(alignment: .leading, spacing: 6) {
                Text(item.isAudio ? "Keep listening" : "Keep reading")
                    .font(.caption.weight(.semibold)).textCase(.uppercase).foregroundStyle(.secondary)
                Text(item.work.title).font(.system(.title3, design: .serif).weight(.semibold)).lineLimit(2)
                Text(item.work.authorLine).font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
                Spacer(minLength: 4)
                HStack(spacing: 12) {
                    ProgressView(value: item.progress.percent).tint(.accentColor).frame(minWidth: 30, maxWidth: 160)
                    Text("\(Int((item.progress.percent * 100).rounded()))%")
                        .font(.caption).foregroundStyle(.secondary).monospacedDigit()
                }
                heroButtons(item)
            }
            Spacer(minLength: 0)
        }
        .padding(16)
        .frame(maxWidth: 600, alignment: .leading)
        .background {
            LinearGradient(colors: [Color(hue: item.work.hue, saturation: 0.45, brightness: 0.6).opacity(0.55),
                                    Color(hue: item.work.hue + 0.08, saturation: 0.35, brightness: 0.4).opacity(0.25)],
                           startPoint: .topLeading, endPoint: .bottomTrailing)
                .clipShape(RoundedRectangle(cornerRadius: 26, style: .continuous))
        }
        .glassEffect(.regular, in: .rect(cornerRadius: 26, style: .continuous))
        .padding(.horizontal)
        .accessibilityElement(children: .contain)
    }
}
