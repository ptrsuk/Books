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
            Button("Home") { model.tab = .home }.keyboardShortcut("1", modifiers: .command)
            Button("Library") { model.tab = .library }.keyboardShortcut("2", modifiers: .command)
            #if os(iOS)
            Button("Notes") { model.tab = .notes }.keyboardShortcut("3", modifiers: .command)
            Button("Stats") { model.tab = .stats }.keyboardShortcut("4", modifiers: .command)
            #endif
            Button("Downloads") { model.tab = .downloads }.keyboardShortcut("5", modifiers: .command)
            Button("Settings") { model.tab = .settings }.keyboardShortcut("6", modifiers: .command)
            Button("Search") {
                model.tab = .library
                model.window.searching = true
            }
            .keyboardShortcut("f", modifiers: [.command, .shift])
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
