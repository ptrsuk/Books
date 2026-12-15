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
        WindowGroup {
            RootView()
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
        ContinuePublisher.attach(to: model)
        return model
    }()
}

#if os(iOS)
final class AppDelegate: NSObject, UIApplicationDelegate {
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
