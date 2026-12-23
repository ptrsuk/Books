import BooksCore
import PhotosUI
import SwiftUI
#if canImport(UIKit)
import UIKit
#endif

/// Getting a chosen picture into a form the server takes.
enum CoverPicture {
    /// JPEG, PNG, WebP and GIF go as they are; anything else (a HEIC photo,
    /// say) is redrawn as JPEG. Large pictures are scaled down first.
    static func prepared(_ data: Data) -> (data: Data, type: String)? {
        let head = [UInt8](data.prefix(12))
        if data.count < 8_000_000 {
            if head.starts(with: [0xFF, 0xD8]) { return (data, "image/jpeg") }
            if head.starts(with: [0x89, 0x50, 0x4E, 0x47]) { return (data, "image/png") }
            if head.starts(with: [0x47, 0x49, 0x46]) { return (data, "image/gif") }
            if head.count == 12, head[0...3] == [0x52, 0x49, 0x46, 0x46], head[8...11] == [0x57, 0x45, 0x42, 0x50] { return (data, "image/webp") }
        }
        #if canImport(UIKit)
        guard let image = UIImage(data: data) else { return nil }
        let longest = max(image.size.width, image.size.height)
        let scale = min(1, 2000 / max(longest, 1))
        let size = CGSize(width: image.size.width * scale, height: image.size.height * scale)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let redrawn = UIGraphicsImageRenderer(size: size, format: format).image { _ in
            image.draw(in: CGRect(origin: .zero, size: size))
        }
        return redrawn.jpegData(compressionQuality: 0.9).map { ($0, "image/jpeg") }
        #else
        return nil
        #endif
    }
}

extension AppModel {
    /// Only the server's administrators may correct details or regroup books.
    public var canEditLibrary: Bool { session?.user.isAdmin == true }

    /// Sends a correction; returns what went wrong, or nil.
    func saveDetails(of work: Work, _ patch: WorkPatch) async -> String? {
        guard let api else { return "You are signed out." }
        guard !patch.isEmpty else { return nil }
        do {
            _ = try await api.updateWork(id: work.id, patch)
            await refreshLibrary()
            return nil
        } catch {
            return Self.editMessage(for: error)
        }
    }

    /// Puts every edition of `work` under `other`, so the two show as one book.
    func combine(_ work: Work, into other: Work) async -> String? {
        guard let api else { return "You are signed out." }
        do {
            _ = try await api.mergeWorks(into: other.id, [work.id])
            covers?.forget(workID: other.id)
            await refreshLibrary()
            return nil
        } catch {
            await refreshLibrary()
            return Self.editMessage(for: error)
        }
    }

    /// Sets the cover to a picture the person chose, or with nil goes back
    /// to the one in the book's files.
    func setCover(of work: Work, to picture: Data?) async -> String? {
        guard let api else { return "You are signed out." }
        do {
            if let picture {
                guard let ready = CoverPicture.prepared(picture) else { return "That file is not a picture the app can read." }
                _ = try await api.setCover(workID: work.id, image: ready.data, contentType: ready.type)
            } else {
                _ = try await api.removeCover(workID: work.id)
            }
            covers?.forget(workID: work.id)
            await refreshLibrary()
            return nil
        } catch {
            return Self.editMessage(for: error)
        }
    }

    /// Gives one edition a book of its own.
    func separate(_ edition: Edition) async -> String? {
        guard let api else { return "You are signed out." }
        do {
            _ = try await api.moveEdition(id: edition.id, toWork: nil)
            await refreshLibrary()
            return nil
        } catch {
            return Self.editMessage(for: error)
        }
    }

    /// Whether this person may take books out of the library: an
    /// administrator, on a server that lets its library be changed.
    func canRemoveFromLibrary() async -> Bool {
        guard canEditLibrary, let api else { return false }
        return (try? await api.info())?.uploads == true
    }

    /// Takes one edition out of the library. The server moves its file to
    /// a removed folder; this device drops its own copy.
    func removeFromLibrary(_ edition: Edition) async -> String? {
        guard let api else { return "You are signed out." }
        do {
            try await api.removeEdition(id: edition.id)
            removeDownload(edition)
            await refreshLibrary()
            return nil
        } catch let error as APIError {
            if case .server(403, _, _) = error { return error.errorDescription }
            return Self.editMessage(for: error)
        } catch {
            return Self.editMessage(for: error)
        }
    }

    static func editMessage(for error: Error) -> String {
        guard let error = error as? APIError else { return error.localizedDescription }
        switch error {
        case .server(403, _, _): return "Only an administrator of the server can change this."
        case .server(404, _, _), .server(405, _, _): return "The server does not know how to do this. It may need updating."
        case .server(413, _, _): return "That picture is too large for the server."
        default: return error.errorDescription ?? "Something went wrong."
        }
    }
}

/// Correcting a book's title, author, series and description.
struct EditDetailsSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let work: Work

    @State private var title = ""
    @State private var authors = ""
    @State private var series = ""
    @State private var number = ""
    @State private var description = ""
    @State private var saving = false
    @State private var problem: String?
    @State private var photo: PhotosPickerItem?
    @State private var pickingCover = false

    private var patch: WorkPatch {
        WorkPatch.changes(from: work, title: title, authors: authors, series: series,
                          seriesIndex: number, description: description)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    HStack(spacing: 16) {
                        CoverView(work: model.work(id: work.id) ?? work).frame(width: 64, height: 96)
                        VStack(alignment: .leading, spacing: 10) {
                            PhotosPicker("Choose from Photos", selection: $photo, matching: .images)
                            Button("Choose a file") { pickingCover = true }
                            Button("Use the book's own cover") { sendCover(nil) }
                        }
                        .buttonStyle(.borderless)
                    }
                } header: {
                    Text("Cover")
                } footer: {
                    Text("A new cover is saved straight away.")
                }
                Section("Title") {
                    TextField("Title", text: $title, axis: .vertical)
                }
                Section {
                    TextField("Author", text: $authors, axis: .vertical)
                    #if os(iOS)
                        .textInputAutocapitalization(.words)
                    #endif
                } header: {
                    Text("Author")
                } footer: {
                    Text("Separate several authors with commas.")
                }
                Section("Series") {
                    TextField("Series name", text: $series)
                    TextField("Number in the series", text: $number)
                    #if os(iOS)
                        .keyboardType(.decimalPad)
                    #endif
                }
                Section("Description") {
                    TextEditor(text: $description).frame(minHeight: 140)
                        .accessibilityLabel("Description")
                }
                if work.locked == true {
                    Section {
                        Button("Use the file's own details again") {
                            send(WorkPatch(locked: false))
                        }
                    } footer: {
                        Text("These details were corrected by hand. This lets the server read them from the file again the next time it rescans everything.")
                    }
                }
                if let problem {
                    Section { Label(problem, systemImage: "exclamationmark.triangle").foregroundStyle(.orange) }
                }
            }
            .navigationTitle("Edit details")
            .inlineTitle()
            .disabled(saving)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if saving {
                        ProgressView()
                    } else {
                        Button("Save") { send(patch) }
                            .disabled(patch.isEmpty || title.trimmingCharacters(in: .whitespaces).isEmpty)
                    }
                }
            }
            .onChange(of: photo) { _, item in
                guard let item else { return }
                Task {
                    let data = try? await item.loadTransferable(type: Data.self)
                    photo = nil
                    if let data { sendCover(data) } else { problem = "Couldn't read that photo." }
                }
            }
            .fileImporter(isPresented: $pickingCover, allowedContentTypes: [.image]) { result in
                guard case .success(let url) = result else { return }
                let scoped = url.startAccessingSecurityScopedResource()
                defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                if let data = try? Data(contentsOf: url) { sendCover(data) } else { problem = "Couldn't read that file." }
            }
            .onAppear {
                title = work.title
                authors = work.authors.joined(separator: ", ")
                series = work.series ?? ""
                number = work.seriesIndex.map { $0.rounded() == $0 ? String(Int($0)) : String($0) } ?? ""
                description = work.description ?? ""
            }
        }
    }

    private func sendCover(_ picture: Data?) {
        saving = true
        problem = nil
        Task {
            problem = await model.setCover(of: work, to: picture)
            saving = false
        }
    }

    private func send(_ patch: WorkPatch) {
        saving = true
        problem = nil
        Task {
            problem = await model.saveDetails(of: work, patch)
            saving = false
            if problem == nil { dismiss() }
        }
    }
}

/// Choosing the book that this one is really another form of.
struct CombineSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let work: Work
    /// Called once the book has become part of another.
    var onCombined: () -> Void = {}

    @State private var search = ""
    @State private var chosen: Work?
    @State private var working = false
    @State private var problem: String?

    private var others: [Work] {
        let words = search.lowercased().split(separator: " ")
        return model.snapshot.works.filter { other in
            guard other.id != work.id else { return false }
            let text = (other.title + " " + other.authorLine).lowercased()
            return words.allSatisfy { text.contains($0) }
        }
    }

    var body: some View {
        NavigationStack {
            List {
                if let problem {
                    Label(problem, systemImage: "exclamationmark.triangle").foregroundStyle(.orange)
                }
                Section {
                    ForEach(others) { other in
                        Button { chosen = other } label: {
                            HStack(spacing: 12) {
                                CoverView(work: other, tiny: true).frame(width: 36, height: 54)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(other.title).foregroundStyle(.primary).lineLimit(2)
                                    Text(other.authorLine).font(.footnote).foregroundStyle(.secondary).lineLimit(1)
                                }
                            }
                        }
                        .buttonStyle(.plain)
                    }
                } footer: {
                    Text("Use this when the same book shows up twice, for example its ebook and its audiobook as two separate books.")
                }
            }
            .searchable(text: $search, prompt: "Title or author")
            .navigationTitle("Combine with")
            .inlineTitle()
            .disabled(working)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            }
            .confirmationDialog("Combine these two?", isPresented: Binding(get: { chosen != nil }, set: { if !$0 { chosen = nil } }),
                                titleVisibility: .visible, presenting: chosen) { other in
                Button("Combine") {
                    working = true
                    Task {
                        problem = await model.combine(work, into: other)
                        working = false
                        if problem == nil {
                            dismiss()
                            onCombined()
                        }
                    }
                }
                Button("Cancel", role: .cancel) {}
            } message: { other in
                Text("“\(work.title)” will become part of “\(other.title)” and take its title and details. You can separate them again later.")
            }
        }
    }
}
