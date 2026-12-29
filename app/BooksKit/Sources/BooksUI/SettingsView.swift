import BooksCore
import SwiftUI

struct SettingsView: View {
    @Environment(AppModel.self) private var model
    @State private var confirmSignOut = false
    @State private var confirmRemoveDownloads = false
    @State private var deviceToRemove: Device?
    @State private var showStats = false
    @AppStorage(LookSetting.key) private var fromTheBook = true

    private static func icon(_ platform: String?) -> String {
        switch platform?.lowercased() ?? "" {
        case let p where p.contains("ipad"): return "ipad"
        case let p where p.contains("iphone") || p == "ios": return "iphone"
        case let p where p.contains("mac"): return "laptopcomputer"
        case let p where p.contains("web"): return "globe"
        default: return "desktopcomputer"
        }
    }

    var body: some View {
        BookForm {
            if let session = model.session {
                Section("Account") {
                    LabeledContent("Signed in as", value: session.user.shownName)
                    LabeledContent("Server", value: session.serverURL.absoluteString)
                }
            }
            Section {
                Button {
                    showStats = true
                } label: {
                    HStack {
                        Label("Reading stats", systemImage: "chart.bar")
                        Spacer()
                        Image(systemName: "chevron.forward").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
                            .accessibilityHidden(true)
                    }
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                #if os(iOS)
                NavigationLink {
                    ReadingSettingsView()
                } label: {
                    Label("Reading", systemImage: "textformat.size")
                }
                NavigationLink {
                    AllNotesView()
                } label: {
                    Label("Highlights and notes", systemImage: "highlighter")
                }
                #endif
                if model.canEditLibrary {
                    NavigationLink {
                        AiSettingsView()
                    } label: {
                        Label("AI", systemImage: "sparkles")
                    }
                }
            }
            Section {
                Toggle("Colours from the book", isOn: $fromTheBook)
            } footer: {
                Text(fromTheBook ? "The app takes its colours from the cover of the book you are in."
                    : "The app is plain, and light or dark like your device.")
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
            if let devices = model.devices, devices.count > 1 || devices.first?.current == false {
                Section {
                    ForEach(devices) { device in
                        HStack {
                            Image(systemName: Self.icon(device.platform)).frame(width: 28).foregroundStyle(.secondary)
                                .accessibilityHidden(true)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(device.name?.isEmpty == false ? device.name! : "Unnamed device")
                                Group {
                                    if device.current {
                                        Text("This device")
                                    } else if let seen = device.lastSeenAt, seen > 0 {
                                        Text("Last used \(Date(millis: seen), format: .relative(presentation: .named))")
                                    } else {
                                        Text("Not used yet")
                                    }
                                }
                                .font(.footnote).foregroundStyle(.secondary)
                            }
                            Spacer()
                            if !device.current {
                                Button("Sign out") { deviceToRemove = device }
                                    .buttonStyle(.borderless)
                                    .accessibilityLabel("Sign out \(device.name ?? "device")")
                            }
                        }
                        .accessibilityElement(children: .combine)
                    }
                } header: {
                    Text("Devices")
                } footer: {
                    Text("Signing a device out leaves its downloads on it. It has to sign in again to sync.")
                }
            }
            Section("Storage") {
                LabeledContent("Downloads", value: model.downloadedBytes.byteText)
                LabeledContent("Titles in library", value: "\(model.snapshot.works.count)")
                if !model.snapshot.downloads.isEmpty {
                    Button("Remove all downloads", role: .destructive) { confirmRemoveDownloads = true }
                }
            }
            ExpirySection()
            Section {
                Button("Sign out", role: .destructive) { confirmSignOut = true }
            } footer: {
                Text("Earmark \(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "dev")")
            }
        }
        .formStyle(.grouped)
        .navigationTitle("Settings")
        .bookLook(model.bookInHand, faint: true)
        .navigationDestination(isPresented: $showStats) { StatsView() }
        .task { await model.loadDevices() }
        #if DEBUG
        .onChange(of: model.debugShowStats, initial: true) { _, wanted in showStats = wanted }
        #endif
        .confirmationDialog("Sign out \(deviceToRemove?.name ?? "this device")?",
                            isPresented: Binding(get: { deviceToRemove != nil }, set: { if !$0 { deviceToRemove = nil } }),
                            titleVisibility: .visible) {
            Button("Sign out", role: .destructive) {
                if let device = deviceToRemove { Task { await model.signOutDevice(device) } }
            }
        }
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
