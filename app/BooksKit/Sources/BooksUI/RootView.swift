import BooksCore
import SwiftUI

/// The whole app: sign-in until there is a session, then the library.
public struct RootView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.scenePhase) private var scenePhase

    public init() {}

    public var body: some View {
        @Bindable var model = model
        Group {
            switch model.phase {
            case .starting:
                ProgressView()
            case .signedOut:
                ConnectView()
            case .signedIn:
                MainView()
            case .broken(let message):
                ContentUnavailableView("Something went wrong", systemImage: "exclamationmark.triangle", description: Text(message))
            }
        }
        .task { model.bootstrap() }
        .onOpenURL { model.open(url: $0) }
        .onChange(of: scenePhase) { _, phase in
            switch phase {
            case .active: model.refresh()
            case .background: model.flush()
            default: break
            }
        }
        .alert("Books", isPresented: Binding(get: { model.alertMessage != nil }, set: { if !$0 { model.alertMessage = nil } })) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(model.alertMessage ?? "")
        }
    }
}

struct MainView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        @Bindable var model = model
        tabs
            .sheet(isPresented: $model.showPlayer) {
                PlayerView().environment(model)
            }
            #if os(iOS)
            .fullScreenCover(item: $model.reading) { reading in
                ReaderScreen(reading: reading).environment(model)
            }
            #else
            .sheet(item: $model.reading) { _ in
                ContentUnavailableView("Reading on the Mac is coming", systemImage: "book",
                                       description: Text("For now, books open on iPhone and iPad."))
                    .frame(minWidth: 400, minHeight: 300)
                    .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close") { model.reading = nil } } }
            }
            #endif
    }

    @ViewBuilder private var tabs: some View {
        @Bindable var model = model
        let tabView = TabView(selection: $model.tab) {
            Tab("Library", systemImage: "books.vertical", value: AppModel.TabID.library) {
                NavigationStack(path: $model.libraryPath) { LibraryView() }
            }
            Tab("Downloads", systemImage: "arrow.down.circle", value: AppModel.TabID.downloads) {
                NavigationStack { DownloadsView() }
            }
            Tab("Settings", systemImage: "gearshape", value: AppModel.TabID.settings) {
                NavigationStack { SettingsView() }
            }
        }
        #if os(iOS)
        // A tab bar on iPhone; on iPad and the Mac the same tabs become a sidebar.
        let styled = tabView.tabViewStyle(.sidebarAdaptable).tabBarMinimizeBehavior(.onScrollDown)
        if model.player.book != nil {
            styled.tabViewBottomAccessory { MiniPlayer().environment(model) }
        } else {
            styled
        }
        #else
        tabView.safeAreaInset(edge: .bottom) {
            if model.player.book != nil {
                MiniPlayer().padding(8).glassEffect(in: .rect(cornerRadius: 14)).padding(8)
            }
        }
        #endif
    }
}
