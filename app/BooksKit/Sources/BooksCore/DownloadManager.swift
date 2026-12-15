import Foundation

/// Downloads editions for offline use. A book is one file; an audiobook is
/// one file per track, so listening can start before the last track arrives.
/// Transfers run in a background URLSession: they continue while the app is
/// suspended, and resume by themselves after a dropped connection.
public final class DownloadManager: NSObject, URLSessionDownloadDelegate, @unchecked Sendable {
    private let api: APIClient
    private let db: AppDatabase
    private let files: LibraryFiles
    private var session: URLSession!
    private let lock = NSLock()
    private var lastProgressWrite: [String: Date] = [:]
    private var backgroundCompletion: (() -> Void)?

    public static let backgroundIdentifier = "books.downloads"

    /// - Parameter background: false in tests, where a background session is not available.
    public init(api: APIClient, db: AppDatabase, files: LibraryFiles, background: Bool = true) {
        self.api = api
        self.db = db
        self.files = files
        super.init()
        let config: URLSessionConfiguration
        if background {
            config = .background(withIdentifier: Self.backgroundIdentifier)
            config.sessionSendsLaunchEvents = true
            config.isDiscretionary = false
        } else {
            config = .default
        }
        config.httpMaximumConnectionsPerHost = 3
        session = URLSession(configuration: config, delegate: self, delegateQueue: nil)
    }

    /// iOS hands this over when it relaunches the app for finished transfers.
    public func setBackgroundCompletion(_ handler: @escaping () -> Void) {
        lock.lock()
        backgroundCompletion = handler
        lock.unlock()
    }

    // MARK: Starting and stopping

    /// Starts (or restarts) the download of an edition. `edition` must carry
    /// its tracks if it is an audiobook.
    public func start(_ edition: Edition) async throws {
        try db.saveEditionDetail(edition)
        // A retry must not race a transfer that is still running for the same part.
        await cancelTasks(editionID: edition.id)
        var wanted: [(part: Int, size: Int64, mime: String?)] = []
        if edition.kind == .audio, let tracks = edition.tracks, !tracks.isEmpty {
            wanted = tracks.map { ($0.index, $0.size ?? 0, $0.mime ?? edition.mime) }
        } else {
            wanted = [(DownloadPart.wholeFile, edition.size ?? 0, edition.mime)]
        }
        let existing = try db.download(editionID: edition.id)
        let sameContent = existing?.fileHash == edition.fileHash
        if !sameContent, existing != nil {
            try await remove(editionID: edition.id)
        }
        let done = sameContent ? Set((existing?.parts ?? []).filter { $0.state == .done }.map(\.part)) : []
        var parts: [DownloadPart] = []
        for item in wanted where !done.contains(item.part) {
            parts.append(DownloadPart(
                editionID: edition.id, part: item.part, state: .queued, bytesDone: 0, bytesTotal: item.size,
                fileName: LibraryFiles.fileName(part: item.part, mime: item.mime, kind: edition.kind),
                fileHash: edition.fileHash, error: nil))
        }
        try db.saveDownloadParts(parts)
        for part in parts {
            let request = part.part == DownloadPart.wholeFile
                ? api.fileRequest(editionID: edition.id)
                : api.trackRequest(editionID: edition.id, index: part.part)
            let task = session.downloadTask(with: request)
            task.taskDescription = Self.describe(editionID: edition.id, part: part.part)
            task.countOfBytesClientExpectsToReceive = part.bytesTotal > 0 ? part.bytesTotal : NSURLSessionTransferSizeUnknown
            task.resume()
        }
    }

    /// Cancels anything in flight for the edition and deletes its files.
    public func remove(editionID: String) async throws {
        await cancelTasks(editionID: editionID)
        try db.deleteDownload(editionID: editionID)
        try? FileManager.default.removeItem(at: files.folder(editionID: editionID))
    }

    private func cancelTasks(editionID: String) async {
        for task in await session.allTasks where Self.parse(task.taskDescription)?.editionID == editionID {
            task.cancel()
        }
    }

    /// On launch: a part that the database thinks is in flight but has no
    /// transfer behind it (the app was force-quit) is marked failed, so the
    /// screen offers a retry rather than a progress bar that never moves.
    public func reconcile() async {
        let tasks = await session.allTasks
        let live = Set(tasks.compactMap { $0.taskDescription })
        guard let all = try? db.downloads() else { return }
        for summary in all.values {
            for part in summary.parts where part.state == .queued || part.state == .downloading {
                if !live.contains(Self.describe(editionID: part.editionID, part: part.part)) {
                    try? db.updateDownloadPart(editionID: part.editionID, part: part.part) {
                        $0.state = .failed
                        $0.error = "Interrupted"
                    }
                }
            }
        }
    }

    /// The local file for a finished part, if it is on disk.
    public func localFile(editionID: String, part: Int = DownloadPart.wholeFile) -> URL? {
        guard let summary = try? db.download(editionID: editionID),
              let stored = summary.parts.first(where: { $0.part == part }), stored.state == .done
        else { return nil }
        let url = files.file(editionID: editionID, fileName: stored.fileName)
        return FileManager.default.fileExists(atPath: url.path) ? url : nil
    }

    // MARK: Task names

    static func describe(editionID: String, part: Int) -> String { "\(editionID)|\(part)" }

    static func parse(_ description: String?) -> (editionID: String, part: Int)? {
        guard let pieces = description?.split(separator: "|"), pieces.count == 2, let part = Int(pieces[1]) else { return nil }
        return (String(pieces[0]), part)
    }

    // MARK: URLSessionDownloadDelegate

    public func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask,
                           didWriteData bytesWritten: Int64, totalBytesWritten: Int64,
                           totalBytesExpectedToWrite: Int64) {
        guard let id = Self.parse(downloadTask.taskDescription) else { return }
        // Progress arrives many times a second; the database (and so the screen) hears twice a second.
        let key = downloadTask.taskDescription ?? ""
        lock.lock()
        let last = lastProgressWrite[key] ?? .distantPast
        let due = Date().timeIntervalSince(last) > 0.5
        if due { lastProgressWrite[key] = Date() }
        lock.unlock()
        guard due else { return }
        try? db.updateDownloadPart(editionID: id.editionID, part: id.part) {
            guard $0.state != .done else { return }
            $0.state = .downloading
            $0.bytesDone = totalBytesWritten
            if totalBytesExpectedToWrite > 0 { $0.bytesTotal = totalBytesExpectedToWrite }
        }
    }

    public func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask,
                           didFinishDownloadingTo location: URL) {
        guard let id = Self.parse(downloadTask.taskDescription) else { return }
        let status = (downloadTask.response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            try? db.updateDownloadPart(editionID: id.editionID, part: id.part) {
                $0.state = .failed
                $0.error = status == 401 ? "Signed out" : (status == 404 ? "No longer on the server" : "Server error \(status)")
            }
            return
        }
        guard let stored = try? db.download(editionID: id.editionID)?.parts.first(where: { $0.part == id.part }) else {
            return // removed while it was downloading
        }
        let destination = files.file(editionID: id.editionID, fileName: stored.fileName)
        do {
            let fm = FileManager.default
            try fm.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
            try? fm.removeItem(at: destination)
            try fm.moveItem(at: location, to: destination)
            let size = (try? fm.attributesOfItem(atPath: destination.path)[.size] as? NSNumber)?.int64Value ?? 0
            try db.updateDownloadPart(editionID: id.editionID, part: id.part) {
                $0.state = .done
                $0.bytesDone = size
                $0.bytesTotal = size
                $0.error = nil
            }
        } catch {
            try? db.updateDownloadPart(editionID: id.editionID, part: id.part) {
                $0.state = .failed
                $0.error = error.localizedDescription
            }
        }
    }

    public func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let error, let id = Self.parse(task.taskDescription) else { return }
        if (error as? URLError)?.code == .cancelled { return }
        try? db.updateDownloadPart(editionID: id.editionID, part: id.part) {
            guard $0.state != .done else { return }
            $0.state = .failed
            $0.error = error.localizedDescription
        }
    }

    public func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        lock.lock()
        let handler = backgroundCompletion
        backgroundCompletion = nil
        lock.unlock()
        if let handler { DispatchQueue.main.async(execute: handler) }
    }
}
