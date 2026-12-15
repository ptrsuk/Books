import BooksCore
import SwiftUI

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
            for edition in work.editions {
                _ = try await api.moveEdition(id: edition.id, toWork: other.id)
            }
            await refreshLibrary()
            return nil
        } catch {
            await refreshLibrary()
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

    static func editMessage(for error: Error) -> String {
        guard let error = error as? APIError else { return error.localizedDescription }
        switch error {
        case .server(403, _, _): return "Only an administrator of the server can change this."
        case .server(404, _, _): return "This book is no longer on the server."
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

    private var patch: WorkPatch {
        WorkPatch.changes(from: work, title: title, authors: authors, series: series,
                          seriesIndex: number, description: description)
    }

    var body: some View {
        NavigationStack {
            Form {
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
            .onAppear {
                title = work.title
                authors = work.authors.joined(separator: ", ")
                series = work.series ?? ""
                number = work.seriesIndex.map { $0.rounded() == $0 ? String(Int($0)) : String($0) } ?? ""
                description = work.description ?? ""
            }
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
                                CoverView(work: other).frame(width: 36, height: 54)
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
