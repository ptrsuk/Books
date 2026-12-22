#if os(iOS) && !targetEnvironment(macCatalyst)
import BooksCore
import BooksUI
import CarPlay

/// The car's screen: audiobooks in progress, the rest of the audiobooks, and
/// the system's Now Playing screen. Playback itself is the app's own player,
/// so the car's buttons and the steering wheel already control it.
///
/// CarPlay shows this only when the app is signed with Apple's CarPlay audio
/// entitlement (com.apple.developer.carplay-audio), which has to be requested
/// for the developer account. Until then this code is simply never called.
final class CarPlaySceneDelegate: UIResponder, CPTemplateApplicationSceneDelegate {
    private var controller: CPInterfaceController?
    private var refresh: Task<Void, Never>?

    func templateApplicationScene(_ scene: CPTemplateApplicationScene, didConnect controller: CPInterfaceController) {
        self.controller = controller
        Task { @MainActor in
            let model = SharedModel.instance
            _ = await model.readyForIntents()
            show(model)
            // Keep the lists current while the car is connected.
            refresh = Task { @MainActor [weak self] in
                var last = Self.signature(model)
                while !Task.isCancelled {
                    try? await Task.sleep(nanoseconds: 5_000_000_000)
                    let now = Self.signature(model)
                    if now != last {
                        last = now
                        self?.show(model)
                    }
                }
            }
        }
    }

    func templateApplicationScene(_ scene: CPTemplateApplicationScene, didDisconnectInterfaceController controller: CPInterfaceController) {
        refresh?.cancel()
        refresh = nil
        self.controller = nil
    }

    /// Changes when a list on the car's screen would read differently.
    @MainActor
    private static func signature(_ model: AppModel) -> String {
        let going = model.continuing.filter(\.isAudio).map { "\($0.edition.id):\(Int($0.progress.percent * 100))" }
        let all = model.snapshot.works.filter { $0.edition(.audio) != nil }.map(\.id)
        return "\(model.phase == .signedIn)|\(going)|\(all)"
    }

    @MainActor
    private func show(_ model: AppModel) {
        guard let controller else { return }
        guard model.phase == .signedIn else {
            let item = CPListItem(text: "Sign in on your iPhone", detailText: "Open Earmark on the phone to connect to your server.")
            let list = CPListTemplate(title: "Earmark", sections: [CPListSection(items: [item])])
            controller.setRootTemplate(list, animated: false, completion: nil)
            return
        }
        let going = model.continuing.filter(\.isAudio).prefix(CPListTemplate.maximumItemCount).map { item in
            row(model, item.work, item.edition, detail: "\(Int((item.progress.percent * 100).rounded()))% · \(item.work.authorLine)")
        }
        let continueList = CPListTemplate(title: "Continue", sections: [CPListSection(items: Array(going))])
        continueList.tabImage = UIImage(systemName: "play.circle")
        continueList.emptyViewTitleVariants = ["Nothing in progress"]
        continueList.emptyViewSubtitleVariants = ["Audiobooks you have started appear here."]

        let all = model.snapshot.works.filter { $0.edition(.audio) != nil }
            .sorted { $0.title.localizedCaseInsensitiveCompare($1.title) == .orderedAscending }
            .prefix(CPListTemplate.maximumItemCount)
            .compactMap { work in work.edition(.audio).map { row(model, work, $0, detail: work.authorLine) } }
        let library = CPListTemplate(title: "Audiobooks", sections: [CPListSection(items: Array(all))])
        library.tabImage = UIImage(systemName: "books.vertical")
        library.emptyViewTitleVariants = ["No audiobooks"]

        controller.setRootTemplate(CPTabBarTemplate(templates: [continueList, library]), animated: false, completion: nil)
    }

    @MainActor
    private func row(_ model: AppModel, _ work: Work, _ edition: Edition, detail: String) -> CPListItem {
        let item = CPListItem(text: work.title, detailText: detail)
        item.isPlaying = model.player.book?.edition.id == edition.id
        item.handler = { [weak self] _, done in
            Task { @MainActor in
                model.listen(work, edition)
                // The app's own player screen stays on the phone; the car shows Now Playing.
                model.showPlayer = false
                if self?.controller?.topTemplate !== CPNowPlayingTemplate.shared {
                    self?.controller?.pushTemplate(CPNowPlayingTemplate.shared, animated: true, completion: nil)
                }
                done()
            }
        }
        Task { @MainActor in
            if let data = await model.coverData(workID: work.id), let image = UIImage(data: data) { item.setImage(image) }
        }
        return item
    }
}
#endif
