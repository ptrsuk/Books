import BooksCore
import SwiftUI

/// Everything kept on this device, with how much space it takes.
struct DownloadsView: View {
    @Environment(AppModel.self) private var model

    private var rows: [(work: Work, edition: Edition, download: DownloadSummary)] {
        var out: [(Work, Edition, DownloadSummary)] = []
        for work in model.snapshot.works {
            for edition in work.editions {
                if let d = model.snapshot.downloads[edition.id] { out.append((work, edition, d)) }
            }
        }
        return out
    }

    var body: some View {
        BookList {
            if rows.isEmpty {
                ContentUnavailableView("No downloads", systemImage: "arrow.down.circle",
                                       description: Text("Download a book or audiobook from its page to read or listen offline."))
                    .listRowBackground(Color.clear)
            } else {
                Section {
                    ForEach(rows, id: \.edition.id) { row in
                        BookLink(id: row.work.id, spot: "downloads") {
                            HStack(spacing: 12) {
                                CoverView(work: row.work, tiny: true).frame(width: 44)
                                VStack(alignment: .leading, spacing: 3) {
                                    Text(row.work.title).font(.subheadline.weight(.semibold)).lineLimit(1)
                                    Text(status(row.edition, row.download)).font(.caption).foregroundStyle(row.download.hasFailed ? .red : .secondary)
                                    if row.download.isActive {
                                        ProgressView(value: row.download.fraction)
                                    }
                                }
                            }
                        }
                        .swipeActions {
                            Button("Remove", role: .destructive) { model.removeDownload(row.edition) }
                        }
                    }
                } footer: {
                    Text("\(model.downloadedBytes.byteText) on this device. Swipe a row to remove it.")
                }
            }
        }
        .screenTop(.downloads, "Downloads")
        .placeLook(model.bookInHand)
        .navigationDestination(for: String.self) { id in
            if let name = LibraryRoute.seriesName(id) {
                SeriesView(name: name).environment(model).opensOutOfCover(id)
            } else {
                WorkDetailView(workID: id).environment(model).opensOutOfCover(id)
            }
        }
    }

    private func status(_ edition: Edition, _ download: DownloadSummary) -> String {
        let kind = edition.kind == .audio ? "Audiobook" : edition.kind == .pdf ? "PDF" : "Ebook"
        if download.isComplete { return "\(kind) · \(download.bytesDone.byteText)" }
        if download.hasFailed { return "\(kind) · Failed: \(download.firstError ?? "unknown error")" }
        return "\(kind) · \(download.bytesDone.byteText) of \(download.bytesTotal.byteText)"
    }
}
