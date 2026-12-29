import BooksCore
import SwiftUI

struct WorkDetailView: View {
    @Environment(AppModel.self) private var model
    let workID: String
    @State private var expanded = false
    @Environment(\.dismiss) private var dismiss
    @State private var namingShelf = false
    @State private var editing = false
    @State private var combining = false
    @State private var canRemove = false
    @State private var removing: Edition?
    @State private var newShelfName = ""

    var body: some View {
        if let work = model.work(id: workID) {
            ScrollView {
                VStack(spacing: 20) {
                    CoverView(work: work, thumb: false)
                        .frame(maxHeight: 300)
                        .padding(.top, 8)
                    VStack(spacing: 4) {
                        Text(work.title)
                            .font(.big(40, relativeTo: .title))
                            .kerning(-0.4)
                            .multilineTextAlignment(.center)
                        if !work.authors.isEmpty {
                            Text(work.authorLine).font(.headline).foregroundStyle(.secondary)
                        }
                        if let series = work.series {
                            NavigationLink(value: LibraryRoute.series(series)) {
                                Label(seriesLine(series, work.seriesIndex), systemImage: "books.vertical")
                                    .font(.subheadline)
                            }
                        }
                    }
                    ShelfAndRating(work: work)
                    VStack(spacing: 12) {
                        ForEach(work.editions.filter { each in !work.otherVersions.contains { $0.id == each.id } }) { edition in
                            EditionCard(work: work, edition: edition)
                        }
                        if !work.otherVersions.isEmpty {
                            OtherVersions(work: work)
                        }
                    }
                    if model.ai.canAsk, let book = work.edition(.epub) ?? work.edition(.pdf), book.isUsable {
                        ReadAhead(editionID: book.id) { _ = try? await model.fetchNotes(book.id) }
                            .id(book.id)
                            .padding()
                            .glassEffect(.regular, in: .rect(cornerRadius: 22, style: .continuous))
                    }
                    if model.canEditLibrary { PairingCard(work: work, onLinked: { gone in if gone { dismiss() } }) }
                    if let description = work.description, !description.isEmpty {
                        VStack(alignment: .leading, spacing: 6) {
                            Text(plain(description))
                                .font(.callout)
                                .lineLimit(expanded ? nil : 6)
                            if description.count > 280 {
                                Button(expanded ? "Less" : "More") { withAnimation { expanded.toggle() } }
                                    .font(.callout)
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
                .padding()
                .frame(maxWidth: 640)
                .frame(maxWidth: .infinity)
            }
            .inlineTitle()
            .bookLook(work)
            .toolbar {
                ToolbarItem(placement: .primaryAction) {
                    Menu {
                        ForEach(model.snapshot.collections) { shelf in
                            Button {
                                model.toggle(workID: work.id, in: shelf)
                            } label: {
                                Label(shelf.name, systemImage: shelf.workIDs.contains(work.id) ? "checkmark" : "folder")
                            }
                        }
                        Button("New collection", systemImage: "plus") {
                            newShelfName = ""
                            namingShelf = true
                        }
                    } label: {
                        Label("Collections", systemImage: model.snapshot.collections.contains { $0.workIDs.contains(work.id) } ? "folder.fill" : "folder.badge.plus")
                    }
                }
                if model.canEditLibrary {
                    ToolbarItem(placement: .primaryAction) {
                        Menu {
                            Button("Edit details", systemImage: "pencil") { editing = true }
                            Button("Combine with another book", systemImage: "arrow.triangle.merge") { combining = true }
                            if work.editions.count > 1 {
                                Menu("Separate", systemImage: "arrow.triangle.branch") {
                                    ForEach(work.editions) { edition in
                                        Button(separateLabel(edition)) {
                                            Task { if let problem = await model.separate(edition) { model.alertMessage = problem } }
                                        }
                                    }
                                }
                            }
                            if canRemove {
                                Divider()
                                if work.editions.count > 1 {
                                    Menu("Remove from library", systemImage: "trash") {
                                        ForEach(work.editions) { edition in
                                            Button(separateLabel(edition), role: .destructive) { removing = edition }
                                        }
                                    }
                                } else if let only = work.editions.first {
                                    Button("Remove from library", systemImage: "trash", role: .destructive) { removing = only }
                                }
                            }
                        } label: {
                            Label("Edit", systemImage: "ellipsis")
                        }
                    }
                }
            }
            .task { canRemove = await model.canRemoveFromLibrary() }
            .confirmationDialog("Remove from library?", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }), titleVisibility: .visible, presenting: removing) { edition in
                Button("Remove from library", role: .destructive) {
                    let last = work.editions.count <= 1
                    Task {
                        if let problem = await model.removeFromLibrary(edition) { model.alertMessage = problem }
                        else if last { dismiss() }
                    }
                }
                Button("Cancel", role: .cancel) {}
            } message: { edition in
                Text("\(work.title) (\(separateLabel(edition))) is moved to the server's removed folder, not deleted. Moving the file back brings the book back with its reading place and notes.")
            }
            .sheet(isPresented: $editing) { EditDetailsSheet(work: work).environment(model).bookSheet(work) }
            .sheet(isPresented: $combining) { CombineSheet(work: work, onCombined: { dismiss() }).environment(model).bookSheet(work) }
            .alert("New collection", isPresented: $namingShelf) {
                TextField("Name", text: $newShelfName)
                Button("Create") { model.createCollection(named: newShelfName, containing: work.id) }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("\(work.title) will be added to it.")
            }
        } else {
            ContentUnavailableView("No longer in the library", systemImage: "book.closed")
        }
    }

    private func separateLabel(_ edition: Edition) -> String {
        let kind = edition.kind == .audio ? "Audiobook" : edition.kindRaw.uppercased()
        guard let size = edition.size else { return kind }
        return "\(kind), \(ByteCountFormatter.string(fromByteCount: size, countStyle: .file))"
    }

    private func seriesLine(_ series: String, _ index: Double?) -> String {
        guard let index else { return series }
        let number = index.rounded() == index ? String(Int(index)) : String(index)
        return "\(series), book \(number)"
    }

    /// Descriptions often arrive as HTML from the publisher.
    private func plain(_ text: String) -> String {
        text.replacingOccurrences(of: "<br\\s*/?>|</p>", with: "\n", options: .regularExpression)
            .replacingOccurrences(of: "<[^>]+>", with: "", options: .regularExpression)
            .replacingOccurrences(of: "&amp;", with: "&")
            .replacingOccurrences(of: "&nbsp;", with: " ")
            .replacingOccurrences(of: "&quot;", with: "\"")
            .replacingOccurrences(of: "&#39;", with: "'")
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

/// The PDF of a book that is also an EPUB, and the like: the same book, at the same place.
private struct OtherVersions: View {
    let work: Work
    @State private var open = false

    var body: some View {
        VStack(spacing: 12) {
            Button { withAnimation(.snappy(duration: 0.25)) { open.toggle() } } label: {
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Other versions").font(.subheadline.weight(.semibold))
                        Text("\(kinds), at the same place in the book")
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                    Spacer()
                    Image(systemName: "chevron.down").font(.footnote.weight(.semibold)).foregroundStyle(.secondary)
                        .rotationEffect(.degrees(open ? 180 : 0))
                }
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .padding(.horizontal, 16).padding(.vertical, 4)
            .accessibilityHint(open ? "Hides them" : "Shows them")
            if open {
                ForEach(work.otherVersions) { EditionCard(work: work, edition: $0) }
            }
        }
    }

    private var kinds: String {
        let names = work.otherVersions.map { $0.kind == .pdf ? "PDF" : $0.kind == .epub ? "Ebook" : $0.kindRaw.capitalized }
        return NSOrderedSet(array: names).array.compactMap { $0 as? String }.joined(separator: ", ")
    }
}

/// One edition of a work: what it is, how far along, and the buttons to
/// open and download it.
struct EditionCard: View {
    @Environment(AppModel.self) private var model
    @Environment(AppModel.WindowState.self) private var window
    let work: Work
    let edition: Edition

    var body: some View {
        let progress = model.sharedProgress(work, edition)
        let download = model.download(edition)
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .firstTextBaseline) {
                Label(title, systemImage: icon).font(.headline)
                Spacer()
                Text(facts).font(.subheadline).foregroundStyle(.secondary)
            }
            if let narrators = edition.narrators, !narrators.isEmpty {
                Text("Read by \(narrators.joined(separator: ", "))").font(.subheadline).foregroundStyle(.secondary)
            }
            if let progress, progress.percent > 0.001 || progress.finished {
                HStack {
                    ProgressView(value: progress.finished ? 1 : progress.percent)
                    Text(progress.finished ? "Finished" : "\(Int((progress.percent * 100).rounded()))%")
                        .font(.caption).foregroundStyle(.secondary).monospacedDigit()
                }
            }
            if edition.isUsable {
                if edition.problem != nil {
                    Label("Part of this file is damaged. Some of it may not open or play.", systemImage: "exclamationmark.triangle")
                        .font(.footnote).foregroundStyle(.secondary)
                }
                HStack(spacing: 12) {
                    openButton(progress: progress, download: download)
                    DownloadButton(edition: edition, download: download)
                }
            } else {
                let why = edition.locked == true
                    ? "This copy is copy-protected (DRM), so it can't be opened here."
                    : "The server can't read this file. It may be damaged."
                Label(why, systemImage: edition.locked == true ? "lock" : "exclamationmark.triangle")
                    .font(.subheadline).foregroundStyle(.secondary)
                    .accessibilityLabel("Unavailable. \(why)")
            }
            if download?.isComplete == true, download?.fileHash != edition.fileHash {
                Button {
                    model.startDownload(edition)
                } label: {
                    Label("The file on the server has changed. Download again", systemImage: "arrow.triangle.2.circlepath")
                        .font(.footnote)
                }
            }
        }
        .padding()
        .glassEffect(.regular, in: .rect(cornerRadius: 22, style: .continuous))
    }

    @ViewBuilder
    private func openButton(progress: ProgressRow?, download: DownloadSummary?) -> some View {
        let started = (progress?.percent ?? 0) > 0.001 && progress?.finished != true
        switch edition.kind {
        case .audio:
            Button {
                model.focus(window)
                model.carryOn(work, edition)
            } label: {
                Label(started ? "Continue" : "Listen", systemImage: "play.fill").lineLimit(1).frame(maxWidth: .infinity)
            }
            .buttonStyle(.accent)
            .controlSize(.large)
        default:
            Button {
                model.focus(window)
                model.carryOn(work, edition)
            } label: {
                if model.isOpening(edition) {
                    HStack(spacing: 8) { ProgressView(); Text("Getting the book") }
                        .lineLimit(1).minimumScaleFactor(0.8).frame(maxWidth: .infinity)
                } else {
                    Label(started ? "Continue" : "Read", systemImage: "book.fill")
                        .lineLimit(1).frame(maxWidth: .infinity)
                }
            }
            .buttonStyle(.accent)
            .controlSize(.large)
            .disabled(model.isOpening(edition))
            .accessibilityLabel(model.isOpening(edition) ? "Getting the book" : (started ? "Continue reading" : "Read"))
        }
    }

    private var title: String {
        switch edition.kind {
        case .audio: return "Audiobook"
        case .epub: return "Ebook"
        case .pdf: return "PDF"
        case nil: return edition.kindRaw.capitalized
        }
    }

    private var icon: String {
        switch edition.kind {
        case .audio: return "headphones"
        case .pdf: return "doc.richtext"
        default: return "book"
        }
    }

    private var facts: String {
        var parts: [String] = []
        if let duration = edition.durationMs, duration > 0 { parts.append(duration.durationText) }
        if let pages = edition.pages, pages > 0 { parts.append(pages == 1 ? "1 page" : "\(pages) pages") }
        if let size = edition.size, size > 0 { parts.append(size.byteText) }
        return parts.joined(separator: " · ")
    }
}

/// Download, progress with cancel, or remove, depending on the state.
struct DownloadButton: View {
    @Environment(AppModel.self) private var model
    let edition: Edition
    let download: DownloadSummary?
    @State private var confirmRemove = false

    var body: some View {
        Group {
            if let download {
                if download.isComplete {
                    Button { confirmRemove = true } label: {
                        Label("Downloaded", systemImage: "checkmark.circle.fill")
                    }
                    .confirmationDialog("Remove this download?", isPresented: $confirmRemove, titleVisibility: .visible) {
                        Button("Remove download", role: .destructive) { model.removeDownload(edition) }
                    } message: {
                        Text("It stays in your library and can be downloaded again.")
                    }
                } else if download.hasFailed {
                    Button { model.startDownload(edition) } label: {
                        Label("Retry", systemImage: "exclamationmark.arrow.circlepath")
                    }
                    .help(download.firstError ?? "")
                } else {
                    Button { model.removeDownload(edition) } label: {
                        HStack(spacing: 8) {
                            ProgressView(value: download.fraction)
                                .progressViewStyle(.circular)
                            Text("\(Int((download.fraction * 100).rounded()))%").monospacedDigit()
                            Image(systemName: "xmark")
                        }
                    }
                    .accessibilityLabel("Cancel download")
                }
            } else {
                Button { model.startDownload(edition) } label: {
                    Label("Download", systemImage: "arrow.down.circle")
                }
            }
        }
        .buttonStyle(.glass)
        .controlSize(.large)
    }
}

/// The book's shelf (a menu) and the user's rating (five stars, halves by tapping twice).
struct ShelfAndRating: View {
    @Environment(AppModel.self) private var model
    let work: Work

    var body: some View {
        let shelf = model.shelf(of: work)
        let rating = model.rating(of: work) ?? 0
        HStack(spacing: 16) {
            Menu {
                ForEach(Shelf.allCases, id: \.self) { option in
                    Button {
                        model.setShelf(option, for: work)
                    } label: {
                        if option == shelf { Label(option.title, systemImage: "checkmark") } else { Text(option.title) }
                    }
                }
                if model.snapshot.states[work.id]?.status != nil {
                    Divider()
                    Button("Let my reading decide") { model.setShelf(nil, for: work) }
                }
            } label: {
                Label(shelf?.title ?? "Not started", systemImage: Self.icon(shelf))
                    .font(.subheadline.weight(.medium))
                    .padding(.horizontal, 12).padding(.vertical, 7)
                    .glassEffect(.regular, in: .capsule)
            }
            .accessibilityLabel("Shelf: \(shelf?.title ?? "Not started")")
            HStack(spacing: 4) {
                ForEach(1...5, id: \.self) { star in
                    Button {
                        // First tap gives the whole star, a second the half, a third clears.
                        let whole = Double(star)
                        if rating == whole { model.setRating(whole - 0.5, for: work) }
                        else if rating == whole - 0.5 { model.setRating(nil, for: work) }
                        else { model.setRating(whole, for: work) }
                    } label: {
                        Image(systemName: rating >= Double(star) ? "star.fill" : rating >= Double(star) - 0.5 ? "star.leadinghalf.filled" : "star")
                            .foregroundStyle(rating >= Double(star) - 0.5 ? Color.yellow : Color.secondary)
                    }
                    .buttonStyle(.plain)
                    .accessibilityHidden(true)
                }
            }
            .accessibilityElement()
            .accessibilityLabel("Rating")
            .accessibilityValue(rating == 0 ? "Not rated" : "\(rating.formatted()) of 5 stars")
            .accessibilityAdjustableAction { direction in
                switch direction {
                case .increment: model.setRating(min(5, rating + 0.5), for: work)
                case .decrement: model.setRating(rating <= 0.5 ? nil : rating - 0.5, for: work)
                @unknown default: break
                }
            }
        }
    }

    private static func icon(_ shelf: Shelf?) -> String {
        switch shelf {
        case .want: return "bookmark"
        case .reading: return "book"
        case .finished: return "checkmark.circle"
        case .dropped: return "xmark.circle"
        case nil: return "circle.dashed"
        }
    }
}
