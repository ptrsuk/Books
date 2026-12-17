#if os(iOS)
import BooksCore
import Foundation
import Observation
import PDFKit
import ReadiumNavigator
import ReadiumShared
import ReadiumStreamer
import UIKit

// The EPUB reader, built on Readium's navigator. This file deliberately does
// not import SwiftUI: Readium and SwiftUI both define `Color` and `Link`.

/// The colours a highlight can have. The name is what syncs.
enum HighlightColor: String, CaseIterable, Identifiable {
    case yellow, green, blue, pink, purple
    var id: String { rawValue }
    var uiColor: UIColor {
        switch self {
        case .yellow: return UIColor(red: 0.98, green: 0.82, blue: 0.18, alpha: 1)
        case .green: return UIColor(red: 0.35, green: 0.80, blue: 0.42, alpha: 1)
        case .blue: return UIColor(red: 0.33, green: 0.65, blue: 0.98, alpha: 1)
        case .pink: return UIColor(red: 0.98, green: 0.45, blue: 0.65, alpha: 1)
        case .purple: return UIColor(red: 0.69, green: 0.50, blue: 0.95, alpha: 1)
        }
    }
    static func named(_ name: String?) -> HighlightColor { name.flatMap(HighlightColor.init(rawValue:)) ?? .yellow }
}

/// One place in the book where a search matched.
struct SearchHit: Identifiable {
    let id: Int
    let locator: Locator
    var before: String { locator.text.before ?? "" }
    var match: String { locator.text.highlight ?? "" }
    var after: String { locator.text.after ?? "" }
    var chapter: String? { locator.title }
}

extension AnnotationRow {
    var readiumLocator: Locator? { try? Locator(jsonString: locator.text) }
    /// The highlighted passage, for lists.
    var quote: String? { locator["text"]?["highlight"]?.stringValue }
    var chapterTitle: String? { locator["title"]?.stringValue }
    var bookFraction: Double? { locator["locations"]?["totalProgression"]?.doubleValue }
    var isBookmark: Bool { kind == AnnotationRow.bookmark }
    /// The moment in an audiobook this mark is at, for a mark made while listening.
    var audioMs: Int64? { AudioLocator.positionMs(locator) }
    /// What the person wrote on the mark, if anything.
    var noteText: String? {
        guard let text, !text.isEmpty, !(audioMs != nil && isBookmark) else { return nil }
        return text
    }
    /// Where the mark is, in words: its chapter, then how far through or the time.
    func placeText(separator: String) -> String {
        let far = audioMs.map(\.clockText) ?? bookFraction.map { "\(Int(($0 * 100).rounded()))%" }
        // Older audiobook bookmarks kept the chapter where a note goes.
        let chapter = chapterTitle ?? (audioMs != nil && isBookmark ? text : nil)
        return [chapter, far].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: separator)
    }
}

/// Wraps Readium's page view so the "Highlight" and "Add note" items of the
/// text selection menu have somewhere to land.
final class ReaderHostController: UIViewController {
    weak var model: ReaderModel?

    init(navigator: UIViewController) {
        super.init(nibName: nil, bundle: nil)
        addChild(navigator)
        navigator.view.frame = view.bounds
        navigator.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(navigator.view)
        navigator.didMove(toParent: self)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    @objc func highlightSelection() { model?.highlightSelection(thenEdit: false) }
    @objc func noteSelection() { model?.highlightSelection(thenEdit: true) }
}

struct ContentsEntry: Identifiable {
    let id: Int
    let title: String
    let level: Int
    let link: ReadiumShared.Link
}

@MainActor
@Observable
final class ReaderModel: NSObject, EPUBNavigatorDelegate, PDFNavigatorDelegate {
    enum State: Equatable {
        case opening
        case ready
        case failed(String)
    }

    private(set) var state: State = .opening
    private(set) var epub: EPUBNavigatorViewController?
    private(set) var pdf: PDFNavigatorViewController?
    /// Whichever page view is showing the book.
    var navigator: (any UIViewController & VisualNavigator)? { epub ?? pdf }
    /// Typefaces that ship with the app, so they look the same as in the
    /// web reader on every device. (OpenDyslexic comes with Readium.)
    private static var fontsRegistered = false
    private static var bundledFonts: [AnyHTMLFontFamilyDeclaration] {
        guard let regular = Bundle.module.url(forResource: "Literata", withExtension: "ttf", subdirectory: "Fonts"),
              let italic = Bundle.module.url(forResource: "Literata-Italic", withExtension: "ttf", subdirectory: "Fonts"),
              let regularFile = FileURL(url: regular), let italicFile = FileURL(url: italic) else { return [] }
        // Also known to the system, so the typeface menu can show its name in it.
        if !fontsRegistered {
            fontsRegistered = true
            CTFontManagerRegisterFontsForURL(regular as CFURL, .process, nil)
            CTFontManagerRegisterFontsForURL(italic as CFURL, .process, nil)
        }
        return [
            CSSFontFamilyDeclaration(
                fontFamily: FontFamily(rawValue: "Literata"),
                fontFaces: [
                    CSSFontFace(file: regularFile, style: .normal, weight: .variable(200...900)),
                    CSSFontFace(file: italicFile, style: .italic, weight: .variable(200...900)),
                ]
            ).eraseToAnyHTMLFontFamilyDeclaration(),
        ] + atkinson
    }

    private static var atkinson: [AnyHTMLFontFamilyDeclaration] {
        let faces: [(String, CSSFontStyle, CSSStandardFontWeight)] = [
            ("Atkinson-Regular", .normal, .normal), ("Atkinson-Italic", .italic, .normal),
            ("Atkinson-Bold", .normal, .bold), ("Atkinson-BoldItalic", .italic, .bold),
        ]
        let found: [CSSFontFace] = faces.compactMap { name, style, weight in
            guard let url = Bundle.module.url(forResource: name, withExtension: "woff2", subdirectory: "Fonts"),
                  let file = FileURL(url: url) else { return nil }
            return CSSFontFace(file: file, style: style, weight: .standard(weight))
        }
        guard found.count == faces.count else { return [] }
        return [CSSFontFamilyDeclaration(fontFamily: FontFamily(rawValue: "Atkinson Hyperlegible"), fontFaces: found)
            .eraseToAnyHTMLFontFamilyDeclaration()]
    }

    /// A PDF has fixed pages: no typefaces to choose and no highlights yet.
    var isPDF: Bool { pdf != nil }

    // MARK: PDF pages

    /// Two pages side by side, as in the printed book (the cover stands alone).
    var pdfSpread = UserDefaults.standard.bool(forKey: "reader.pdfSpread") {
        didSet {
            guard pdfSpread != oldValue else { return }
            UserDefaults.standard.set(pdfSpread, forKey: "reader.pdfSpread")
            pdf?.submitPreferences(pdfPreferences)
        }
    }

    private var pdfPreferences: PDFPreferences {
        PDFPreferences(offsetFirstPage: true, scroll: true, scrollAxis: .vertical, spread: pdfSpread ? .always : .never)
    }

    var pdfPageCount: Int { pdf?.pdfView?.document?.pageCount ?? 0 }

    /// The page in view, counted from 0.
    var pdfPageIndex: Int? {
        guard let view = pdf?.pdfView, let page = view.currentPage else { return nil }
        return view.document?.index(for: page)
    }

    func pdfThumbnail(page index: Int, width: CGFloat) -> UIImage? {
        guard let page = pdf?.pdfView?.document?.page(at: index) else { return nil }
        let box = page.bounds(for: .cropBox)
        let height = box.width > 0 ? width * box.height / box.width : width * 1.4
        return page.thumbnail(of: CGSize(width: width, height: height), for: .cropBox)
    }

    func goToPDFPage(_ index: Int) {
        guard let view = pdf?.pdfView, let page = view.document?.page(at: index) else { return }
        view.go(to: page)
    }
    /// The chapter file and how far through it the page on screen is.
    var place: (href: String, progression: Double)? {
        guard !isPDF, let locator = location, let progression = locator.locations.progression else { return nil }
        return (locator.href.string, progression)
    }
    /// Drawing on PDF pages; nil for EPUBs.
    @ObservationIgnored private(set) var ink: InkController?
    /// While on, touches on a PDF page draw instead of turning pages.
    var isDrawing = false {
        didSet {
            ink?.isDrawing = isDrawing
            if isDrawing {
                userTouchedControls = true
                showControls = true
            }
        }
    }
    @ObservationIgnored private var inkTask: Task<Void, Never>?
    @ObservationIgnored private let saveInk: (Int, Data?, Data?) -> Void
    private(set) var host: ReaderHostController?
    /// Bookmarks, highlights and notes of this book, oldest first.
    private(set) var annotations: [AnnotationRow] = []
    /// The highlight or note being edited in the sheet.
    var editing: AnnotationRow?
    /// A highlight or note removed a moment ago, offered back for a few seconds.
    private(set) var justRemoved: AnnotationRow?
    @ObservationIgnored private var undoTask: Task<Void, Never>?
    static let undoSeconds = 8
    private(set) var searchHits: [SearchHit] = []
    private(set) var isSearching = false
    private(set) var searchedFor = ""
    private(set) var contents: [ContentsEntry] = []
    private(set) var percent: Double = 0
    private(set) var chapterTitle: String?
    private(set) var currentHref: String?
    var showControls = true
    var settings = ReaderSettings.load() {
        didSet {
            guard settings != oldValue else { return }
            settings.save()
            applySettings()
        }
    }
    var systemIsDark = false {
        didSet { if systemIsDark != oldValue { applySettings() } }
    }

    @ObservationIgnored private let editionID: String
    @ObservationIgnored private let file: URL
    @ObservationIgnored private let save: (JSON, Double, Bool) -> Void
    @ObservationIgnored private var publication: Publication?
    @ObservationIgnored private var pageTurns: DirectionalNavigationAdapter?
    @ObservationIgnored private var pendingSave: Task<Void, Never>?
    @ObservationIgnored private var latest: Locator?
    @ObservationIgnored private var location: Locator?
    @ObservationIgnored private let db: AppDatabase?
    @ObservationIgnored private let saveAnnotation: (AnnotationRow) -> AnnotationRow?
    @ObservationIgnored private var annotationTask: Task<Void, Never>?
    @ObservationIgnored private var searchTask: Task<Void, Never>?
    @ObservationIgnored private var currentPosition: Int?
    @ObservationIgnored private var opened = false
    @ObservationIgnored var userTouchedControls = false

    /// - Parameter save: stores the reader's place (locator, fraction read, finished).
    /// - Parameter saveAnnotation: stores a bookmark, highlight or note and queues it for sync.
    init(editionID: String, file: URL, db: AppDatabase? = nil,
         save: @escaping (JSON, Double, Bool) -> Void,
         saveAnnotation: @escaping (AnnotationRow) -> AnnotationRow? = { _ in nil },
         saveInk: @escaping (Int, Data?, Data?) -> Void = { _, _, _ in }) {
        self.saveInk = saveInk
        self.editionID = editionID
        #if DEBUG
        ReaderDebug.countLive(1)
        #endif
        self.file = file
        self.db = db
        self.save = save
        self.saveAnnotation = saveAnnotation
    }

    deinit {
        #if DEBUG
        ReaderDebug.countLive(-1)
        #endif
        annotationTask?.cancel()
        searchTask?.cancel()
        inkTask?.cancel()
    }

    // The PDF view is about to load its document: the moment to add the ink layer.
    func navigator(_ navigator: PDFNavigatorViewController, setupPDFView view: PDFDocumentView) {
        let ink = self.ink ?? InkController(save: saveInk)
        self.ink = ink
        ink.attach(to: view)
        ink.isDrawing = isDrawing
        guard inkTask == nil, let db else { return }
        let editionID = editionID
        inkTask = Task { [weak self] in
            do {
                for try await drawings in db.inkStream(editionID: editionID) {
                    self?.ink?.show(drawings)
                }
            } catch {}
        }
    }

    // MARK: Opening

    private static let damaged = "This file is damaged or is not a real book file. Replace it on the server, then download it again."

    func open(savedProgress: ProgressRow?) async {
        guard !opened else { return }
        opened = true
        #if DEBUG
        ReaderDebug.current = self
        #endif
        guard let url = FileURL(url: file) else {
            state = .failed("The downloaded file is missing.")
            return
        }
        let httpClient = DefaultHTTPClient()
        let retriever = AssetRetriever(httpClient: httpClient)
        let opener = PublicationOpener(parser: DefaultPublicationParser(
            httpClient: httpClient, assetRetriever: retriever, pdfFactory: DefaultPDFDocumentFactory()))

        let asset: Asset
        switch await retriever.retrieve(url: url) {
        case .success(let found): asset = found
        case .failure(let error):
            _ = error // the library's own wording is no use to a reader
            state = .failed(Self.damaged)
            return
        }
        let publication: Publication
        switch await opener.open(asset: asset, allowUserInteraction: false, sender: nil) {
        case .success(let opened): publication = opened
        case .failure(let error):
            _ = error
            state = .failed(Self.damaged)
            return
        }
        guard !publication.isRestricted else {
            state = .failed("This book is protected by DRM and can't be opened here.")
            return
        }
        // A damaged book can open with nothing in it, which the page view cannot survive.
        // Chapters scrambled by a scheme this app has no key for would show as noise.
        // (Embedded fonts are often lightly obfuscated; that is not copy protection.)
        let scrambled = publication.readingOrder.contains { link in
            guard let algorithm = link.properties.encryption?.algorithm else { return false }
            return !algorithm.contains("idpf.org/2008/embedding") && !algorithm.contains("ns.adobe.com/pdf/enc#RC")
        }
        guard !scrambled else {
            state = .failed("This book is protected by DRM and can't be opened here.")
            return
        }
        guard !publication.readingOrder.isEmpty else {
            state = .failed("This book has no pages. The file may be damaged.")
            return
        }
        self.publication = publication

        // Where to start: the saved Readium locator, or failing that the saved fraction.
        var start: Locator?
        if let saved = savedProgress, !saved.finished {
            if saved.locator["href"] != nil {
                start = try? Locator(jsonString: saved.locator.text)
            }
            if start == nil, saved.percent > 0 {
                start = await publication.locate(progression: saved.percent)
            }
            percent = saved.percent
        }
        restoreTarget = start
        restoreDeadline = Date().addingTimeInterval(8)

        do {
            let navigator: any UIViewController & VisualNavigator
            if publication.conforms(to: .pdf) {
                let made = try PDFNavigatorViewController(
                    publication: publication,
                    initialLocation: start,
                    config: .init(
                        preferences: pdfPreferences,
                        editingActions: EditingAction.defaultActions + [
                            EditingAction(title: "Highlight", action: #selector(ReaderHostController.highlightSelection)),
                            EditingAction(title: "Add note", action: #selector(ReaderHostController.noteSelection)),
                        ]
                    )
                )
                made.delegate = self
                pdf = made
                navigator = made
            } else {
                let made = try EPUBNavigatorViewController(
                    publication: publication,
                    initialLocation: start,
                    config: .init(
                        preferences: preferences(),
                        editingActions: EditingAction.defaultActions + [
                            EditingAction(title: "Highlight", action: #selector(ReaderHostController.highlightSelection)),
                            EditingAction(title: "Add note", action: #selector(ReaderHostController.noteSelection)),
                        ],
                        // The page fills the screen. Readium keeps text out
                        // of the safe area; on a phone held upright that
                        // leaves it tight under the camera island, so give
                        // it a little more room there.
                        contentInset: [
                            .compact: (top: 34, bottom: 34),
                            .regular: (top: UIDevice.current.userInterfaceIdiom == .phone ? 80 : 62, bottom: 62),
                        ],
                        fontFamilyDeclarations: Self.bundledFonts
                    )
                )
                made.delegate = self
                made.observeDecorationInteractions(inGroup: "highlights") { [weak self] event in
                    guard let self, let row = self.annotations.first(where: { $0.id == event.decoration.id }) else { return }
                    self.editing = row
                }
                let pageTurns = DirectionalNavigationAdapter(animatedTransition: settings.animatePageTurns)
                pageTurns.bind(to: made)
                self.pageTurns = pageTurns
                epub = made
                navigator = made
            }
            // A tap in the middle of the page shows or hides the controls.
            navigator.addObserver(.tap { [weak self] _ in
                self?.userTouchedControls = true
                self?.showControls.toggle()
                return true
            })
            let host = ReaderHostController(navigator: navigator)
            host.model = self
            self.host = host
            watchAnnotations()
            state = .ready
            #if DEBUG
            ReaderDebug.current = self
            #endif
            // Show the controls briefly, then get out of the way of the page.
            Task { [weak self] in
                try? await Task.sleep(nanoseconds: 2_500_000_000)
                if self?.userTouchedControls == false { self?.showControls = false }
            }
        } catch {
            state = .failed("This book could not be shown. \(error.localizedDescription)")
            return
        }

        if case .success(let links) = await publication.tableOfContents() {
            var entries: [ContentsEntry] = []
            func walk(_ links: [ReadiumShared.Link], level: Int) {
                for link in links {
                    entries.append(ContentsEntry(id: entries.count, title: link.title ?? "Untitled", level: level, link: link))
                    walk(link.children, level: level + 1)
                }
            }
            walk(links, level: 0)
            contents = entries
        }
    }

    var title: String? { publication?.metadata.title }

    // MARK: Moving around

    func go(to entry: ContentsEntry) {
        Task { await navigator?.go(to: entry.link) }
    }

    /// Moves to a position saved by another device.
    func jump(to row: ProgressRow) {
        Task {
            var target: Locator?
            if row.locator["href"] != nil { target = try? Locator(jsonString: row.locator.text) }
            if target == nil { target = await publication?.locate(progression: row.percent) }
            if let target { await navigator?.go(to: target) }
        }
    }

    func goToFraction(_ fraction: Double) {
        jumpTask?.cancel()
        jumpTask = Task { [weak self] in
            guard let target = await self?.publication?.locate(progression: min(max(fraction, 0), 1)) else { return }
            // The page view refuses a jump while it is still settling from the
            // last one (a heavy chapter can take a second or two), so ask again
            // rather than lose it. A newer jump cancels this one.
            for _ in 0..<12 {
                guard !Task.isCancelled, let navigator = self?.navigator else { return }
                if await navigator.go(to: target) { return }
                try? await Task.sleep(nanoseconds: 250_000_000)
            }
        }
    }
    @ObservationIgnored private var jumpTask: Task<Void, Never>?

    // MARK: Bookmarks, highlights and notes

    private func watchAnnotations() {
        guard let db, annotationTask == nil else { return }
        let editionID = editionID
        annotationTask = Task { [weak self] in
            do {
                for try await rows in db.annotationStream(editionID: editionID) {
                    self?.annotations = rows
                    self?.drawHighlights()
                }
            } catch {}
        }
    }

    var bookmarks: [AnnotationRow] {
        annotations.filter(\.isBookmark).sorted { ($0.bookFraction ?? 0) < ($1.bookFraction ?? 0) }
    }

    var highlights: [AnnotationRow] {
        annotations.filter { !$0.isBookmark }.sorted { ($0.bookFraction ?? 0) < ($1.bookFraction ?? 0) }
    }

    // MARK: Highlights in PDFs

    /// The marks we have put on PDF pages, so they can be taken off again.
    @ObservationIgnored private var pdfMarks: [(page: PDFPage, mark: PDFAnnotation)] = []
    @ObservationIgnored private var hitObserver: NSObjectProtocol?

    /// A PDF highlight is drawn where it was made: its locator carries the
    /// page and the rectangles of each highlighted line, in page points.
    private func drawPDFHighlights() {
        guard let document = pdf?.pdfView?.document else { return }
        for (page, mark) in pdfMarks { page.removeAnnotation(mark) }
        pdfMarks = []
        for row in annotations where !row.isBookmark {
            guard let number = row.locator["locations"]?["position"]?.intValue,
                  let page = document.page(at: number - 1) else { continue }
            let box = page.bounds(for: .mediaBox)
            // Two forms exist: fractions of the upright page from its top-left
            // (what the web reader writes), and page points from the bottom-left.
            var bounds: [CGRect] = []
            if case .array(let rects)? = row.locator["rects"] {
                for rect in rects {
                    guard case .array(let v) = rect, v.count == 4,
                          let x = v[0].doubleValue, let y = v[1].doubleValue, let w = v[2].doubleValue, let h = v[3].doubleValue else { continue }
                    bounds.append(CGRect(x: box.minX + x * box.width, y: box.minY + (1 - y - h) * box.height,
                                         width: w * box.width, height: h * box.height))
                }
            } else if case .array(let rects)? = row.locator["locations"]?["rects"] {
                for rect in rects {
                    guard case .array(let v) = rect, v.count == 4,
                          let x = v[0].doubleValue, let y = v[1].doubleValue, let w = v[2].doubleValue, let h = v[3].doubleValue else { continue }
                    bounds.append(CGRect(x: x, y: y, width: w, height: h))
                }
            }
            let tint = HighlightColor.named(row.color).uiColor
            for rect in bounds {
                let hasNote = !(row.text ?? "").isEmpty || row.locator["style"]?.stringValue == "underline"
                let mark = PDFAnnotation(bounds: rect,
                                         forType: hasNote ? .underline : .highlight, withProperties: nil)
                mark.color = hasNote ? tint : tint.withAlphaComponent(0.45)
                mark.userName = row.id
                page.addAnnotation(mark)
                pdfMarks.append((page, mark))
            }
        }
        if hitObserver == nil, let view = pdf?.pdfView {
            hitObserver = NotificationCenter.default.addObserver(forName: .PDFViewAnnotationHit, object: view, queue: .main) { [weak self] note in
                let id = (note.userInfo?["PDFAnnotationHit"] as? PDFAnnotation)?.userName
                Task { @MainActor in
                    guard let self, let id, let row = self.annotations.first(where: { $0.id == id }) else { return }
                    self.editing = row
                }
            }
        }
    }

    /// Turns a selection in the PDF into a highlight (the first page of it,
    /// if it runs over a page break).
    @discardableResult
    func addPDFHighlight(_ selection: PDFSelection, color: HighlightColor, note: String? = nil) -> AnnotationRow? {
        guard let document = pdf?.pdfView?.document, let page = selection.pages.first else { return nil }
        let index = document.index(for: page)
        let lines = selection.selectionsByLine().filter { $0.pages.first == page }.map { $0.bounds(for: page) }
        let rects: [JSON] = lines.map { b in
            .array([b.minX, b.minY, b.width, b.height].map { JSON.number((Double($0) * 100).rounded() / 100) })
        }
        guard !rects.isEmpty else { return nil }
        // The same lines as fractions of the page from its top-left, the form
        // the web reader draws from.
        let box = page.bounds(for: .mediaBox)
        let fractions: [JSON] = lines.map { b in
            let values = [(b.minX - box.minX) / box.width, 1 - (b.maxY - box.minY) / box.height,
                          b.width / box.width, b.height / box.height]
            return .array(values.map { JSON.number((Double($0) * 100_000).rounded() / 100_000) })
        }
        let quote = (selection.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let total = max(document.pageCount, 1)
        let locator: JSON = .object([
            "href": .string(location?.href.string ?? "publication.pdf"),
            "type": .string("application/pdf"),
            "title": .string("Page \(index + 1)"),
            "locations": .object([
                "fragments": .array([.string("page=\(index + 1)")]),
                "position": .number(Double(index + 1)),
                "totalProgression": .number(Double(index) / Double(total)),
                "rects": .array(rects),
            ]),
            "rects": .array(fractions),
            "text": .object(["highlight": .string(String(quote.prefix(2000)))]),
        ])
        let now = Date().millis
        let hasNote = !(note ?? "").isEmpty
        return saveAnnotation(AnnotationRow(editionID: editionID, kind: hasNote ? AnnotationRow.note : AnnotationRow.highlight,
                                            locator: locator, text: hasNote ? note : nil, color: color.rawValue,
                                            createdAt: now, updatedAt: now))
    }

    private func drawHighlights() {
        if isPDF {
            drawPDFHighlights()
            return
        }
        let decorations: [Decoration] = annotations.compactMap { row in
            guard !row.isBookmark, let locator = row.readiumLocator else { return nil }
            let tint = HighlightColor.named(row.color).uiColor
            // A highlight with a note is underlined as well, so it can be told apart.
            return Decoration(id: row.id, locator: locator,
                              style: (row.text ?? "").isEmpty ? .highlight(tint: tint) : .underline(tint: tint))
        }
        epub?.apply(decorations: decorations, in: "highlights")
    }

    /// The bookmark on the page being shown, if there is one.
    var bookmarkHere: AnnotationRow? {
        guard let href = currentHref else { return nil }
        return annotations.first { row in
            guard row.isBookmark, row.locator["href"]?.stringValue == href else { return false }
            return row.locator["locations"]?["position"]?.intValue == currentPosition
        }
    }

    func toggleBookmark() {
        userTouchedControls = true
        if var existing = bookmarkHere {
            existing.deleted = true
            _ = saveAnnotation(existing)
            return
        }
        guard let location, let text = try? location.jsonString(), let json = JSON(text: text) else { return }
        let now = Date().millis
        _ = saveAnnotation(AnnotationRow(editionID: editionID, kind: AnnotationRow.bookmark, locator: json,
                                         createdAt: now, updatedAt: now))
    }

    /// Turns the selected text into a highlight; with `thenEdit`, opens it
    /// straight away so a note can be typed.
    func highlightSelection(thenEdit: Bool) {
        if let view = pdf?.pdfView {
            guard let selection = view.currentSelection else { return }
            let made = addPDFHighlight(selection, color: lastColor)
            view.clearSelection()
            if thenEdit { editing = made }
            return
        }
        guard let selection = epub?.currentSelection else { return }
        let made = addHighlight(at: selection.locator, color: lastColor)
        epub?.clearSelection()
        if thenEdit { editing = made }
    }

    @discardableResult
    func addHighlight(at locator: Locator, color: HighlightColor, note: String? = nil) -> AnnotationRow? {
        var located = locator
        // The selection does not know how far through the book it is; the page does.
        if located.locations.totalProgression == nil, let here = location, here.href == located.href {
            located = located.copy(locations: { $0.totalProgression = here.locations.totalProgression })
        }
        if located.title == nil, let here = location, here.href == located.href {
            located = located.copy(title: here.title)
        }
        guard let text = try? located.jsonString(), let json = JSON(text: text) else { return nil }
        let now = Date().millis
        let hasNote = !(note ?? "").isEmpty
        return saveAnnotation(AnnotationRow(editionID: editionID,
                                            kind: hasNote ? AnnotationRow.note : AnnotationRow.highlight,
                                            locator: json, text: hasNote ? note : nil, color: color.rawValue,
                                            createdAt: now, updatedAt: now))
    }

    /// The colour used last, so the next highlight matches.
    var lastColor: HighlightColor {
        get { HighlightColor.named(UserDefaults.standard.string(forKey: "reader.highlightColor")) }
        set { UserDefaults.standard.set(newValue.rawValue, forKey: "reader.highlightColor") }
    }

    func update(_ row: AnnotationRow, color: HighlightColor, note: String) {
        var changed = row
        let trimmed = note.trimmingCharacters(in: .whitespacesAndNewlines)
        changed.color = color.rawValue
        changed.text = trimmed.isEmpty ? nil : trimmed
        changed.kind = trimmed.isEmpty ? AnnotationRow.highlight : AnnotationRow.note
        lastColor = color
        guard changed != row else { return }
        _ = saveAnnotation(changed)
    }

    func remove(_ row: AnnotationRow) {
        var gone = row
        gone.deleted = true
        _ = saveAnnotation(gone)
        // A bookmark's button is its own undo; a highlight or note is offered back.
        guard row.kind != AnnotationRow.bookmark else { return }
        justRemoved = row
        undoTask?.cancel()
        undoTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(Self.undoSeconds))
            if !Task.isCancelled { self?.justRemoved = nil }
        }
    }

    /// Puts back the highlight or note that was removed a moment ago.
    func undoRemove() {
        guard let row = justRemoved else { return }
        undoTask?.cancel()
        justRemoved = nil
        _ = saveAnnotation(row)
    }

    func go(to row: AnnotationRow) {
        guard let locator = row.readiumLocator else { return }
        Task { await navigator?.go(to: locator) }
    }

    // MARK: Search

    func search(_ query: String) {
        let query = query.trimmingCharacters(in: .whitespacesAndNewlines)
        searchTask?.cancel()
        searchHits = []
        searchedFor = query
        guard query.count >= 2, let publication else {
            isSearching = false
            return
        }
        isSearching = true
        searchTask = Task { [weak self] in
            defer { if !Task.isCancelled { self?.isSearching = false } }
            guard case .success(let iterator) = await publication.search(query: query) else { return }
            defer { iterator.close() }
            // Enough to be useful, not so many that a common word fills memory.
            while !Task.isCancelled, (self?.searchHits.count ?? 500) < 500 {
                guard case .success(let page) = await iterator.next(), let page else { return }
                guard !Task.isCancelled, let self else { return }
                let start = self.searchHits.count
                // One chapter can hold tens of thousands of matches; keep to the limit.
                self.searchHits += page.locators.prefix(500 - start).enumerated().map { SearchHit(id: start + $0.offset, locator: $0.element) }
            }
        }
    }

    func clearSearch() {
        searchTask?.cancel()
        searchHits = []
        searchedFor = ""
        isSearching = false
        epub?.apply(decorations: [], in: "search")
    }

    /// Goes to a search result and marks the matching words on the page.
    func go(to hit: SearchHit) {
        Task {
            await navigator?.go(to: hit.locator)
            epub?.apply(decorations: [Decoration(id: "search", locator: hit.locator,
                                                      style: .underline(tint: .systemOrange))], in: "search")
        }
    }

    // MARK: Typography

    private func preferences() -> EPUBPreferences {
        // The base theme styles links and selections; the two colours set the page and the ink.
        let own = !settings.publisherStyles
        let columns: ColumnCount
        switch settings.columns {
        case .auto: columns = .auto
        case .one: columns = .one
        case .two: columns = .two
        }
        return EPUBPreferences(
            backgroundColor: settings.theme.colors.flatMap { ReadiumNavigator.Color(hex: $0.page) },
            columnCount: settings.scroll ? nil : columns,
            fontFamily: settings.fontFamily.map { FontFamily(rawValue: $0) },
            fontSize: settings.fontSize,
            fontWeight: settings.fontWeight == 1.0 ? nil : settings.fontWeight,
            hyphens: own ? settings.hyphenate : nil,
            letterSpacing: own && settings.letterSpacing > 0 ? settings.letterSpacing : nil,
            lineHeight: own ? settings.lineHeight : nil,
            pageMargins: settings.pageMargins,
            paragraphSpacing: own && settings.paragraphSpacing > 0 ? settings.paragraphSpacing : nil,
            publisherStyles: settings.publisherStyles,
            scroll: settings.scroll,
            textAlign: own ? (settings.justify ? .justify : .start) : nil,
            textColor: settings.theme.colors.flatMap { ReadiumNavigator.Color(hex: $0.ink) },
            theme: pageIsDark ? .dark : .light,
            wordSpacing: own && settings.wordSpacing > 0 ? settings.wordSpacing : nil
        )
    }

    private func applySettings() {
        userTouchedControls = true
        pageTurns?.animatedTransition = settings.animatePageTurns
        epub?.submitPreferences(preferences())
    }

    /// The page colour, so the area around the page matches it.
    var pageBackground: UIColor {
        if isPDF { return .secondarySystemBackground }
        guard let hex = settings.theme.colors?.page, let value = UInt32(hex.dropFirst(), radix: 16) else {
            return systemIsDark ? .black : .white
        }
        return UIColor(red: CGFloat((value >> 16) & 0xFF) / 255, green: CGFloat((value >> 8) & 0xFF) / 255,
                       blue: CGFloat(value & 0xFF) / 255, alpha: 1)
    }

    var pageIsDark: Bool {
        if isPDF { return systemIsDark }
        return settings.theme.isDark || (settings.theme == .auto && systemIsDark)
    }

    // MARK: Saving the place

    /// The place the book was opened at, while the first pages are still settling.
    @ObservationIgnored private var restoreTarget: Locator?
    @ObservationIgnored private var restoreDeadline = Date.distantPast
    @ObservationIgnored private var restoreRetried = false

    /// Now and then the page view first shows the start of the chapter (or an
    /// earlier page) instead of the saved place. That report must not be saved
    /// over the real place; the view is sent to the right place once more.
    private func isFalseStart(_ locator: Locator) -> Bool {
        guard let target = restoreTarget else { return false }
        guard Date() < restoreDeadline, target.href.string == locator.href.string || isPDF,
              let wanted = target.locations.totalProgression, let got = locator.locations.totalProgression else {
            restoreTarget = nil
            return false
        }
        if abs(wanted - got) < 0.01 {
            restoreTarget = nil
            return false
        }
        // Only a jump backwards to the very start of the chapter (or, in a PDF,
        // to an earlier page) is the fault; anything else is the user moving.
        let atChapterStart = (locator.locations.progression ?? 1) < 0.01 && (target.locations.progression ?? 0) > 0.02
        guard isPDF ? got < wanted : atChapterStart else {
            restoreTarget = nil
            return false
        }
        if !restoreRetried {
            restoreRetried = true
            Task { [weak self] in
                try? await Task.sleep(nanoseconds: 600_000_000)
                guard let self, let target = self.restoreTarget else { return }
                _ = await self.navigator?.go(to: target)
            }
        }
        return true
    }

    /// The contents entry for the file being read, when exactly one points
    /// into it. (Several chapters in one file cannot be told apart by place.)
    private func soleContentsTitle(for locator: Locator) -> String? {
        let file = locator.href.string.split(separator: "#").first.map(String.init)
        let matches = contents.filter { $0.link.href.split(separator: "#").first.map(String.init) == file }
        return matches.count == 1 ? matches[0].title : nil
    }

    func navigator(_ navigator: Navigator, locationDidChange locator: Locator) {
        if isFalseStart(locator) { return }
        latest = locator
        // The PDF's pages exist only once it has loaded; draw its highlights then.
        if isPDF, location == nil { location = locator; drawPDFHighlights() }
        location = locator
        currentPosition = locator.locations.position
        percent = locator.locations.totalProgression ?? percent
        chapterTitle = locator.title ?? soleContentsTitle(for: locator) ?? locator.locations.position.map { "Page \($0)" }
        currentHref = locator.href.string
        pendingSave?.cancel()
        pendingSave = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 800_000_000)
            guard !Task.isCancelled else { return }
            self?.saveNow()
        }
    }

    /// Writes the current place now (the reader is closing).
    func saveNow() {
        ink?.flushAll()
        pendingSave?.cancel()
        pendingSave = nil
        guard let latest, let text = try? latest.jsonString(), let json = JSON(text: text) else { return }
        self.latest = nil
        let fraction = latest.locations.totalProgression ?? percent
        save(json, fraction, fraction >= 0.995)
    }

    func navigator(_ navigator: Navigator, presentError error: NavigatorError) {
        // Non-fatal: the page stays where it is.
    }
}

#if DEBUG
/// For the app's self-test: reach the open reader without a finger.
@MainActor
public enum ReaderDebug {
    static weak var current: ReaderModel?
    public static var isOpen: Bool { current?.state == .ready }
    /// The message shown when the open book could not be opened; nil otherwise.
    public static var failure: String? { if case .failed(let message)? = current?.state { return message } else { return nil } }
    public static var hasReader: Bool { current != nil }
    /// How many readers exist right now; more than one after closing a book means one was not let go.
    public static var live: Int { liveLock.withLock { liveCount } }
    private static let liveLock = NSLock()
    nonisolated(unsafe) private static var liveCount = 0
    nonisolated static func countLive(_ change: Int) { liveLock.withLock { liveCount += change } }
    public static var isPDF: Bool { current?.isPDF ?? false }
    public static var percent: Double { current?.percent ?? -1 }
    public static var contentsCount: Int { current?.contents.count ?? -1 }
    public static func go(fraction: Double) { current?.goToFraction(fraction) }
    public static func goToContentsEntry(_ index: Int) { if let c = current, c.contents.indices.contains(index) { c.go(to: c.contents[index]) } }
    public static func setControls(_ shown: Bool) { current?.userTouchedControls = true; current?.showControls = shown }
    public static var annotationCount: Int { current?.annotations.count ?? -1 }
    public static var hitCount: Int { current?.searchHits.count ?? -1 }
    public static var isSearching: Bool { current?.isSearching ?? false }
    public static var hasBookmarkHere: Bool { current?.bookmarkHere != nil }
    public static func search(_ query: String) { current?.search(query) }
    public static func goToHit(_ index: Int) { if let c = current, c.searchHits.indices.contains(index) { c.go(to: c.searchHits[index]) } }
    /// Highlights a search result, standing in for a finger selecting text.
    public static func highlightHit(_ index: Int, color: String, note: String? = nil) {
        guard let c = current, c.searchHits.indices.contains(index) else { return }
        c.addHighlight(at: c.searchHits[index].locator, color: HighlightColor.named(color), note: note)
    }
    public static func toggleBookmark() { current?.toggleBookmark() }
    public static var place: (href: String, progression: Double)? { current?.place }
    public static func saveNow() { current?.saveNow() }
    /// Highlights the first match of some words in the open PDF, standing in for a finger.
    public static func highlightPDF(_ words: String, color: String, note: String? = nil) -> Bool {
        guard let c = current, let found = c.pdf?.pdfView?.document?.findString(words, withOptions: .caseInsensitive).dropFirst(105).first else { return false }
        return c.addPDFHighlight(found, color: HighlightColor.named(color), note: note) != nil
    }
    public static var highlightCount: Int { current?.highlights.count ?? -1 }
    /// Removes every highlight in the open book, so repeated self-test runs do not pile them up.
    public static func removeHighlights() { if let c = current { for row in c.highlights { c.remove(row) } } }
    public static func drawTestStroke(page: Int) -> Bool { current?.ink?.drawTestStroke(page: page) ?? false }
    public static var pagesWithInk: Int { current?.ink?.pagesWithInk ?? -1 }
    public static func setDrawing(_ on: Bool) { current?.isDrawing = on }
    public static func editFirstHighlight() { current?.editing = current?.highlights.first }
    public static func clearSearch() { current?.clearSearch() }
    public static func change(_ edit: (inout ReaderSettings) -> Void) { if let c = current { var s = c.settings; edit(&s); c.settings = s } }
}
#endif
#endif
