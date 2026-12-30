import BooksCore
import SwiftUI

// What makes one screen lead to the next: the parts of the app slide past
// under a heading that stays, and a book opens out of its own cover.

/// How far the screens have moved aside for the next one. Only what a screen
/// holds goes along: the words at the top and the cover behind stay.
@MainActor @Observable
final class Slide {
    typealias Tab = AppModel.TabID
    /// How far what is shown has moved, and the screen that comes in next to it.
    private(set) var aside: CGFloat = 0
    private(set) var beside: Tab?
    @ObservationIgnored var width: CGFloat = 0
    /// Nothing moves for whoever asked for that.
    @ObservationIgnored var calm = false
    @ObservationIgnored private var moves = 0

    static let order = AppModel.TabID.words.map(\.tab)
    private static let row = order + [.downloads, .settings]

    private func side(of tab: Tab, from here: Tab) -> CGFloat {
        (Self.row.firstIndex(of: tab) ?? 0) > (Self.row.firstIndex(of: here) ?? 0) ? 1 : -1
    }

    /// Where a screen's contents are.
    func offset(of tab: Tab, here: Tab) -> CGFloat {
        if tab == here { return aside }
        return tab == beside ? aside + side(of: tab, from: here) * width : 0
    }

    /// How much of the screen is this one's, from 0 to 1.
    func share(of tab: Tab, here: Tab) -> Double {
        let gone = width > 0 ? Double(min(1, abs(aside) / width)) : 0
        return tab == here ? 1 - gone : tab == beside ? gone : 0
    }

    /// A finger moves the screen, with this one coming in.
    func follow(_ across: CGFloat, to next: Tab?) {
        if beside != next { moves += 1; beside = next }
        // At either end there is nothing to bring in.
        aside = next == nil || calm ? 0 : across
    }

    /// The finger has let go: on to the next, or back.
    func settle(to next: Tab?, in window: AppModel.WindowState) {
        moves += 1
        let this = moves
        withAnimation(calm ? nil : .snappy(duration: 0.34)) {
            if let next, next != window.tab {
                beside = window.tab
                window.tab = next
            }
            aside = 0
        }
        Task {
            try? await Task.sleep(for: .milliseconds(650))
            if moves == this { beside = nil }
        }
    }

    /// A word was tapped: the same way there as with a finger.
    func go(to tab: Tab, in window: AppModel.WindowState) {
        guard tab != window.tab, !calm, width > 0 else { return window.tab = tab }
        moves += 1
        let this = moves
        aside = 0
        beside = tab
        Task {
            // It has to stand next to this one before it can come in.
            try? await Task.sleep(for: .milliseconds(30))
            if moves == this { settle(to: tab, in: window) }
        }
    }
}

extension AppModel.WindowState {
    /// The pages open over one of the screens.
    func path(of tab: AppModel.TabID) -> [String] {
        switch tab {
        case .home: homePath
        case .library: libraryPath
        case .downloads: downloadsPath
        default: []
        }
    }

    /// Opens the page of a book or a series out of the cover that was tapped.
    func show(_ id: String, from spot: String) {
        guard path(of: tab).last != id else { return }
        spots[id] = spot
        switch tab {
        case .home: homePath.append(id)
        case .downloads: downloadsPath.append(id)
        default: libraryPath.append(id)
        }
    }

    /// The cover of this book that is in sight, for the reader to open out of.
    func coverInSight(of id: String) -> String {
        let spot = path(of: tab).last == id ? "page" : tab == .home ? "hero" : "bar"
        return "\(spot)/\(id)"
    }
}

extension EnvironmentValues {
    /// Joins a cover to what opens out of it.
    @Entry var covers: Namespace.ID?
    /// Where on the screen a cover stands: the same book may be there twice.
    @Entry var spot: String?
}

/// A cover, or a row, that opens the page of its book.
struct BookLink<Look: View>: View {
    @Environment(AppModel.WindowState.self) private var window
    let id: String
    let spot: String
    @ViewBuilder let look: Look

    var body: some View {
        Button { window.show(id, from: spot) } label: { look.environment(\.spot, spot) }.buttonStyle(.plain)
    }
}

/// What a page opens out of.
struct ZoomSource: ViewModifier {
    @Environment(\.covers) private var covers
    @Environment(\.spot) private var spot
    let id: String
    var corner: CGFloat = 6

    func body(content: Content) -> some View {
        #if os(iOS)
        if let covers, let spot {
            content.matchedTransitionSource(id: "\(spot)/\(id)", in: covers) { $0.clipShape(.rect(cornerRadius: corner)) }
        } else {
            content
        }
        #else
        content
        #endif
    }
}

private struct OpensOutOfCover: ViewModifier {
    @Environment(AppModel.WindowState.self) private var window
    @Environment(\.covers) private var covers
    let id: String

    func body(content: Content) -> some View {
        #if os(iOS)
        // What was not opened from a cover, but by a link, comes in as any page.
        if let covers, let spot = window.spots[id] {
            content.navigationTransition(.zoom(sourceID: "\(spot)/\(id)", in: covers))
        } else {
            content
        }
        #else
        content
        #endif
    }
}

extension View {
    func zoomSource(_ id: String, corner: CGFloat = 6) -> some View { modifier(ZoomSource(id: id, corner: corner)) }
    func opensOutOfCover(_ id: String) -> some View { modifier(OpensOutOfCover(id: id)) }
}
