import SwiftUI
import WatchConnectivity
import WatchKit

/// Earmark on the wrist: a remote for the audiobook on the phone.
@main
struct WatchApp: App {
    @State private var phone = Phone()

    var body: some Scene {
        WindowGroup { WatchScreen().environment(phone) }
    }
}

/// The watch's end of the link to the phone.
@Observable
final class Phone: NSObject, WCSessionDelegate {
    private(set) var state: WatchState?
    /// The last thing asked of the phone did not get through.
    private(set) var outOfReach = false

    override init() {
        super.init()
        #if DEBUG
        if ProcessInfo.processInfo.environment["EARMARK_SAMPLE"] != nil {
            state = .sample
            return
        }
        #endif
        WCSession.default.delegate = self
        WCSession.default.activate()
    }

    func ask(_ command: WatchCommand) {
        let session = WCSession.default
        guard session.activationState == .activated else { return }
        session.sendMessage(command.message) { answer in
            DispatchQueue.main.async { self.take(answer) }
        } errorHandler: { _ in
            DispatchQueue.main.async { self.outOfReach = true }
        }
    }

    private func take(_ message: [String: Any]) {
        guard let state = WatchState(message: message) else { return }
        self.state = state
        outOfReach = false
    }

    func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
        let last = session.receivedApplicationContext
        DispatchQueue.main.async {
            if self.state == nil { self.take(last) }
            self.ask(.look)
        }
    }

    func session(_ session: WCSession, didReceiveApplicationContext context: [String: Any]) {
        DispatchQueue.main.async { self.take(context) }
    }
}

#if DEBUG
extension WatchState {
    /// For pictures of the app without a phone.
    static let sample = WatchState(
        signedIn: true,
        playing: .init(title: "The Night Bus", chapter: "3. The Long Road", isPlaying: true, rate: 1,
                       positionMs: 400_000, startMs: 0, endMs: 1_000_000, at: Date()),
        going: [.init(id: "a", title: "The Night Bus", author: "A. Writer", percent: 42),
                .init(id: "b", title: "Last Stop", author: "A. Writer", percent: 7)])
}
#endif
