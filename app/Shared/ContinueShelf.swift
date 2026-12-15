import Foundation

/// What the widgets show: the books in progress, written by the app into a
/// folder it shares with its widget extension. Only titles, progress and
/// small cover pictures go there; nothing that signs in to the server.
struct ContinueEntry: Codable, Equatable, Identifiable {
    var editionID: String
    var workID: String
    var title: String
    var author: String
    var isAudio: Bool
    /// 0 to 1.
    var percent: Double
    var updatedAt: Int64
    /// File name of the cover picture in the shared folder, if one was saved.
    var cover: String?

    var id: String { editionID }
    var link: URL { URL(string: "books://open/\(editionID)")! }
    var percentText: String { "\(Int((percent * 100).rounded()))%" }
}

enum ContinueShelf {
    /// The shared folder's group, set in each target's Info.plist so it follows the bundle id.
    static var group: String? { Bundle.main.object(forInfoDictionaryKey: "BooksAppGroup") as? String }

    static var folder: URL? {
        guard let group, !group.isEmpty,
              let base = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group) else { return nil }
        let folder = base.appendingPathComponent("Continue", isDirectory: true)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder
    }

    static func load() -> [ContinueEntry] {
        guard let file = folder?.appendingPathComponent("continue.json"), let data = try? Data(contentsOf: file) else { return [] }
        return (try? JSONDecoder().decode([ContinueEntry].self, from: data)) ?? []
    }

    static func coverData(_ entry: ContinueEntry) -> Data? {
        guard let name = entry.cover, let file = folder?.appendingPathComponent(name) else { return nil }
        return try? Data(contentsOf: file)
    }

    /// Replaces the list. `covers` maps a work id to its picture; pictures no longer needed are removed.
    static func save(_ entries: [ContinueEntry], covers: [String: Data]) {
        guard let folder else { return }
        var entries = entries
        var keep: Set<String> = ["continue.json"]
        for index in entries.indices {
            let name = "cover-\(entries[index].workID).img"
            let file = folder.appendingPathComponent(name)
            if let data = covers[entries[index].workID] { try? data.write(to: file, options: .atomic) }
            if FileManager.default.fileExists(atPath: file.path) {
                entries[index].cover = name
                keep.insert(name)
            }
        }
        if let data = try? JSONEncoder().encode(entries) {
            try? data.write(to: folder.appendingPathComponent("continue.json"), options: .atomic)
        }
        for name in (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? [] where !keep.contains(name) {
            try? FileManager.default.removeItem(at: folder.appendingPathComponent(name))
        }
    }
}
