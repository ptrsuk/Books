import BooksCore
import SwiftUI

struct SettingsView: View {
    @Environment(AppModel.self) private var model
    @State private var confirmSignOut = false

    var body: some View {
        Form {
            if let session = model.session {
                Section("Account") {
                    LabeledContent("Signed in as", value: session.user.shownName)
                    LabeledContent("Server", value: session.serverURL.absoluteString)
                }
            }
            Section {
                LabeledContent("Last synced") {
                    if model.isSyncing {
                        ProgressView().controlSize(.small)
                    } else if model.snapshot.lastSyncAt > 0 {
                        Text(Date(millis: model.snapshot.lastSyncAt), format: .relative(presentation: .named))
                    } else {
                        Text("Never")
                    }
                }
                if let error = model.syncError {
                    Label(error, systemImage: "wifi.slash").foregroundStyle(.secondary)
                }
                Button("Sync now") { model.refresh() }
                    .disabled(model.isSyncing)
            } header: {
                Text("Sync")
            } footer: {
                Text("Your place in each book is saved on this device first and sent to the server whenever it can be reached.")
            }
            Section("Storage") {
                LabeledContent("Downloads", value: model.downloadedBytes.byteText)
                LabeledContent("Titles in library", value: "\(model.snapshot.works.count)")
            }
            Section {
                Button("Sign out", role: .destructive) { confirmSignOut = true }
            } footer: {
                Text("Books \(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "dev")")
            }
        }
        .formStyle(.grouped)
        .navigationTitle("Settings")
        .confirmationDialog("Sign out of this device?", isPresented: $confirmSignOut, titleVisibility: .visible) {
            Button("Sign out and remove downloads", role: .destructive) {
                Task { await model.signOut() }
            }
        } message: {
            Text("Downloaded books are removed from this device. Your library and your place in each book stay on the server.")
        }
    }
}
