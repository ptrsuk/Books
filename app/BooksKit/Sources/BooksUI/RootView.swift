import BooksCore
import SwiftUI

/// The whole app: sign-in until there is a session, then the library.
public struct RootView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.scenePhase) private var scenePhase
    @State private var window: AppModel.WindowState?
    /// A work to show when this window was opened for one.
    private let opening: String?

    public init(opening: String? = nil) {
        self.opening = opening
    }

    public var body: some View {
        Group {
            switch model.phase {
            case .starting:
                ProgressView()
            case .signedOut:
                ConnectView()
            case .signedIn:
                if let window { MainView().environment(window) } else { ProgressView() }
            case .broken(let message):
                ContentUnavailableView("Something went wrong", systemImage: "exclamationmark.triangle", description: Text(message))
            }
        }
        .font(.body)
        .task {
            if window == nil {
                let made = model.makeWindow()
                if let opening { made.libraryPath = [opening] }
                window = made
            }
            model.bootstrap()
        }
        .onDisappear { if let window { model.release(window) } }
        .onOpenURL { url in
            if let window { model.focus(window) }
            model.open(url: url)
        }
        .onChange(of: scenePhase) { _, phase in
            switch phase {
            case .active:
                if let window { model.focus(window) }
                model.refresh()
                model.setInSight(true)
                ExpiryReminder.renew()
            case .background:
                model.flush()
                model.setInSight(false)
            default: break
            }
        }
        .sheet(isPresented: Binding(get: { model.showImports && (window == nil || model.window === window) },
                                    set: { model.showImports = $0 })) {
            ImportsSheet().environment(model)
        }
        // One message, shown by the window it concerns.
        .alert("Burrow", isPresented: Binding(get: { model.alertMessage != nil && (window == nil || model.window === window) },
                                             set: { if !$0 { model.alertMessage = nil } })) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(model.alertMessage ?? "")
        }
    }
}

struct MainView: View {
    @Environment(AppModel.self) private var model
    @Environment(AppModel.WindowState.self) private var window
    @Environment(\.colorScheme) private var colorScheme
    @Namespace private var covers

    var body: some View {
        @Bindable var window = window
        tabs
            .bookTone(model.bookInHand)
            .environment(\.deviceIsDark, colorScheme == .dark)
            .environment(\.covers, covers)
            .overlay(alignment: .bottom) {
                NoticeBar().padding(.bottom, 130).animation(.easeInOut(duration: 0.2), value: model.notice)
            }
            .sheet(isPresented: $window.showPlayer, onDismiss: { model.playerClosed(in: window) }) {
                PlayerView().environment(model).environment(window)
                    .presentationSizing(.page)
                    #if os(iOS)
                    .navigationTransition(.zoom(sourceID: "player", in: covers))
                    #endif
                    .onAppear { window.playerIsUp = true }
            }
            #if os(iOS)
            .fullScreenCover(item: $window.reading, onDismiss: { model.readerClosed(in: window) }) { reading in
                ReaderScreen(reading: reading).environment(model).environment(window)
                    .navigationTransition(.zoom(sourceID: window.coverInSight(of: reading.work.id), in: covers))
                    // A finger in the book turns its pages, and never puts it away.
                    .interactiveDismissDisabled()
            }
            #else
            .sheet(item: $window.reading) { _ in
                ContentUnavailableView("Reading on the Mac is coming", systemImage: "book",
                                       description: Text("For now, books open on iPhone and iPad."))
                    .frame(minWidth: 400, minHeight: 300)
                    .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close") { window.reading = nil } } }
            }
            #endif
    }

    @ViewBuilder private var tabs: some View {
        #if os(iOS)
        Shell()
        #else
        @Bindable var window = window
        TabView(selection: $window.tab) {
            Tab("Home", systemImage: "book", value: AppModel.TabID.home) {
                NavigationStack(path: $window.homePath) { HomeView() }
            }
            Tab("Library", systemImage: "books.vertical", value: AppModel.TabID.library) {
                NavigationStack(path: $window.libraryPath) { LibraryView() }
            }
            Tab("Stats", systemImage: "chart.bar", value: AppModel.TabID.stats) {
                NavigationStack { StatsView() }
            }
            Tab("Downloads", systemImage: "arrow.down.circle", value: AppModel.TabID.downloads) {
                NavigationStack { DownloadsView() }
            }
            Tab("Settings", systemImage: "gearshape", value: AppModel.TabID.settings) {
                NavigationStack { SettingsView() }
            }
        }
        .safeAreaInset(edge: .bottom) {
            if model.player.book != nil {
                MiniPlayer().padding(8).glassEffect(in: .rect(cornerRadius: 14)).padding(8)
            }
        }
        #endif
    }
}
