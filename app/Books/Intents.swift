import AppIntents
import BooksCore
import BooksUI

/// What Siri, Shortcuts and Spotlight can ask the app to do.
struct ContinueListeningIntent: AudioPlaybackIntent {
    static let title: LocalizedStringResource = "Continue Listening"
    static let description = IntentDescription("Carries on with the audiobook you were last listening to.")
    static let openAppWhenRun = false

    @MainActor
    func perform() async throws -> some IntentResult & ProvidesDialog {
        let model = SharedModel.instance
        guard await model.readyForIntents() else {
            return .result(dialog: "Open Earmark and sign in first.")
        }
        guard let item = model.resume(audio: true) else {
            return .result(dialog: "You have no audiobook in progress.")
        }
        return .result(dialog: "Playing \(item.work.title).")
    }
}

struct PauseListeningIntent: AudioPlaybackIntent {
    static let title: LocalizedStringResource = "Pause Audiobook"
    static let description = IntentDescription("Pauses the audiobook that is playing.")
    static let openAppWhenRun = false

    @MainActor
    func perform() async throws -> some IntentResult {
        SharedModel.instance.player.pause()
        return .result()
    }
}

struct ContinueReadingIntent: AppIntent {
    static let title: LocalizedStringResource = "Continue Reading"
    static let description = IntentDescription("Opens the book you were last reading, at your place.")
    static let openAppWhenRun = true

    @MainActor
    func perform() async throws -> some IntentResult & ProvidesDialog {
        let model = SharedModel.instance
        guard await model.readyForIntents() else {
            return .result(dialog: "Open Earmark and sign in first.")
        }
        guard let item = model.resume(audio: false) else {
            return .result(dialog: "You have no book in progress.")
        }
        return .result(dialog: "Opening \(item.work.title).")
    }
}

struct OpenLibraryIntent: AppIntent {
    static let title: LocalizedStringResource = "Open Library"
    static let description = IntentDescription("Opens your library.")
    static let openAppWhenRun = true

    @MainActor
    func perform() async throws -> some IntentResult {
        if let url = URL(string: "books://library") { SharedModel.instance.open(url: url) }
        return .result()
    }
}

struct BooksShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: ContinueListeningIntent(),
                    phrases: ["Continue listening in \(.applicationName)", "Continue my audiobook in \(.applicationName)",
                              "Play my audiobook in \(.applicationName)"],
                    shortTitle: "Continue Listening", systemImageName: "headphones")
        AppShortcut(intent: ContinueReadingIntent(),
                    phrases: ["Continue reading in \(.applicationName)", "Open my book in \(.applicationName)"],
                    shortTitle: "Continue Reading", systemImageName: "book")
        AppShortcut(intent: PauseListeningIntent(),
                    phrases: ["Pause my audiobook in \(.applicationName)"],
                    shortTitle: "Pause Audiobook", systemImageName: "pause")
        AppShortcut(intent: OpenLibraryIntent(),
                    phrases: ["Open my library in \(.applicationName)"],
                    shortTitle: "Open Library", systemImageName: "books.vertical")
    }
}
