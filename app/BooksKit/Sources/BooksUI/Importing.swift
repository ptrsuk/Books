import BooksCore
import Foundation
import SwiftUI
import UniformTypeIdentifiers

/// One file on its way from this device into the server's library.
public struct ImportItem: Identifiable, Equatable, Sendable {
    public enum State: Equatable, Sendable {
        case waiting
        case sending
        case done
        case failed(String)
    }
    public let id: UUID
    public let name: String
    public var state: State
    /// The device's own copy, removed once the file has been sent.
    let copy: URL?
}

extension AppModel {
    /// The kinds of file the picker offers.
    public static var importTypes: [UTType] {
        var types: [UTType] = [.epub, .pdf, .plainText, .audio, .mpeg4Audio, .mp3]
        for ending in ["cbz", "mobi", "azw", "azw3", "prc", "fb2", "fbz", "m4b", "flac", "opus", "ogg", "oga"] {
            if let type = UTType(filenameExtension: ending) { types.append(type) }
        }
        return types
    }

    public var isImporting: Bool { imports.contains { $0.state == .waiting || $0.state == .sending } }

    /// True for a book or audiobook file handed to the app from outside it.
    public static func isImportableFile(_ url: URL) -> Bool {
        url.isFileURL && BookImport.isImportable(url.lastPathComponent)
    }

    /// Takes files the person picked or sent to the app, and sends them to
    /// the server one at a time. Each file is copied first, because the
    /// permission to read a picked file does not last.
    public func importFiles(_ urls: [URL]) {
        guard phase == .signedIn || phase == .starting else {
            alertMessage = "Sign in to your server first, then add the book again."
            return
        }
        var added: [ImportItem] = []
        for url in urls {
            let name = url.lastPathComponent
            guard BookImport.isImportable(name) else {
                added.append(ImportItem(id: UUID(), name: name, state: .failed("Not a kind of book or audiobook the server takes."), copy: nil))
                continue
            }
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            let folder = FileManager.default.temporaryDirectory
                .appendingPathComponent("Imports", isDirectory: true)
                .appendingPathComponent(UUID().uuidString, isDirectory: true)
            let copy = folder.appendingPathComponent(name)
            do {
                try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                try FileManager.default.copyItem(at: url, to: copy)
                added.append(ImportItem(id: UUID(), name: name, state: .waiting, copy: copy))
                // The system leaves a copy of a shared file in the app's Inbox.
                if url.deletingLastPathComponent().lastPathComponent == "Inbox" {
                    try? FileManager.default.removeItem(at: url)
                }
            } catch {
                added.append(ImportItem(id: UUID(), name: name, state: .failed("Couldn't read the file. \(error.localizedDescription)"), copy: nil))
            }
        }
        guard !added.isEmpty else { return }
        // Still starting: keep the copies until the app knows who is signed in.
        if phase == .starting {
            waitingImports.append(contentsOf: added)
        } else {
            sendCopiedImports(added)
        }
    }

    func sendCopiedImports(_ added: [ImportItem]) {
        let alreadyRunning = isImporting
        imports.removeAll { $0.state == .done }
        imports.append(contentsOf: added)
        showImports = true
        if !alreadyRunning { Task { await sendImports() } }
    }

    public func clearFinishedImports() {
        imports.removeAll { $0.state != .waiting && $0.state != .sending }
    }

    private func setImport(_ id: UUID, _ state: ImportItem.State) {
        guard let index = imports.firstIndex(where: { $0.id == id }) else { return }
        imports[index].state = state
        if state != .waiting, state != .sending, let copy = imports[index].copy {
            try? FileManager.default.removeItem(at: copy.deletingLastPathComponent())
        }
    }

    private func failWaitingImports(_ why: String) {
        for item in imports where item.state == .waiting { setImport(item.id, .failed(why)) }
    }

    private func sendImports() async {
        guard let api else { return }
        // Say plainly why nothing can be added, before sending anything.
        if session?.user.isAdmin == false {
            failWaitingImports("Only an administrator of the server can add books. Ask whoever runs it, or sign in with that account.")
            return
        }
        if let info = try? await api.info(), info.uploads != true {
            failWaitingImports("Your server has adding books turned off. Whoever runs it can turn it on by setting UPLOADS_ENABLED=true and restarting it.")
            return
        }
        var sent = 0
        while let item = imports.first(where: { $0.state == .waiting }), let copy = item.copy {
            setImport(item.id, .sending)
            do {
                _ = try await api.upload(file: copy, to: BookImport.libraryPath(forFileNamed: item.name))
                setImport(item.id, .done)
                sent += 1
            } catch {
                setImport(item.id, .failed(Self.importMessage(for: error)))
            }
        }
        guard sent > 0 else { return }
        // The server scans shortly after an upload; ask now, then look twice.
        try? await api.startScan()
        for wait in [3, 8] as [UInt64] {
            try? await Task.sleep(nanoseconds: wait * 1_000_000_000)
            await refreshNow()
        }
    }

    static func importMessage(for error: Error) -> String {
        guard let error = error as? APIError else { return error.localizedDescription }
        switch error {
        case .server(409, _, _): return "A file with this name is already in your library."
        case .server(413, _, let message): return message.prefix(1).uppercased() + message.dropFirst() + "."
        case .server(403, _, let message) where message.contains("turned off"):
            return "Your server has adding books turned off. Whoever runs it can turn it on by setting UPLOADS_ENABLED=true and restarting it."
        case .server(403, _, _): return "Only an administrator of the server can add books."
        case .server(404, _, _), .server(405, _, _): return "This server is too old to take books from the app. Update it first."
        default: return error.errorDescription ?? "Something went wrong."
        }
    }
}

/// The list of files being added, with how each one fared.
struct ImportsSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List(model.imports) { item in
                HStack(spacing: 12) {
                    icon(item.state).frame(width: 24)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(item.name).font(.body).lineLimit(2)
                        Text(caption(item.state)).font(.footnote).foregroundStyle(.secondary)
                    }
                }
                .accessibilityElement(children: .combine)
            }
            .overlay {
                if model.imports.isEmpty {
                    ContentUnavailableView("Nothing being added", systemImage: "tray",
                                           description: Text("Choose Add books in the library to send files to your server."))
                }
            }
            .navigationTitle("Adding to your library")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
            .onDisappear { if !model.isImporting { model.clearFinishedImports() } }
        }
        .presentationDetents([.medium, .large])
    }

    @ViewBuilder private func icon(_ state: ImportItem.State) -> some View {
        switch state {
        case .waiting: Image(systemName: "clock").foregroundStyle(.secondary)
        case .sending: ProgressView()
        case .done: Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
        case .failed: Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
        }
    }

    private func caption(_ state: ImportItem.State) -> String {
        switch state {
        case .waiting: return "Waiting"
        case .sending: return "Sending to your server"
        case .done: return "Added. It appears in the library once the server has read it."
        case .failed(let why): return why
        }
    }
}
