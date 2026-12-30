import BooksCore
import SwiftUI
#if os(iOS)
import UIKit
#endif

// The frame around the screens: plain words for the places of the app, over
// the cover of the book in hand. Along the top where there is width for them,
// along the foot of a phone.

extension EnvironmentValues {
    /// There is room for the words at the top, and for a page and a panel.
    @Entry var wideScreen = false
    /// The first screen was drawn 942 wide and 664 high; this is one of those, on this screen.
    @Entry var unit: CGFloat = 1
}

extension AppModel.TabID {
    /// The places named in words. Settings are behind the gear, and downloads in there.
    static let words: [(tab: AppModel.TabID, name: String)] = [(.home, "Home"), (.library, "Library"), (.notes, "Notes"), (.stats, "Stats")]
}

extension View {
    /// What stands at the top of each of the app's main screens.
    @ViewBuilder func screenTop(_ tab: AppModel.TabID, _ title: String, @ViewBuilder more: () -> some View = { EmptyView() }) -> some View {
        #if os(iOS)
        let more = more()
        modifier(InLineWithTitle(rows: tab != .home && tab != .library)).navigationTitle(title)
            .toolbarVisibility(.hidden, for: .navigationBar)
            .safeAreaBar(edge: .top, spacing: 0) { ScreenTop(tab: tab, title: tab == .home ? nil : title, more: more) }
        #else
        let more = more()
        navigationTitle(title).toolbar { ToolbarItem(placement: .primaryAction) { more } }
        #endif
    }
}

#if os(iOS)
/// Rows of a list begin where the screen's name does.
private struct InLineWithTitle: ViewModifier {
    @Environment(\.wideScreen) private var wide
    @Environment(\.unit) private var unit
    let rows: Bool
    func body(content: Content) -> some View {
        content.contentMargins(.horizontal, rows && wide ? 44 * unit : nil, for: .scrollContent)
    }
}

/// The rabbit and the app's name, at the top of the settings.
struct BurrowMark: View {
    let size: CGFloat

    var body: some View {
        HStack(spacing: size * 0.3) {
            if let icon = AppIcon.picture { Image(uiImage: icon).resizable().frame(width: size, height: size) }
            Text("Burrow").font(.big(size * 0.76, relativeTo: .title2)).lineLimit(1).fixedSize()
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Burrow")
    }
}

/// The app's icon, as web/scripts/make-icons.mjs draws it.
enum AppIcon {
    static let picture = Bundle.module.url(forResource: "icon", withExtension: "png", subdirectory: "Pictures").flatMap { UIImage(contentsOfFile: $0.path) }
}

private struct ScreenTop<More: View>: View {
    @Environment(AppModel.self) private var model
    @Environment(AppModel.WindowState.self) private var window
    @Environment(\.wideScreen) private var wide
    @Environment(\.unit) private var unit
    @State private var picking = false
    let tab: AppModel.TabID
    let title: String?
    let more: More

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 0) {
                if wide {
                    ScreenWords(spacing: 30 * unit).font(.plain(max(17, 17 * unit), "SemiBold"))
                } else if let title {
                    name(title, 40)
                }
                Spacer(minLength: 12)
                icons
            }
            .frame(minHeight: 48)
            if wide, let title {
                HStack(alignment: .firstTextBaseline) {
                    name(title, 46 * max(1, unit))
                    Spacer(minLength: 12)
                    more.font(.system(size: 21, weight: .medium)).buttonStyle(.plain).tint(.primary)
                }
                .padding(.top, 14 * unit)
            }
        }
        .padding(.horizontal, wide ? 44 * unit : 16)
        // The words are as far from the top as the cover is from them.
        .padding(.top, wide ? max(4, 41 * unit - 48) : 4)
        .padding(.bottom, wide ? 16 * unit : 8)
        .fileImporter(isPresented: $picking, allowedContentTypes: AppModel.importTypes, allowsMultipleSelection: true) { result in
            if case .success(let urls) = result { model.importFiles(urls) }
        }
    }

    private func name(_ title: String, _ size: CGFloat) -> some View {
        BigName(title, size: size).lineLimit(1).minimumScaleFactor(0.5)
    }

    private var icons: some View {
        HStack(spacing: wide ? 10 : 2) {
            if !wide { more.tint(.primary) }
            Button {
                window.libraryPath = []
                window.tab = .library
                window.searching = true
            } label: { icon("magnifyingglass") }
                .accessibilityLabel("Search")
            Button {
                if model.imports.isEmpty { picking = true } else { model.showImports = true }
            } label: {
                if model.isImporting { ProgressView().frame(width: 42, height: 44) } else { icon("plus") }
            }
            .accessibilityLabel(model.isImporting ? "Adding books" : "Add books")
            Button { window.tab = .settings } label: { icon(tab == .settings ? "gearshape.fill" : "gearshape") }
                .accessibilityLabel("Settings")
                .accessibilityAddTraits(tab == .settings ? .isSelected : [])
        }
        .font(.system(size: 21, weight: .medium))
        .buttonStyle(.plain)
        .padding(.trailing, -10)
    }

    private func icon(_ name: String) -> some View {
        Image(systemName: name).frame(width: 42, height: 44).contentShape(.rect)
    }
}

/// Home, Library, Notes, Stats.
private struct ScreenWords: View {
    @Environment(AppModel.WindowState.self) private var window
    /// Nil spreads them evenly over the width.
    var spacing: CGFloat?

    var body: some View {
        HStack(spacing: spacing ?? 0) {
            ForEach(AppModel.TabID.words, id: \.tab) { place in
                let isHere = window.tab == place.tab
                Button { go(place.tab) } label: {
                    Text(place.name)
                        .lineLimit(1).minimumScaleFactor(0.6)
                        .opacity(isHere ? 1 : 0.72)
                        .frame(maxWidth: spacing == nil ? .infinity : nil, minHeight: 48)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .hoverEffect(.highlight)
                .accessibilityAddTraits(isHere ? .isSelected : [])
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Main")
    }

    private func go(_ tab: AppModel.TabID) {
        // Where they already are, back to the start of it.
        if window.tab == tab {
            if tab == .home { window.homePath = [] }
            if tab == .library { window.libraryPath = [] }
        }
        window.tab = tab
    }
}

#if DEBUG
public enum ShellDebug {
    static let swiped = Notification.Name("ShellDebug.swiped")
    /// Goes to the next screen as a finger would.
    @MainActor public static func swipe(_ way: Int) { NotificationCenter.default.post(name: swiped, object: way) }
}
#endif

/// The app's screens, one over the other: each stays as it was left.
struct Shell: View {
    @Environment(AppModel.self) private var model
    @Environment(AppModel.WindowState.self) private var window
    @AppStorage(LookSetting.key) private var fromTheBook = true
    @State private var visited: Set<AppModel.TabID> = []
    @State private var wide = UIDevice.current.userInterfaceIdiom != .phone
    @State private var typing = false
    @State private var footRoom: CGFloat = 0
    @State private var unit: CGFloat = 1
    @State private var width: CGFloat = 0
    /// How far a finger has moved the screen aside, and the one that comes in next to it.
    @State private var aside: CGFloat = 0
    @State private var beside: AppModel.TabID?
    @State private var swipes = 0
    @Environment(\.accessibilityReduceMotion) private var calm

    var body: some View {
        ZStack {
            ForEach(AppModel.TabID.allCases, id: \.self) { tab in
                let isHere = window.tab == tab
                if isHere || tab == beside || visited.contains(tab) {
                    screen(tab)
                        .offset(x: isHere ? aside : tab == beside ? aside + side(of: tab) * width : 0)
                        .opacity(isHere || tab == beside ? 1 : 0)
                        .allowsHitTesting(isHere)
                        .accessibilityHidden(!isHere)
                        .zIndex(isHere ? 1 : 0)
                }
            }
        }
        .background { SideSwipe(leads: { neighbour($0) != nil }, moved: follow, ended: settle) }
        .environment(\.footRoom, typing ? 0 : footRoom)
        .overlay(alignment: .bottom) {
            if !typing { foot.onGeometryChange(for: CGFloat.self) { $0.size.height } action: { footRoom = $0 } }
        }
        .environment(\.wideScreen, wide)
        .environment(\.unit, unit)
        .onGeometryChange(for: CGSize.self) { room in
            // The whole of the screen, also what is under its edges.
            CGSize(width: room.size.width, height: room.size.height + room.safeAreaInsets.top + room.safeAreaInsets.bottom)
        } action: { room in
            wide = room.width >= 700
            width = room.width
            let drawn = room.width > room.height ? CGSize(width: 942, height: 664) : CGSize(width: 760, height: 1060)
            unit = wide ? min(1.75, max(0.92, min(room.width / drawn.width, room.height / drawn.height))) : 1
        }
        .onChange(of: window.tab, initial: true) { _, tab in visited.insert(tab) }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in typing = true }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in typing = false }
        #if DEBUG
        .onChange(of: model.debugShowStats) { _, wanted in window.tab = wanted ? .stats : .settings }
        .onReceive(NotificationCenter.default.publisher(for: ShellDebug.swiped)) { note in
            guard let way = note.object as? Int, neighbour(way) != nil else { return }
            follow(CGFloat(-way) * width * 0.4)
            settle(way)
        }
        #endif
    }

    // MARK: From one screen to the next with a swipe

    private static let order = AppModel.TabID.words.map(\.tab)

    /// The screen next to this one in the row of words. None from a book's page, where a swipe leads back.
    private func neighbour(_ way: Int) -> AppModel.TabID? {
        guard let here = Self.order.firstIndex(of: window.tab), !typing, Self.order.indices.contains(here + way) else { return nil }
        if window.tab == .home, !window.homePath.isEmpty { return nil }
        if window.tab == .library, !window.libraryPath.isEmpty { return nil }
        return Self.order[here + way]
    }

    /// 1 when a screen is to the right of the one shown, -1 to the left.
    private func side(of tab: AppModel.TabID) -> CGFloat {
        guard let here = Self.order.firstIndex(of: window.tab), let there = Self.order.firstIndex(of: tab) else { return 0 }
        return there > here ? 1 : there < here ? -1 : 0
    }

    private func follow(_ across: CGFloat) {
        let next = neighbour(across < 0 ? 1 : -1)
        if beside != next { swipes += 1; beside = next }
        // At either end there is nothing to bring in.
        aside = next == nil || calm ? 0 : across
    }

    private func settle(_ way: Int) {
        let next = way == 0 ? nil : neighbour(way)
        swipes += 1
        let this = swipes
        withAnimation(calm ? nil : .snappy(duration: 0.32)) {
            if let next {
                beside = window.tab
                window.tab = next
            }
            aside = 0
        } completion: {
            if swipes == this { beside = nil }
        }
    }

    @ViewBuilder private func screen(_ tab: AppModel.TabID) -> some View {
        @Bindable var window = window
        switch tab {
        case .home: NavigationStack(path: $window.homePath) { HomeView() }
        case .library: NavigationStack(path: $window.libraryPath) { LibraryView() }
        case .notes: NavigationStack { AllNotesView() }
        case .stats: NavigationStack { StatsView() }
        case .downloads: NavigationStack { DownloadsView() }
        case .settings: NavigationStack { SettingsView() }
        }
    }

    /// What is playing, and on a phone the words.
    @ViewBuilder private var foot: some View {
        let ground = Color(hex: model.colours(of: model.bookInHand).ground)
        VStack(spacing: 4) {
            if model.player.book != nil {
                MiniPlayer()
                    .padding(.vertical, 9).padding(.horizontal, 4)
                    .modifier(OnAccent())
                    .background(Color.accentColor, in: .rect(cornerRadius: 20, style: .continuous))
                    .shadow(color: .black.opacity(0.3), radius: 14, y: 6)
                    .padding(.horizontal, 16).padding(.bottom, wide ? 10 : 0)
            }
            if !wide { ScreenWords().font(.headline).padding(.horizontal, 10) }
        }
        .frame(maxWidth: .infinity)
        .background {
            if !wide {
                if fromTheBook {
                    LinearGradient(stops: [.init(color: ground.opacity(0), location: 0), .init(color: ground.opacity(0.98), location: 0.28), .init(color: ground, location: 0.4)],
                                   startPoint: .top, endPoint: .bottom)
                        .padding(.top, -26).ignoresSafeArea(edges: .bottom).allowsHitTesting(false)
                } else {
                    Rectangle().fill(.bar).ignoresSafeArea(edges: .bottom)
                }
            }
        }
    }
}
#endif
