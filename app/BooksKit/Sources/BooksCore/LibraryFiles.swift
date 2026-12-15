import Foundation

/// Where downloaded books live on this device:
/// `<root>/<edition id>/book.epub` or `<root>/<edition id>/track-003.m4b`.
public struct LibraryFiles: Sendable {
    public let root: URL

    public init(root: URL) {
        self.root = root
    }

    /// Application Support/Books: backed up with the device, never shown in Files.
    public static func standard() throws -> LibraryFiles {
        let support = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                                  appropriateFor: nil, create: true)
        let root = support.appendingPathComponent("Books", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        return LibraryFiles(root: root)
    }

    public var databasePath: String { root.appendingPathComponent("books.sqlite").path }
    public var downloadsFolder: URL { root.appendingPathComponent("Downloads", isDirectory: true) }
    public var coversFolder: URL { root.appendingPathComponent("Covers", isDirectory: true) }

    public func folder(editionID: String) -> URL {
        downloadsFolder.appendingPathComponent(editionID, isDirectory: true)
    }

    public func file(editionID: String, fileName: String) -> URL {
        folder(editionID: editionID).appendingPathComponent(fileName)
    }

    public static func fileName(part: Int, mime: String?, kind: EditionKind?) -> String {
        let ext = fileExtension(mime: mime, kind: kind)
        return part == DownloadPart.wholeFile ? "book.\(ext)" : String(format: "track-%03d.%@", part, ext)
    }

    /// AVFoundation and Readium both rely on the file extension.
    public static func fileExtension(mime: String?, kind: EditionKind?) -> String {
        switch mime?.lowercased().split(separator: ";").first.map(String.init) {
        case "application/epub+zip": return "epub"
        case "application/pdf": return "pdf"
        case "audio/mp4", "audio/x-m4b", "audio/m4b", "audio/x-m4a", "audio/aac": return "m4b"
        case "audio/mpeg", "audio/mp3": return "mp3"
        case "audio/flac", "audio/x-flac": return "flac"
        case "audio/ogg", "audio/opus": return "opus"
        default:
            switch kind {
            case .epub: return "epub"
            case .pdf: return "pdf"
            case .audio: return "m4b"
            case nil: return "bin"
            }
        }
    }
}
