import Foundation

public enum APIError: Error, LocalizedError, Equatable {
    /// The server answered with its error shape.
    case server(status: Int, code: String, message: String)
    /// The server could not be reached.
    case unreachable(String)
    /// The answer was not what docs/api.md describes.
    case unexpected(String)
    case notSignedIn

    public var errorDescription: String? {
        switch self {
        case .server(_, _, let message): return message.prefix(1).uppercased() + message.dropFirst()
        case .unreachable(let why): return "Can't reach the server. \(why)"
        case .unexpected(let what): return "The server sent something unexpected. \(what)"
        case .notSignedIn: return "You are signed out."
        }
    }

    /// The token is no longer valid: the user has to sign in again.
    public var isUnauthorized: Bool {
        if case .server(401, let code, _) = self { return code == "unauthorized" }
        if case .notSignedIn = self { return true }
        return false
    }

    public var isOffline: Bool {
        if case .unreachable = self { return true }
        return false
    }
}

/// Everything the app asks the server, as described in docs/api.md.
public final class APIClient: Sendable {
    public let baseURL: URL
    private let tokens: TokenStore
    private let session: URLSession

    public init(baseURL: URL, tokens: TokenStore, session: URLSession = APIClient.makeSession()) {
        self.baseURL = baseURL
        self.tokens = tokens
        self.session = session
    }

    public static func makeSession(timeout: TimeInterval = 20) -> URLSession {
        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = timeout
        config.waitsForConnectivity = false
        return URLSession(configuration: config)
    }

    /// Turns what the user typed into candidate server URLs. With no scheme,
    /// HTTPS is tried first, then plain HTTP (a server on the home network).
    public static func candidateURLs(for typed: String) -> [URL] {
        var text = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        while text.hasSuffix("/") { text.removeLast() }
        if text.hasSuffix("/api") { text.removeLast(4) }
        guard !text.isEmpty else { return [] }
        let lower = text.lowercased()
        let candidates = (lower.hasPrefix("http://") || lower.hasPrefix("https://"))
            ? [text]
            : ["https://\(text)", "http://\(text)"]
        return candidates.compactMap { URL(string: $0) }.filter { $0.host != nil }
    }

    // MARK: Requests

    public func url(_ path: String, query: [URLQueryItem] = []) -> URL {
        var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false)!
        var basePath = components.path
        while basePath.hasSuffix("/") { basePath.removeLast() }
        components.path = basePath + "/api" + path
        if !query.isEmpty { components.queryItems = query }
        return components.url!
    }

    /// A request with the device token set, for downloads and audio streams.
    public func authorizedRequest(_ path: String, query: [URLQueryItem] = []) -> URLRequest {
        var request = URLRequest(url: url(path, query: query))
        if let token = tokens.read() {
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        return request
    }

    public var authorizationHeader: [String: String] {
        tokens.read().map { ["Authorization": "Bearer \($0)"] } ?? [:]
    }

    private struct ErrorBody: Decodable {
        struct Inner: Decodable { var code: String; var message: String }
        var error: Inner
    }

    private func send(_ method: String, _ path: String, query: [URLQueryItem] = [],
                      body: (any Encodable)? = nil, bytes: Data? = nil, authorized: Bool = true, patience: TimeInterval? = nil) async throws -> Data {
        var request = authorized ? authorizedRequest(path, query: query) : URLRequest(url: url(path, query: query))
        if authorized, request.value(forHTTPHeaderField: "Authorization") == nil { throw APIError.notSignedIn }
        request.httpMethod = method
        if let patience { request.timeoutInterval = patience }
        if let body {
            request.httpBody = try JSONEncoder().encode(body)
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        if let bytes {
            request.httpBody = bytes
            request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        }
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch is CancellationError {
            throw CancellationError()
        } catch let error as URLError where error.code == .cancelled {
            throw CancellationError()
        } catch {
            throw APIError.unreachable(error.localizedDescription)
        }
        guard let http = response as? HTTPURLResponse else { throw APIError.unexpected("No HTTP response.") }
        guard (200..<300).contains(http.statusCode) else {
            if let parsed = try? JSONDecoder().decode(ErrorBody.self, from: data) {
                throw APIError.server(status: http.statusCode, code: parsed.error.code, message: parsed.error.message)
            }
            throw APIError.server(status: http.statusCode, code: "http_\(http.statusCode)",
                                  message: "the server answered with status \(http.statusCode)")
        }
        return data
    }

    /// Sends a file on this device into the server's library (administrators,
    /// and only when the server has uploads turned on). The file is streamed
    /// from disk, never held in memory.
    public func upload(file: URL, to libraryPath: String, overwrite: Bool = false) async throws -> UploadAnswer {
        var query = [URLQueryItem(name: "path", value: libraryPath)]
        if overwrite { query.append(URLQueryItem(name: "overwrite", value: "true")) }
        var request = authorizedRequest("/library/upload", query: query)
        guard request.value(forHTTPHeaderField: "Authorization") != nil else { throw APIError.notSignedIn }
        request.httpMethod = "POST"
        request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.upload(for: request, fromFile: file)
        } catch is CancellationError {
            throw CancellationError()
        } catch let error as URLError where error.code == .cancelled {
            throw CancellationError()
        } catch {
            throw APIError.unreachable(error.localizedDescription)
        }
        guard let http = response as? HTTPURLResponse else { throw APIError.unexpected("No HTTP response.") }
        guard (200..<300).contains(http.statusCode) else {
            if let parsed = try? JSONDecoder().decode(ErrorBody.self, from: data) {
                throw APIError.server(status: http.statusCode, code: parsed.error.code, message: parsed.error.message)
            }
            throw APIError.server(status: http.statusCode, code: "http_\(http.statusCode)",
                                  message: "the server answered with status \(http.statusCode)")
        }
        return try decode(UploadAnswer.self, data)
    }

    private func decode<T: Decodable>(_ type: T.Type, _ data: Data) throws -> T {
        do {
            return try JSONDecoder().decode(type, from: data)
        } catch {
            throw APIError.unexpected(String(describing: error))
        }
    }

    // MARK: Server and accounts

    public func info() async throws -> ServerInfo {
        try decode(ServerInfo.self, await send("GET", "/info", authorized: false))
    }

    private struct SetupBody: Encodable {
        var username: String
        var password: String
        var display_name: String?
    }

    public func setup(username: String, password: String, displayName: String?) async throws {
        _ = try await send("POST", "/setup",
                           body: SetupBody(username: username, password: password, display_name: displayName),
                           authorized: false)
    }

    private struct LoginBody: Encodable {
        var username: String?
        var password: String?
        var device_name: String
        var platform: String
    }

    /// Signs in. With no user name and password, tries the trusted-header
    /// sign-in (a proxy in front of the server has identified the user).
    public func login(username: String?, password: String?, deviceName: String, platform: String) async throws -> LoginResponse {
        let body = LoginBody(username: username, password: password, device_name: deviceName, platform: platform)
        return try decode(LoginResponse.self, await send("POST", "/auth/login", body: body, authorized: false))
    }

    public func logout() async throws {
        _ = try await send("POST", "/auth/logout")
    }

    public func devices() async throws -> [Device] {
        try decode([Device].self, await send("GET", "/devices"))
    }

    public func removeDevice(id: String) async throws {
        _ = try await send("DELETE", "/devices/\(id)")
    }

    // MARK: Library

    public func works() async throws -> WorksResponse {
        try decode(WorksResponse.self, await send("GET", "/works"))
    }

    /// Corrects a work's details (administrators). The work is then locked
    /// against scans until `locked: false` is sent.
    public func updateWork(id: String, _ patch: WorkPatch) async throws -> Work {
        try decode(Work.self, await send("PATCH", "/works/\(id)", body: patch))
    }

    private struct EditionHome: Encodable {
        var workID: String?
        enum CodingKeys: String, CodingKey { case workID = "work_id" }
        func encode(to encoder: Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(workID, forKey: .workID)
        }
    }

    /// Moves an edition to another work, or with `nil` into a work of its own.
    public func moveEdition(id: String, toWork workID: String?) async throws -> Work {
        try decode(Work.self, await send("PUT", "/editions/\(id)/work", body: EditionHome(workID: workID)))
    }

    /// Takes a book out of the library (administrators, uploads on). The
    /// server moves the file to its removed folder; nothing is deleted.
    public func removeEdition(id: String) async throws {
        _ = try await send("DELETE", "/editions/\(id)")
    }

    public func work(id: String) async throws -> Work {
        try decode(Work.self, await send("GET", "/works/\(id)"))
    }

    public func edition(id: String) async throws -> Edition {
        try decode(Edition.self, await send("GET", "/editions/\(id)"))
    }

    /// The read/listen maps that involve an edition.
    public func alignments(editionID: String) async throws -> [AlignmentSummary] {
        try decode([AlignmentSummary].self, await send("GET", "/editions/\(editionID)/alignments"))
    }

    /// Where every sentence of a book is in its audiobook.
    public func alignmentMap(ebook: String, audio: String) async throws -> AlignmentMap {
        struct Answer: Decodable { var map: AlignmentMap }
        return try decode(Answer.self, await send("GET", "/alignments/\(ebook)/\(audio)")).map
    }

    /// The words of a scanned book. Not found for any other, or when nobody has read them yet.
    public func scanText(editionID: String) async throws -> ScanText {
        try decode(ScanText.self, await send("GET", "/editions/\(editionID)/scan"))
    }

    /// Where a moment of the audiobook is in the book.
    public func bookPlace(ebook: String, audio: String, audioMs: Int64) async throws -> JumpAnswer {
        try decode(JumpAnswer.self, await send("GET", "/alignments/\(ebook)/\(audio)/position",
                                               query: [URLQueryItem(name: "audio_ms", value: String(audioMs))]))
    }

    /// When a place in the book is spoken in the audiobook.
    public func audioPlace(ebook: String, audio: String, href: String, progression: Double) async throws -> JumpAnswer {
        try decode(JumpAnswer.self, await send("GET", "/alignments/\(ebook)/\(audio)/position",
                                               query: [URLQueryItem(name: "href", value: href),
                                                       URLQueryItem(name: "progression", value: String(progression))]))
    }

    /// - Parameter version: anything that changes when the cover does, so a
    ///   copy kept by the system is not served after a change.
    public func cover(workID: String, thumb: Bool, version: String? = nil) async throws -> Data {
        var query: [URLQueryItem] = thumb ? [URLQueryItem(name: "size", value: "thumb")] : []
        if let version { query.append(URLQueryItem(name: "v", value: version)) }
        return try await send("GET", "/works/\(workID)/cover", query: query)
    }

    /// Gives a work a cover of the person's choosing (administrators). The
    /// body is the picture itself: JPEG, PNG, WebP or GIF.
    public func setCover(workID: String, image: Data, contentType: String) async throws -> Work {
        var request = authorizedRequest("/works/\(workID)/cover")
        guard request.value(forHTTPHeaderField: "Authorization") != nil else { throw APIError.notSignedIn }
        request.httpMethod = "PUT"
        request.setValue(contentType, forHTTPHeaderField: "Content-Type")
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.upload(for: request, from: image)
        } catch {
            throw APIError.unreachable(error.localizedDescription)
        }
        guard let http = response as? HTTPURLResponse else { throw APIError.unexpected("No HTTP response.") }
        guard (200..<300).contains(http.statusCode) else {
            if let parsed = try? JSONDecoder().decode(ErrorBody.self, from: data) {
                throw APIError.server(status: http.statusCode, code: parsed.error.code, message: parsed.error.message)
            }
            throw APIError.server(status: http.statusCode, code: "http_\(http.statusCode)",
                                  message: "the server answered with status \(http.statusCode)")
        }
        return try decode(Work.self, data)
    }

    /// Goes back to the cover the book's files carry.
    public func removeCover(workID: String) async throws -> Work {
        try decode(Work.self, await send("DELETE", "/works/\(workID)/cover"))
    }

    private struct MergeBody: Encodable {
        var workIDs: [String]
        enum CodingKeys: String, CodingKey { case workIDs = "work_ids" }
    }

    /// Joins duplicates: the listed works become part of `id` and are gone.
    public func mergeWorks(into id: String, _ others: [String]) async throws -> Work {
        try decode(Work.self, await send("POST", "/works/\(id)/merge", body: MergeBody(workIDs: others)))
    }

    // MARK: Books and their audiobooks

    /// Books and audiobooks that are probably one title, the surest first (administrators).
    public func pairSuggestions() async throws -> [PairSuggestion] {
        struct Answer: Decodable { var suggestions: [PairSuggestion] }
        return try decode(Answer.self, await send("GET", "/pairs/suggestions", query: [URLQueryItem(name: "forms", value: "all")])).suggestions
    }

    /// Where a place in one version of a book is in another, as between its PDF and its EPUB.
    public struct SamePlace: Decodable, Sendable {
        public var href: String
        public var offset: Int?
        public var progression: Double
        public var percent: Double
        /// The very words were found.
        public var exact: Bool
        public var place: BookPlace { BookPlace(href: href, progression: progression, offset: offset, percent: percent) }
    }

    // MARK: People, story and questions

    public func ai() async throws -> AiAbout { try decode(AiAbout.self, await send("GET", "/ai")) }

    public func setAi(_ draft: AiDraft) async throws -> AiAbout { try decode(AiAbout.self, await send("PUT", "/ai", body: draft)) }

    public func aiModels(_ draft: AiDraft) async throws -> [AiModel] {
        struct Found: Decodable { var models: [AiModel] }
        return try decode(Found.self, await send("POST", "/ai/models", body: draft, patience: 60)).models
    }

    public func testAi(_ draft: AiDraft) async throws -> AiTest {
        try decode(AiTest.self, await send("POST", "/ai/test", body: draft, patience: 300))
    }

    public func aiBooks() async throws -> [AiBook] {
        struct Found: Decodable { var books: [AiBook] }
        return try decode(Found.self, await send("GET", "/ai/books")).books
    }

    /// What was used, and what for. The service itself may be asked too.
    public func aiUsage() async throws -> AiUsage { try decode(AiUsage.self, await send("GET", "/ai/usage", patience: 30)) }

    public func aiBook(_ edition: String) async throws -> AiBookAbout {
        try decode(AiBookAbout.self, await send("GET", "/editions/\(edition)/ai", patience: 60))
    }

    /// Has the server read a book ahead.
    public func prepareBook(_ edition: String) async throws -> AiBookAbout {
        try decode(AiBookAbout.self, await send("POST", "/editions/\(edition)/ai", patience: 60))
    }

    public func forgetBook(_ edition: String) async throws { _ = try await send("DELETE", "/editions/\(edition)/ai") }

    public func bookNotes(_ edition: String) async throws -> BookNotes {
        try decode(BookNotes.self, await send("GET", "/editions/\(edition)/ai/notes", patience: 60))
    }

    /// A model at home can take minutes over it.
    public func askBook(_ edition: String, _ ask: AiAsk) async throws -> AiAnswer {
        try decode(AiAnswer.self, await send("POST", "/editions/\(edition)/ai/ask", body: ask, patience: 300))
    }

    public func samePlace(in edition: String, as place: BookPlace, of other: String) async throws -> SamePlace {
        var query = [URLQueryItem(name: "from", value: other), URLQueryItem(name: "progression", value: String(place.progression))]
        if let href = place.href { query.append(URLQueryItem(name: "href", value: href)) }
        if let offset = place.offset { query.append(URLQueryItem(name: "offset", value: String(offset))) }
        if let percent = place.percent { query.append(URLQueryItem(name: "percent", value: String(percent))) }
        return try decode(SamePlace.self, await send("GET", "/editions/\(edition)/place", query: query))
    }

    private struct RefuseBody: Encodable {
        var ebook: String
        var audiobook: String
        enum CodingKeys: String, CodingKey { case ebook = "ebook_work_id", audiobook = "audiobook_work_id" }
    }

    /// These two are different books: not suggested again, and no scan joins them.
    public func refusePair(ebook: String, audiobook: String) async throws {
        _ = try await send("POST", "/pairs/refuse", body: RefuseBody(ebook: ebook, audiobook: audiobook))
    }

    /// The work of lining books up with their audiobooks, newest first (administrators).
    public func alignmentJobs() async throws -> AlignmentJobs {
        try decode(AlignmentJobs.self, await send("GET", "/alignments/jobs"))
    }

    private struct LineUpBody: Encodable {
        var ebook: String
        var audio: String
        enum CodingKeys: String, CodingKey { case ebook = "ebook_edition_id", audio = "audio_edition_id" }
    }

    public func lineUp(ebook: String, audio: String) async throws {
        _ = try await send("POST", "/alignments/jobs", body: LineUpBody(ebook: ebook, audio: audio))
    }

    public func fileRequest(editionID: String) -> URLRequest {
        authorizedRequest("/editions/\(editionID)/file")
    }

    public func trackRequest(editionID: String, index: Int) -> URLRequest {
        authorizedRequest("/editions/\(editionID)/tracks/\(index)")
    }

    public func startScan() async throws {
        _ = try await send("POST", "/library/scan")
    }

    // MARK: Sync

    public func push(progress: [ProgressRow], annotations: [AnnotationRow] = [],
                     collections: [CollectionRow] = [], ink: [InkUpload] = [],
                     sessions: [SessionRow] = [], states: [StateRow] = []) async throws -> PushResponse {
        try decode(PushResponse.self,
                   await send("POST", "/sync/push",
                              body: PushBody(progress: progress, annotations: annotations, collections: collections,
                                             ink: ink, sessions: sessions, states: states)))
    }

    /// Takes back the reading sessions this device has sent (tests tidy up with it).
    public func clearOwnSessions() async throws {
        _ = try await send("DELETE", "/stats/sessions", query: [URLQueryItem(name: "device_id", value: "current")])
    }

    /// Which books say this, and where; or everywhere one of them does.
    public func searchInside(_ words: String, workID: String? = nil) async throws -> InsideResults {
        var query = [URLQueryItem(name: "q", value: words)]
        if let workID { query += [URLQueryItem(name: "work_id", value: workID), URLQueryItem(name: "each", value: "200")] }
        return try decode(InsideResults.self, await send("GET", "/search/inside", query: query))
    }

    public func fonts() async throws -> [OwnFont] {
        struct Found: Decodable { var fonts: [OwnFont] }
        return try decode(Found.self, await send("GET", "/fonts")).fonts
    }

    public func fontFile(_ id: String) async throws -> Data { try await send("GET", "/fonts/\(id)", patience: 120) }

    public func removeFont(_ id: String) async throws { _ = try await send("DELETE", "/fonts/\(id)") }

    public func addFont(_ bytes: Data, name: String) async throws -> OwnFont {
        try decode(OwnFont.self, await send("POST", "/fonts", query: [URLQueryItem(name: "name", value: name)], bytes: bytes, patience: 120))
    }

    /// Reading and listening time between two days (2026-12-15), as seen from `today` on this device.
    public func stats(from: String, to: String, today: String) async throws -> ReadingStats {
        try decode(ReadingStats.self, await send("GET", "/stats", query: [
            URLQueryItem(name: "from", value: from), URLQueryItem(name: "to", value: to), URLQueryItem(name: "today", value: today),
        ]))
    }

    private struct Goals: Encodable {
        var minutesADay: Int?
        var booksAYear: Int?
        enum CodingKeys: String, CodingKey { case minutesADay = "minutes_a_day", booksAYear = "books_a_year" }
    }

    /// Sets both reading goals; nil takes one away.
    public func setGoals(minutesADay: Int?, booksAYear: Int?) async throws {
        _ = try await send("PUT", "/stats/goals", body: Goals(minutesADay: minutesADay, booksAYear: booksAYear))
    }

    /// The drawing on one page, as the bytes that were pushed.
    public func ink(editionID: String, page: Int) async throws -> Data {
        try await send("GET", "/editions/\(editionID)/ink/\(page)")
    }

    /// Several pages of one book's ink at once.
    public func ink(editionID: String, pages: [Int]) async throws -> InkBatch {
        try decode(InkBatch.self, await send("GET", "/editions/\(editionID)/ink", query: [
            URLQueryItem(name: "pages", value: pages.map(String.init).joined(separator: ",")),
        ]))
    }

    public func pull(since: Int64, limit: Int = 500) async throws -> PullResponse {
        try decode(PullResponse.self, await send("GET", "/sync/pull", query: [
            URLQueryItem(name: "since", value: String(since)),
            URLQueryItem(name: "limit", value: String(limit)),
        ]))
    }

    /// The live "time to pull" socket.
    public func liveSocket() -> URLSessionWebSocketTask {
        var request = authorizedRequest("/sync/ws")
        var components = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)!
        components.scheme = components.scheme == "https" ? "wss" : "ws"
        request.url = components.url
        request.timeoutInterval = 30
        return session.webSocketTask(with: request)
    }
}
