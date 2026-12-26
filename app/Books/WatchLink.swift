#if os(iOS) && !targetEnvironment(macCatalyst)
import BooksCore
import BooksUI
import UIKit
import WatchConnectivity

/// The phone's end of the watch app: tells the watch what is playing and does
/// what it asks. Does nothing without a watch that has the app.
final class WatchLink: NSObject, WCSessionDelegate {
    static let shared = WatchLink()

    @MainActor private var told: WatchState?
    @MainActor private var cover: (workID: String, data: Data?)?
    @MainActor private var watching: Task<Void, Never>?

    func start() {
        guard WCSession.isSupported() else { return }
        WCSession.default.delegate = self
        WCSession.default.activate()
    }

    // MARK: Telling

    @MainActor
    private func follow() {
        watching?.cancel()
        watching = nil
        told = nil
        let session = WCSession.default
        guard session.activationState == .activated, session.isPaired, session.isWatchAppInstalled else { return }
        watching = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                await self?.tell()
                try? await Task.sleep(nanoseconds: 1_000_000_000)
            }
        }
    }

    @MainActor
    private func tell() async {
        let state = await self.state()
        guard told?.differs(from: state) ?? true else { return }
        if (try? WCSession.default.updateApplicationContext(state.message)) != nil { told = state }
    }

    @MainActor
    private func state() async -> WatchState {
        let model = SharedModel.instance
        guard model.phase == .signedIn else { return WatchState(signedIn: false) }
        let going = model.continuing.filter(\.isAudio).prefix(12).map {
            WatchState.Item(id: $0.edition.id, title: $0.work.title, author: $0.work.authorLine,
                            percent: Int(($0.progress.percent * 100).rounded()))
        }
        let player = model.player
        guard let book = player.book else { return WatchState(signedIn: true, going: Array(going)) }
        if cover?.workID != book.work.id {
            cover = (book.work.id, (await model.coverData(workID: book.work.id)).flatMap(Self.small))
        }
        let chapter = player.chapterRange
        var playing = WatchState.Playing(
            title: book.work.title, chapter: player.currentChapter?.title,
            isPlaying: player.isPlaying && !player.isWaiting, rate: Double(player.rate),
            positionMs: player.positionMs, startMs: chapter.lowerBound, endMs: chapter.upperBound, at: Date())
        switch player.sleepTimer {
        case .until(let date): playing.sleepAt = date
        case .endOfChapter: playing.sleepsAtChapterEnd = true
        case nil: break
        }
        return WatchState(signedIn: true, playing: playing, going: Array(going), cover: cover?.data)
    }

    /// Small enough for a message to the watch, which may hold 65 kB in all.
    private static func small(_ data: Data) -> Data? {
        guard let image = UIImage(data: data), image.size.width > 0, image.size.height > 0 else { return nil }
        let scale = min(1, 200 / max(image.size.width, image.size.height))
        let size = CGSize(width: image.size.width * scale, height: image.size.height * scale)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let made = UIGraphicsImageRenderer(size: size, format: format).jpegData(withCompressionQuality: 0.6) { _ in
            image.draw(in: CGRect(origin: .zero, size: size))
        }
        return made.count < 30_000 ? made : nil
    }

    // MARK: Being asked

    @MainActor
    private func carryOut(_ command: WatchCommand) async {
        let model = SharedModel.instance
        // The phone may have been woken for this, with nothing loaded yet.
        guard await model.readyForIntents() else { return }
        let player = model.player
        switch command {
        case .look: break
        case .play:
            if player.book == nil { _ = model.resume(audio: true) } else { player.play() }
        case .pause: player.pause()
        case .back: player.skip(seconds: -AudioPlayer.skipBackSeconds)
        case .forward: player.skip(seconds: AudioPlayer.skipForwardSeconds)
        case .previousChapter: player.previousChapter()
        case .nextChapter: player.nextChapter()
        case .open(let id):
            guard let item = model.continuing.first(where: { $0.edition.id == id }) else { return }
            if player.book?.edition.id == id { player.play() } else { model.listen(item.work, item.edition, show: false) }
        case .sleep(let minutes?): player.setSleepTimer(minutes: minutes)
        case .sleep(nil): player.setSleepTimer(nil)
        case .sleepAtChapterEnd: player.setSleepTimer(.endOfChapter)
        }
    }

    func session(_ session: WCSession, didReceiveMessage message: [String: Any], replyHandler: @escaping ([String: Any]) -> Void) {
        Task { @MainActor in
            if let command = WatchCommand(message: message) { await carryOut(command) }
            replyHandler(await state().message)
        }
    }

    func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
        Task { @MainActor in follow() }
    }

    func sessionWatchStateDidChange(_ session: WCSession) {
        Task { @MainActor in follow() }
    }

    func sessionDidBecomeInactive(_ session: WCSession) {}

    /// Another watch has been put on.
    func sessionDidDeactivate(_ session: WCSession) { session.activate() }
}
#endif
