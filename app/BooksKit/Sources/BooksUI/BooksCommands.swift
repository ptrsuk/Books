import BooksCore
import SwiftUI

/// Menu bar commands and their keyboard shortcuts, for the Mac and for an
/// iPad with a keyboard (hold Command to see them).
public struct BooksCommands: Commands {
    let model: AppModel

    public init(model: AppModel) {
        self.model = model
    }

    public var body: some Commands {
        CommandGroup(after: .sidebar) {
            Button("Library") { model.tab = .library }.keyboardShortcut("1", modifiers: .command)
            Button("Downloads") { model.tab = .downloads }.keyboardShortcut("2", modifiers: .command)
            Button("Settings") { model.tab = .settings }.keyboardShortcut("3", modifiers: .command)
            Divider()
            Button("Refresh Library") { Task { await model.refreshNow() } }.keyboardShortcut("r", modifiers: .command)
        }
        CommandMenu("Playback") {
            let player = model.player
            Button(player.isPlaying ? "Pause" : "Play") { player.togglePlay() }
                .keyboardShortcut("p", modifiers: .command)
                .disabled(player.book == nil)
            Button("Back 15 Seconds") { player.skip(seconds: -AudioPlayer.skipBackSeconds) }
                .keyboardShortcut(.leftArrow, modifiers: [.command, .shift])
                .disabled(player.book == nil)
            Button("Forward 30 Seconds") { player.skip(seconds: AudioPlayer.skipForwardSeconds) }
                .keyboardShortcut(.rightArrow, modifiers: [.command, .shift])
                .disabled(player.book == nil)
            Divider()
            Button("Previous Chapter") { player.previousChapter() }
                .keyboardShortcut(.leftArrow, modifiers: [.command, .option])
                .disabled(player.book == nil)
            Button("Next Chapter") { player.nextChapter() }
                .keyboardShortcut(.rightArrow, modifiers: [.command, .option])
                .disabled(player.book == nil)
            Divider()
            Button("Bookmark This Moment") { model.bookmarkPlayerMoment() }
                .keyboardShortcut("b", modifiers: [.command, .shift])
                .disabled(player.book == nil)
            Button("Show Player") { model.showPlayer = true }
                .keyboardShortcut("l", modifiers: .command)
                .disabled(player.book == nil)
        }
    }
}
