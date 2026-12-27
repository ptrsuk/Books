#if os(iOS)
import BooksCore
import CoreText
import SwiftUI
import UniformTypeIdentifiers

/// The typefaces somebody brought themselves. They are kept on the server and
/// copied to each device, so that books look the same everywhere, also offline.
@MainActor @Observable
final class FontShelf {
    static let shared = FontShelf()
    static let changed = Notification.Name("earmark.fonts")

    private(set) var fonts: [OwnFont]
    private(set) var isAdding = false
    @ObservationIgnored private var api: APIClient?
    @ObservationIgnored private var registered: Set<String> = []
    private static let key = "fonts.own"

    private init() {
        fonts = UserDefaults.standard.data(forKey: Self.key).flatMap { try? JSONDecoder().decode([OwnFont].self, from: $0) } ?? []
        register()
    }

    /// Those that are on this device, by family; the app's own typefaces come first.
    var families: [String] { OwnFont.families(ready).filter { !ReaderSettings.fontFamilies.contains($0) } }
    var ready: [OwnFont] { fonts.filter { FileManager.default.fileExists(atPath: Self.file($0).path) } }

    private static var folder: URL {
        URL.applicationSupportDirectory.appending(path: "OwnFonts", directoryHint: .isDirectory)
    }
    static func file(_ font: OwnFont) -> URL { folder.appending(path: "\(font.id).\(font.format)") }

    func begin(_ api: APIClient) {
        self.api = api
        Task { await refresh() }
    }

    func end() { api = nil }

    func forget() {
        end()
        fonts = []
        UserDefaults.standard.removeObject(forKey: Self.key)
        try? FileManager.default.removeItem(at: Self.folder)
        NotificationCenter.default.post(name: Self.changed, object: nil)
    }

    func refresh() async {
        guard let api, let found = try? await api.fonts() else { return }
        await keep(found)
    }

    private func keep(_ found: [OwnFont]) async {
        guard let api else { return }
        // Nothing new: whoever shows a book need not look again.
        if found == fonts, ready.count == fonts.count { return }
        let folder = Self.folder
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        for gone in fonts where !found.contains(where: { $0.id == gone.id }) { try? FileManager.default.removeItem(at: Self.file(gone)) }
        for font in found where !FileManager.default.fileExists(atPath: Self.file(font).path) {
            guard let bytes = try? await api.fontFile(font.id) else { continue }
            try? bytes.write(to: Self.file(font), options: .atomic)
        }
        // Signed out meanwhile.
        guard self.api != nil else { return }
        fonts = found
        if let data = try? JSONEncoder().encode(found) { UserDefaults.standard.set(data, forKey: Self.key) }
        register()
        NotificationCenter.default.post(name: Self.changed, object: nil)
    }

    /// Also known to the system, so that menus and the sample page can show them.
    private func register() {
        for font in ready where registered.insert(font.id).inserted {
            CTFontManagerRegisterFontsForURL(Self.file(font) as CFURL, .process, nil)
        }
    }

    /// What could not be added, in words; nil when all went well.
    func add(_ files: [URL]) async -> String? {
        guard let api else { return "The server cannot be reached." }
        isAdding = true
        defer { isAdding = false }
        var problem: String?
        for file in files {
            let open = file.startAccessingSecurityScopedResource()
            defer { if open { file.stopAccessingSecurityScopedResource() } }
            do {
                _ = try await api.addFont(Data(contentsOf: file), name: file.lastPathComponent)
            } catch {
                problem = "\(file.lastPathComponent): \(error.localizedDescription)"
            }
        }
        await refresh()
        return problem
    }

    func remove(family: String) async {
        guard let api else { return }
        for font in fonts where font.family == family { try? await api.removeFont(font.id) }
        await refresh()
    }

    static let types: [UTType] = [.font] + ["ttf", "otf", "woff", "woff2"].compactMap { UTType(filenameExtension: $0) }
}

/// Under the choice of typeface: adding a font, and taking one away.
struct OwnFontRows: View {
    @Binding var family: String?
    private let shelf = FontShelf.shared
    @State private var picking = false
    @State private var problem: String?

    init(family: Binding<String?>) { _family = family }

    var body: some View {
        ForEach(shelf.families, id: \.self) { name in
            HStack {
                Text(name).font(.custom(name, size: 17))
                Spacer()
                Button("Remove \(name)", systemImage: "trash", role: .destructive) {
                    if family == name { family = nil }
                    Task { await shelf.remove(family: name) }
                }
                .labelStyle(.iconOnly)
                .buttonStyle(.borderless)
            }
        }
        Button { picking = true } label: {
            HStack {
                Label("Add a font", systemImage: "plus")
                if shelf.isAdding {
                    Spacer()
                    ProgressView()
                }
            }
        }
        .disabled(shelf.isAdding)
        .fileImporter(isPresented: $picking, allowedContentTypes: FontShelf.types, allowsMultipleSelection: true) { result in
            guard case .success(let files) = result else { return }
            Task { problem = await shelf.add(files) }
        }
        if let problem { Text(problem).font(.footnote).foregroundStyle(.secondary) }
    }
}
#endif
