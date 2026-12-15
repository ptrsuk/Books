#if os(iOS)
import BooksCore
import Foundation
import Observation
import ReadiumNavigator
import ReadiumShared
import ReadiumStreamer
import UIKit

// The EPUB reader, built on Readium's navigator. This file deliberately does
// not import SwiftUI: Readium and SwiftUI both define `Color` and `Link`.

struct ContentsEntry: Identifiable {
    let id: Int
    let title: String
    let level: Int
    let link: ReadiumShared.Link
}

@MainActor
@Observable
final class ReaderModel: NSObject, EPUBNavigatorDelegate {
    enum State: Equatable {
        case opening
        case ready
        case failed(String)
    }

    private(set) var state: State = .opening
    private(set) var navigator: EPUBNavigatorViewController?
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
    @ObservationIgnored private var opened = false
    @ObservationIgnored var userTouchedControls = false

    /// - Parameter save: stores the reader's place (locator, fraction read, finished).
    init(editionID: String, file: URL, save: @escaping (JSON, Double, Bool) -> Void) {
        self.editionID = editionID
        self.file = file
        self.save = save
    }

    // MARK: Opening

    func open(savedProgress: ProgressRow?) async {
        guard !opened else { return }
        opened = true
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
            state = .failed("This file could not be read. \(error.localizedDescription)")
            return
        }
        let publication: Publication
        switch await opener.open(asset: asset, allowUserInteraction: false, sender: nil) {
        case .success(let opened): publication = opened
        case .failure(let error):
            state = .failed("This book could not be opened. \(error.localizedDescription)")
            return
        }
        guard !publication.isRestricted else {
            state = .failed("This book is protected by DRM and can't be opened here.")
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

        do {
            let navigator = try EPUBNavigatorViewController(
                publication: publication,
                initialLocation: start,
                config: .init(preferences: preferences())
            )
            navigator.delegate = self
            let pageTurns = DirectionalNavigationAdapter(animatedTransition: true)
            pageTurns.bind(to: navigator)
            self.pageTurns = pageTurns
            // A tap in the middle of the page shows or hides the controls.
            navigator.addObserver(.tap { [weak self] _ in
                self?.userTouchedControls = true
                self?.showControls.toggle()
                return true
            })
            self.navigator = navigator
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
        Task {
            if let target = await publication?.locate(progression: min(max(fraction, 0), 1)) {
                await navigator?.go(to: target)
            }
        }
    }

    // MARK: Typography

    private func preferences() -> EPUBPreferences {
        let theme: ReadiumNavigator.Theme
        switch settings.theme {
        case .auto: theme = systemIsDark ? .dark : .light
        case .light: theme = .light
        case .sepia: theme = .sepia
        case .dark: theme = .dark
        }
        return EPUBPreferences(
            fontFamily: settings.fontFamily.map { FontFamily(rawValue: $0) },
            fontSize: settings.fontSize,
            lineHeight: settings.publisherStyles ? nil : settings.lineHeight,
            pageMargins: settings.pageMargins,
            publisherStyles: settings.publisherStyles,
            scroll: settings.scroll,
            textAlign: settings.publisherStyles ? nil : (settings.justify ? .justify : .start),
            theme: theme
        )
    }

    private func applySettings() {
        userTouchedControls = true
        navigator?.submitPreferences(preferences())
    }

    /// The page colour, so the area around the page matches it.
    var pageBackground: UIColor {
        switch settings.theme {
        case .auto: return systemIsDark ? .black : .white
        case .light: return .white
        case .sepia: return UIColor(red: 0.98, green: 0.957, blue: 0.91, alpha: 1)
        case .dark: return .black
        }
    }

    var pageIsDark: Bool {
        settings.theme == .dark || (settings.theme == .auto && systemIsDark)
    }

    // MARK: Saving the place

    func navigator(_ navigator: Navigator, locationDidChange locator: Locator) {
        latest = locator
        percent = locator.locations.totalProgression ?? percent
        chapterTitle = locator.title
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
    public static var percent: Double { current?.percent ?? -1 }
    public static var contentsCount: Int { current?.contents.count ?? -1 }
    public static func go(fraction: Double) { current?.goToFraction(fraction) }
    public static func goToContentsEntry(_ index: Int) { if let c = current, c.contents.indices.contains(index) { c.go(to: c.contents[index]) } }
    public static func setControls(_ shown: Bool) { current?.userTouchedControls = true; current?.showControls = shown }
    public static func change(_ edit: (inout ReaderSettings) -> Void) { if let c = current { var s = c.settings; edit(&s); c.settings = s } }
}
#endif
#endif
