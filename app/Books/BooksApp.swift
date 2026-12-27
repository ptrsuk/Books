import BooksCore
import BooksUI
import SwiftUI

@main
struct BooksApp: App {
    #if os(iOS)
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    #endif
    @State private var model = SharedModel.instance

    var body: some Scene {
        // One window to begin with; more can be opened beside it (iPad, Mac),
        // each on its own book. A window opened for a work starts on its page.
        WindowGroup(for: String.self) { $workID in
            RootView(opening: workID)
                .environment(model)
                #if DEBUG
                .task { if SelfTest.isActive { await SelfTest.run(model) } }
                #endif
        }
        .commands { BooksCommands(model: model) }
    }
}

@MainActor
enum SharedModel {
    static let instance: AppModel = {
        #if DEBUG
        if SelfTest.isActive { return SelfTest.makeModel() }
        #endif
        let model = AppModel()
        return model
    }()
}

#if os(iOS)
final class AppDelegate: NSObject, UIApplicationDelegate {
    #if !targetEnvironment(macCatalyst)
    /// Also when it is the watch that woke the app.
    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        WatchLink.shared.start()
        return true
    }
    #endif

    /// iOS relaunches the app in the background when downloads finish while
    /// it was not running.
    func application(_ application: UIApplication, handleEventsForBackgroundURLSession identifier: String,
                     completionHandler: @escaping () -> Void) {
        SharedModel.instance.bootstrap()
        if let downloads = SharedModel.instance.downloads {
            downloads.setBackgroundCompletion(completionHandler)
        } else {
            completionHandler()
        }
    }
}
#endif
