import BooksCore
import BooksUI
import Foundation
import WidgetKit

/// Keeps the widgets' copy of "what am I in the middle of" up to date.
@MainActor
enum ContinuePublisher {
    private static var last: [ContinueEntry] = []
    private static var pending: Task<Void, Never>?

    static func attach(to model: AppModel) {
        guard ContinueShelf.group?.isEmpty == false else { return }
        model.onContinuingChanged = { [weak model] items in
            // Progress is saved every few seconds while reading; the widgets need far less.
            pending?.cancel()
            pending = Task {
                try? await Task.sleep(nanoseconds: 2_000_000_000)
                guard !Task.isCancelled, let model else { return }
                await publish(items, model: model)
            }
        }
    }

    private static func publish(_ items: [AppModel.ContinueItem], model: AppModel) async {
        let entries = items.prefix(6).map { item in
            ContinueEntry(editionID: item.edition.id, workID: item.work.id, title: item.work.title,
                          author: item.work.authorLine, isAudio: item.isAudio,
                          // Whole percents, so a page turn does not redraw every widget.
                          percent: (item.progress.percent * 100).rounded() / 100,
                          updatedAt: item.progress.updatedAt, cover: nil)
        }
        let comparable = entries.map { entry -> ContinueEntry in var e = entry; e.updatedAt = 0; return e }
        guard comparable != last else { return }
        var covers: [String: Data] = [:]
        for entry in entries {
            if let data = await model.coverData(workID: entry.workID) { covers[entry.workID] = data }
        }
        ContinueShelf.save(entries, covers: covers)
        last = comparable
        WidgetCenter.shared.reloadAllTimelines()
    }
}
