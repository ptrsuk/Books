import BooksCore
import SwiftUI

struct SettingsView: View {
    @Environment(AppModel.self) private var model
    @State private var confirmSignOut = false
    @State private var confirmRemoveDownloads = false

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
                if model.snapshot.waiting > 0 {
                    LabeledContent("Waiting to send") {
                        Text(model.snapshot.waiting == 1 ? "1 change" : "\(model.snapshot.waiting) changes")
                    }
                }
                if model.isOffline {
                    Label("This device is offline. Changes are kept here and sent when it is back.", systemImage: "wifi.slash")
                        .foregroundStyle(.secondary)
                } else if let error = model.syncError {
                    Label(error, systemImage: "exclamationmark.icloud").foregroundStyle(.secondary)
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
                if !model.snapshot.downloads.isEmpty {
                    Button("Remove all downloads", role: .destructive) { confirmRemoveDownloads = true }
                }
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
            Text(model.snapshot.waiting > 0
                 ? "\(model.snapshot.waiting == 1 ? "1 change has" : "\(model.snapshot.waiting) changes have") not reached the server yet and would be lost. Downloaded books are removed from this device."
                 : "Downloaded books are removed from this device. Your library and your place in each book stay on the server.")
        }
        .confirmationDialog("Remove every download from this device?", isPresented: $confirmRemoveDownloads, titleVisibility: .visible) {
            Button("Remove \(model.downloadedBytes.byteText)", role: .destructive) { model.removeAllDownloads() }
        } message: {
            Text("The books stay in your library and can be downloaded again. Your place, highlights and notes are kept.")
        }
    }
}
