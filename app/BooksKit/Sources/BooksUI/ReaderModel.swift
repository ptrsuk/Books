#if os(iOS)
import BooksCore
import Foundation
import Observation
import PDFKit
import ReadiumNavigator
import ReadiumShared
import ReadiumStreamer
import UIKit
import UIKit.UIGestureRecognizerSubclass
import WebKit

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
    /// In a scanned book: its page, and where the words are on it.
    var onScan: (page: Int, boxes: [PageBox])?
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
        // Older audiobook bookmarks kept the chapter here, and have no title.
        guard let text, !text.isEmpty, !(audioMs != nil && isBookmark && chapterTitle == nil) else { return nil }
        return text
    }
    /// Which character of the chapter's text a bookmark is at: the same words on every screen.
    var textOffset: Int? { locator["locations"]?["textOffset"]?.intValue }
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
final class ReaderHostController: UIViewController, UIGestureRecognizerDelegate {
    weak var model: ReaderModel?

    init(navigator: UIViewController) {
        super.init(nibName: nil, bundle: nil)
        addChild(navigator)
        navigator.view.frame = view.bounds
        navigator.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(navigator.view)
        navigator.didMove(toParent: self)
        let watcher = TouchWatcher { [weak self] isDown in
            self?.model?.touched = Date()
            // Once the page has slid to where the finger sent it.
            if !isDown { self?.model?.keepPage(after: 0.7) }
        }
        watcher.cancelsTouchesInView = false
        watcher.delaysTouchesEnded = false
        watcher.delegate = watcher
        view.addGestureRecognizer(watcher)
        taps.host = self
        let tap = UITapGestureRecognizer(target: taps, action: #selector(Taps.tapped))
        tap.cancelsTouchesInView = false
        tap.delegate = taps
        view.addGestureRecognizer(tap)
    }

    private let taps = Taps()

    /// Hears of every tap on the page, next to whatever else makes something of
    /// it. Readium's own word of a tap is not enough: it wants the finger not to
    /// move by more than a point, and has the page's script tell of it, which
    /// may be busy.
    private final class Taps: NSObject, UIGestureRecognizerDelegate {
        weak var host: ReaderHostController?

        func gestureRecognizer(_: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            // A finger that stops the page while it runs on has done what it came for.
            var over = touch.view
            while let view = over {
                if let scroller = view as? UIScrollView, scroller.isDecelerating, !scroller.isPagingEnabled {
                    host?.model?.trace("a finger stopped the page")
                    return false
                }
                over = view.superview
            }
            return host?.model?.mayBeTapped() ?? false
        }
        func gestureRecognizer(_: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith _: UIGestureRecognizer) -> Bool { true }
        @objc func tapped(_ tap: UITapGestureRecognizer) { host?.model?.pageTapped(at: tap.location(in: nil)) }
    }

    /// Hears of every touch and takes none.
    private final class TouchWatcher: UIGestureRecognizer, UIGestureRecognizerDelegate {
        private let heard: @MainActor (_ isDown: Bool) -> Void
        init(_ heard: @escaping @MainActor (_ isDown: Bool) -> Void) {
            self.heard = heard
            super.init(target: nil, action: nil)
        }
        override func touchesBegan(_: Set<UITouch>, with _: UIEvent) { heard(true) }
        // For as long as the finger is there: a swipe begun while the page still came to rest counts too.
        override func touchesMoved(_: Set<UITouch>, with _: UIEvent) { heard(true) }
        override func touchesEnded(_: Set<UITouch>, with event: UIEvent) { lifted(event) }
        override func touchesCancelled(_: Set<UITouch>, with event: UIEvent) { lifted(event) }
        private func lifted(_ event: UIEvent) {
            heard(false)
            if (event.allTouches ?? []).allSatisfy({ $0.phase == .ended || $0.phase == .cancelled }) { state = .failed }
        }
        func gestureRecognizer(_: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith _: UIGestureRecognizer) -> Bool { true }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    // MARK: What the page is made of, and warm pages

    private let texture = TextureView()
    private let warmth = WarmthView()
    private var warmthTimer: Timer?

    /// Over the page, and some way above it: with the controls up the page moves down.
    private func cover(with layer: UIView) {
        guard layer.superview == nil else { return }
        layer.frame = view.bounds.inset(by: UIEdgeInsets(top: -200, left: 0, bottom: 0, right: 0))
        layer.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(layer)
    }

    func texture(_ kind: PageTexture, dark: Bool) {
        cover(with: texture)
        texture.show(kind, dark: dark)
    }

    func warm(_ settings: ReaderSettings) {
        cover(with: warmth)
        warmthTimer?.invalidate()
        warmth.amount = settings.warmth.amount(at: Date()) * settings.warmthStrength
        guard settings.warmth == .evenings else { return }
        // It gets later while someone reads.
        warmthTimer = Timer.scheduledTimer(withTimeInterval: 60, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.warmth.amount = settings.warmth.amount(at: Date()) * settings.warmthStrength }
        }
    }

    // MARK: Brightness

    private static let edge: CGFloat = 36
    private var brightnessAtStart: CGFloat = 0
    private let brightnessLabel = BrightnessLabel()

    /// A finger moved up or down along the left edge makes the screen brighter or darker.
    func addBrightnessSwipe() {
        let pan = UIPanGestureRecognizer(target: self, action: #selector(brightnessDragged))
        pan.maximumNumberOfTouches = 1
        pan.delegate = self
        view.addGestureRecognizer(pan)
    }

    func isOnBrightnessEdge(_ point: CGPoint) -> Bool { model?.settings.edgeBrightness == true && point.x < Self.edge }

    func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
        guard let pan = recognizer as? UIPanGestureRecognizer, model?.isDrawing == false else { return false }
        let speed = pan.velocity(in: view), moved = pan.translation(in: view), now = pan.location(in: view)
        return abs(speed.y) > abs(speed.x) * 1.5 && isOnBrightnessEdge(CGPoint(x: now.x - moved.x, y: now.y - moved.y))
    }

    /// Everything else that scrolls waits to hear that a drag is not for the brightness.
    func gestureRecognizer(_: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
        other is UIPanGestureRecognizer && model?.settings.edgeBrightness == true
    }

    @objc private func brightnessDragged(_ pan: UIPanGestureRecognizer) {
        guard let screen = view.window?.windowScene?.screen else { return }
        if pan.state == .began {
            brightnessAtStart = screen.brightness
            brightnessLabel.show(in: view)
        }
        screen.brightness = min(max(brightnessAtStart - pan.translation(in: view).y / (view.bounds.height * 0.7), 0), 1)
        brightnessLabel.value = screen.brightness
        if pan.state != .began, pan.state != .changed { brightnessLabel.hide() }
    }

    deinit { warmthTimer?.invalidate() }

    @objc func highlightSelection() { model?.highlightSelection(thenEdit: false) }
    @objc func noteSelection() { model?.highlightSelection(thenEdit: true) }
    @objc func whoIsSelection() { model?.askAboutSelection() }
}

struct ContentsEntry: Identifiable {
    let id: Int
    let title: String
    let level: Int
    let target: Target

    enum Target {
        case link(ReadiumShared.Link)
        /// A heading found in the text of a book with no contents of its own.
        case text(href: String, offset: Int)
        /// The same in a PDF, counted from 0.
        case page(Int)
    }
}

/// The stretch of text on the screen, as the script in the page reports it.
private struct ShownText: Decodable {
    var from: Int
    var to: Int
    var total: Int
    var words: String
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
            TitleFont.register()
        }
        return titleFont + [
            CSSFontFamilyDeclaration(
                fontFamily: FontFamily(rawValue: "Literata"),
                fontFaces: [
                    CSSFontFace(file: regularFile, style: .normal, weight: .variable(200...900)),
                    CSSFontFace(file: italicFile, style: .italic, weight: .variable(200...900)),
                ]
            ).eraseToAnyHTMLFontFamilyDeclaration(),
        ] + atkinson
    }

    /// For the names of chapters.
    private static var titleFont: [AnyHTMLFontFamilyDeclaration] {
        guard let url = TitleFont.url, let file = FileURL(url: url) else { return [] }
        return [CSSFontFamilyDeclaration(
            fontFamily: FontFamily(rawValue: TitleFont.family),
            fontFaces: [CSSFontFace(file: file, style: .normal, weight: .standard(CSSStandardFontWeight(rawValue: 800) ?? .bold))]
        ).eraseToAnyHTMLFontFamilyDeclaration()]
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

    /// Typefaces the person brought themselves, as far as they are on this device.
    private static var ownFonts: [AnyHTMLFontFamilyDeclaration] {
        let shelf = FontShelf.shared
        return shelf.families.map { family in
            let faces: [CSSFontFace] = shelf.ready.filter { $0.family == family }.compactMap { font in
                guard let file = FileURL(url: FontShelf.file(font)) else { return nil }
                let near = CSSStandardFontWeight(rawValue: min(900, max(100, (font.weight + 50) / 100 * 100))) ?? .normal
                return CSSFontFace(file: file, style: font.italic ? .italic : .normal, weight: font.weightRange.map { .variable($0) } ?? .standard(near))
            }
            return CSSFontFamilyDeclaration(fontFamily: FontFamily(rawValue: family), fontFaces: faces).eraseToAnyHTMLFontFamilyDeclaration()
        }
    }

    /// The own typefaces the open pages know of: they are told only when they are made.
    @ObservationIgnored private var knownFonts: Set<String> = []
    @ObservationIgnored private var fontsObserver: NSObjectProtocol?

    /// Opens the pages anew when a typeface was chosen that came after them.
    private func takeOwnFont() {
        guard let family = settings.fontFamily, !knownFonts.contains(family), FontShelf.shared.families.contains(family) else { return }
        renewPages()
    }

    /// Opens the pages anew, where the reader is: for what a page is told only as it is made.
    private func renewPages() {
        guard state == .ready, epub != nil, isReflowable, let href = currentHref, let near = about(href, shownOffset ?? 0) else { return }
        reopenPages(at: near)
        land(href: href, offset: shownOffset ?? 0)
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

    /// One page after another, or one long strip to scroll.
    var pdfPaged = UserDefaults.standard.object(forKey: "reader.pdfPaged") as? Bool ?? true {
        didSet {
            guard pdfPaged != oldValue else { return }
            UserDefaults.standard.set(pdfPaged, forKey: "reader.pdfPaged")
            pdf?.submitPreferences(pdfPreferences)
        }
    }

    /// Manga is read from right to left, and says so in the file.
    @ObservationIgnored private var pdfLeftwards = false

    private static func readsLeftwards(_ file: URL) -> Bool {
        var viewer: CGPDFDictionaryRef?
        var direction: UnsafePointer<CChar>?
        guard let catalog = CGPDFDocument(file as CFURL)?.catalog,
              CGPDFDictionaryGetDictionary(catalog, "ViewerPreferences", &viewer), let viewer,
              CGPDFDictionaryGetName(viewer, "Direction", &direction), let direction else { return false }
        return String(cString: direction) == "R2L"
    }

    private var pdfPreferences: PDFPreferences {
        PDFPreferences(backgroundColor: ReadiumNavigator.Color(hex: settings.colors(systemDark: systemIsDark).page), offsetFirstPage: true, readingProgression: pdfLeftwards ? .rtl : nil, scroll: !pdfPaged, scrollAxis: .vertical, spread: pdfSpread ? .always : .never)
    }

    // MARK: Turning pages

    /// Sideways, down, or one long strip.
    var movement: PageMovement {
        get {
            if isPDF ? !pdfPaged : settings.scroll { return .scroll }
            return settings.turnsDown ? .down : .sideways
        }
        set {
            if isPDF { pdfPaged = newValue != .scroll }
            var next = settings
            if !isPDF { next.scroll = newValue == .scroll }
            if newValue != .scroll { next.turnsDown = newValue == .down }
            settings = next
        }
    }

    /// Goes to the next page (1) or the one before (-1).
    func turnPage(_ way: Int) {
        touched = Date()
        turner?.go(way, axis: movement)
    }

    /// The same for the arrow keys and the space bar, which move a long strip along too.
    func turnByKey(_ way: Int) {
        guard movement == .scroll else { return turnPage(way) }
        touched = Date()
        let options = NavigatorGoOptions(animated: settings.animatePageTurns)
        Task { [weak self] in
            guard let navigator = self?.navigator else { return }
            _ = way > 0 ? await navigator.goForward(options: options) : await navigator.goBackward(options: options)
            self?.touched = Date()
        }
    }

    // MARK: Reading aids

    /// Pages that turn by themselves, while they do.
    var handsFree: HandsFree?
    /// The book one word at a time, while it is up.
    var speedReading: SpeedReading?
    @ObservationIgnored var speedBegan: (href: String, offset: Int)?
    /// Asked for from a sheet that has yet to go.
    @ObservationIgnored var speedWaits = false
    /// Asked for with the S key.
    var speedAsked = false
    /// The ruler, while it is there, takes the up and down keys.
    @ObservationIgnored var moveRuler: ((Int) -> Void)?
    /// Told of every page read at a steady pace.
    @ObservationIgnored var pageRead: ((Int, Double) -> Void)?

    /// Another for every page; the same all along a strip.
    var pageKey: String {
        if movement == .scroll { return "scroll" }
        if isPDF { return "\(percent) \(currentPosition ?? 0)" }
        // Pages that are pictures, or whose lines run down, do not say which words they hold.
        if shown == nil { return "\(currentHref ?? "") \(location?.locations.progression ?? 0)" }
        return "\(shownHref) \(shown?.from ?? 0)"
    }

    /// How much there is to read on the screen; nil until that is known.
    var charsOnPage: Int? {
        if isPDF {
            guard let view = pdf?.pdfView, let page = view.currentPage else { return nil }
            var count = Double(pdfPagesInView.map { spokenPage(PageHref.of($0)).utf16.count }.reduce(0, +))
            if count < 2 { return Self.picture }
            // In the long strip, what counts is what one screenful holds.
            let high = view.convert(page.bounds(for: view.displayBox), from: page).height
            if movement == .scroll, high > 0 { count *= view.bounds.height / high }
            return Int(count)
        }
        guard isReflowable, let shown else { return Self.picture }
        guard shownHref == currentHref else { return nil }
        return shown.to - shown.from < 2 ? Self.picture : shown.to - shown.from
    }

    /// A page that is a picture is looked at for as long as this many characters take.
    static let picture = 600

    /// On the way to a place in the book.
    var isLanding: Bool { Date() < landingUntil }

    /// The page was moved for the reader, who is not to be taken back.
    func movedByItself() { touched = Date() }

    /// Keeps the place of the word that is up in speed reading; the page under it stays where it was.
    func saveSpeedPlace() {
        guard let speed = speedReading, let word = speed.word, speedBegan.map({ $0.href != speed.href || word.at > $0.offset }) ?? true else { return }
        let locator: Locator, fraction: Double
        if isPDF {
            guard let number = PageHref.number(speed.href), let here = location, let count = pageCount else { return }
            fraction = Double(number - 1) / Double(max(1, count))
            locator = Locator(href: here.href, mediaType: here.mediaType,
                              locations: .init(fragments: [PageHref.of(number)], progression: fraction, totalProgression: fraction, position: number))
        } else {
            guard let pages, let chapter = pages.chapter(speed.href), var near = about(speed.href, word.at) else { return }
            let before = pages.chapters.prefix { $0.first < chapter.first }.reduce(0) { $0 + $1.chars }
            let all = pages.chapters.reduce(0) { $0 + $1.chars }
            fraction = min(1, Double(before + word.at) / Double(max(1, all)))
            near.locations.totalProgression = fraction
            locator = near
        }
        guard let text = try? locator.jsonString(), var json = JSON(text: text) else { return }
        if !isPDF { json = withTextOffset(json, word.at) }
        save(json, fraction, false)
    }

    /// The next page, or the next chapter of a strip; false at the end of the book.
    func goOn() -> Bool {
        if let view = pdf?.pdfView {
            guard movement != .scroll, view.canGoToNextPage else { return false }
        } else {
            let last = publication?.readingOrder.last.map { ChapterFile.same($0.href, currentHref ?? "") } ?? true
            let foot = movement == .scroll || shown.map { $0.to >= $0.total - 1 } ?? (percent >= 0.999)
            if last, foot { return false }
        }
        turnByKey(1)
        return true
    }

    /// What scrolls, where the book is one long strip.
    var strip: UIScrollView? {
        guard let view = navigator?.view else { return nil }
        let middle = CGPoint(x: view.bounds.midX, y: view.bounds.midY)
        func find(in parent: UIView) -> UIScrollView? {
            for each in parent.subviews.reversed() where !each.isHidden && each.convert(each.bounds, to: view).contains(middle) {
                if let web = each as? WKWebView { return web.scrollView }
                if isPDF, let scroll = each as? UIScrollView { return scroll }
                if let found = find(in: each) { return found }
            }
            return nil
        }
        return find(in: view)
    }

    private func setUpTurning(of navigator: any UIViewController & VisualNavigator) {
        let turner = PageTurner(page: navigator.view) { [weak self] way in await self?.stepPage(way) ?? false }
        turner.dragAxis = { [weak self] in
            guard let self, !self.isDrawing else { return nil }
            switch self.movement {
            case .scroll: return nil
            // Readium slides the pages of an EPUB under the finger itself.
            case .sideways: return self.isPDF || [.curl, .fade].contains(self.turnStyle) ? .sideways : nil
            case .down: return .down
            }
        }
        // Down is down: a finger going sideways over such a page moves nothing.
        turner.onlyDown = { [weak self] in
            guard let self, !self.isDrawing, self.movement != .sideways else { return false }
            // Lines that run down the page are scrolled sideways.
            guard self.movement == .scroll, let strip = self.strip else { return true }
            return strip.contentSize.width <= strip.bounds.width + 1
        }
        turner.strip = { [weak self] in
            guard let self, !self.isPDF, self.movement == .scroll else { return nil }
            return self.strip
        }
        turner.pastTheEnd = { [weak self] way in self?.turnByKey(way) }
        turner.rightToLeft = { [weak self] in self?.isRightToLeft ?? false }
        turner.style = { [weak self] in self?.turnStyle ?? .none }
        turner.background = { [weak self] in self?.pageBackground ?? .systemBackground }
        turner.hasPage = { [weak self] way in
            guard let view = self?.pdf?.pdfView else { return true }
            return way > 0 ? view.canGoToNextPage : view.canGoToPreviousPage
        }
        turner.mayDrag = { [weak self] way, point in self?.mayDragPage(way, from: point) ?? false }
        self.turner = turner
    }

    /// Nothing moves for someone who has asked the device for less of that; fading is no movement.
    private var turnStyle: TurnStyle {
        settings.turnStyle != .fade && UIAccessibility.isReduceMotionEnabled ? .none : settings.turnStyle
    }

    private var isRightToLeft: Bool {
        pdf?.pdfView?.displaysRTL ?? (navigator?.presentation.readingProgression == .rtl)
    }

    private func stepPage(_ way: Int) async -> Bool {
        if let view = pdf?.pdfView {
            guard way > 0 ? view.canGoToNextPage : view.canGoToPreviousPage else { return false }
            if way > 0 { view.goToNextPage(nil) } else { view.goToPreviousPage(nil) }
            // A moment to be drawn before it is uncovered.
            try? await Task.sleep(for: .milliseconds(40))
            return true
        }
        // On the way to a place, the page turned is the one there.
        let going = landing
        for _ in 0..<160 where landing != nil && landing == going { try? await Task.sleep(for: .milliseconds(60)) }
        // Another place was asked for since: the turn was of the page before that.
        if going != nil, landing != nil, landing != going { return false }
        guard let epub else { return false }
        let options = NavigatorGoOptions(animated: false)
        func step() async -> Bool { way > 0 ? await epub.goForward(options: options) : await epub.goBackward(options: options) }
        var moved = await step()
        // Still settling from something else, Readium refuses a turn. The reader's is not lost for that.
        for _ in 0..<6 where !moved && !isAtEnd(way) {
            try? await Task.sleep(for: .milliseconds(120))
            moved = await step()
        }
        trace("turned \(way): \(moved)")
        if moved {
            // It was asked for some time ago. What kept the page in its place meanwhile is not to undo it.
            turned = Date()
            touched = turned
            tellAgain()
            keepPage(after: 0.06)
        }
        return moved
    }

    /// For some seconds after a place was gone to, Readium may still be busy with that, and go
    /// there again when the reader has turned on already. The page they turned to is kept then.
    fileprivate func keepPage(after wait: Double) {
        keeping?.cancel()
        guard isReflowable, movement != .scroll, Date().timeIntervalSince(landed) < 8 else { return }
        let done = Date()
        keeping = Task { [weak self] in
            try? await Task.sleep(for: .seconds(wait))
            // The page has come to rest when it says the same twice.
            guard let first = await self?.pageHere() else { return }
            try? await Task.sleep(for: .milliseconds(150))
            guard let self, let page = await self.pageHere(), page.from == first.from, page.to > page.from else { return }
            let href = self.currentHref
            for _ in 0..<12 {
                // Touched again, on the way elsewhere, or in another chapter: not a matter of this page any more.
                @MainActor func isOver() -> Bool { Task.isCancelled || self.touched > done || self.landing != nil || self.currentHref != href }
                try? await Task.sleep(for: .milliseconds(200))
                if isOver() { return }
                guard let now = await self.layout(around: page.from), !isOver() else { return }
                guard now.away != 0 else { continue }
                self.trace("kept at \(page.from)")
                _ = await self.showText(at: page.from)
                self.stood = nil
            }
        }
    }
    private func pageHere() async -> ShownText? {
        guard let text = await answer(to: "window.earmark ? earmark.here() : ''") as? String else { return nil }
        return try? JSONDecoder().decode(ShownText.self, from: Data(text.utf8))
    }
    @ObservationIgnored private var keeping: Task<Void, Never>?
    /// When the words of a place gone to last came on the screen.
    @ObservationIgnored private var landed = Date.distantPast
    /// When a page was last turned, and since when a place is being gone to that is not there yet.
    @ObservationIgnored private var turned = Date.distantPast
    @ObservationIgnored private var landing: Date?

    /// There is no page to turn to this way, as far as is known.
    private func isAtEnd(_ way: Int) -> Bool {
        guard let order = publication?.readingOrder, let href = currentHref, let end = way > 0 ? order.last : order.first else { return true }
        guard ChapterFile.same(end.href, href) else { return false }
        guard let shown, shownHref == href else { return true }
        return way > 0 ? shown.to >= shown.total - 1 : shown.from <= 1
    }

    @ObservationIgnored private var telling: Task<Void, Never>?
    /// The page tells where it stands when it scrolls, and WebKit now and then keeps that from it
    /// while the page is hidden under the one being turned. So it is made to tell again: the same
    /// place twice is no news to Readium.
    private func tellAgain() {
        telling?.cancel()
        telling = Task { [weak self] in
            for wait in [500, 1200, 2500] {
                try? await Task.sleep(for: .milliseconds(wait))
                guard !Task.isCancelled else { return }
                _ = await self?.epub?.evaluateJavaScript(Self.tellPlace)
                // Forth and straight back again is no news to Readium, which says nothing; the
                // words may have been looked up in between, and are those of the other page.
                if !Task.isCancelled { self?.look() }
            }
        }
    }

    /// Readium's own script answers a scroll with the next frame that is drawn, and WebKit may
    /// draw none for a page it takes to be hidden: then nobody hears that the page was turned.
    /// So the place is told at once, in the same message, and the event is for what else listens.
    private static let tellPlace = """
    (() => {
      const all = document.scrollingElement, look = getComputedStyle(document.documentElement);
      const strip = look.getPropertyValue('--USER__view').trim() === 'readium-scroll-on' && !look.writingMode.startsWith('vertical');
      const long = !all ? 0 : strip ? all.scrollHeight : all.scrollWidth;
      const told = window.webkit && webkit.messageHandlers && webkit.messageHandlers.progressionChanged;
      if (told && long > 0 && !(window.readium && readium.isFixedLayout)) {
        const at = strip ? Math.max(0, window.scrollY) : Math.abs(window.scrollX);
        told.postMessage({ first: at / long, last: (at + (strip ? window.innerHeight : window.innerWidth)) / long });
      }
      window.dispatchEvent(new Event('scroll'));
    })()
    """

    private func mayDragPage(_ way: Int, from point: CGPoint) -> Bool {
        // The ends of selected text are dragged to select more.
        func near(_ box: CGRect?) -> Bool { box.map { !$0.isEmpty && $0.insetBy(dx: -36, dy: -36).contains(point) } ?? false }
        if host?.isOnBrightnessEdge(point) == true, movement == .down { return false }
        guard let pdf else { return !near(epub?.currentSelection?.frame) }
        guard let view = pdf.pdfView else { return false }
        // A page zoomed into is moved about, not turned.
        guard view.scaleFactor <= view.scaleFactorForSizeToFit * 1.05 else { return false }
        if let selected = view.currentSelection {
            for page in selected.pages where near(view.convert(view.convert(selected.bounds(for: page), from: page), to: pdf.view)) { return false }
        }
        return true
    }

    /// Where the printing is on each page; nil until it has been looked for.
    @ObservationIgnored private var pageInks: [PageTrim.Box?]?
    @ObservationIgnored private var trimTask: Task<Void, Never>?
    private var showsWholePages: Bool { isDrawing || !settings.trimsPDF }

    /// Looks for the empty edges of the pages, once, away from the main thread.
    private func measureEdges() {
        guard isPDF, settings.trimsPDF, trimTask == nil else { return }
        let file = file
        trimTask = Task { [weak self] in
            let inks = await Task.detached(priority: .userInitiated) { PDFEdges.measure(file) }.value
            guard !Task.isCancelled, let self else { return }
            self.pageInks = inks
            self.applyTrim()
        }
    }

    /// Shows the pages with or without their empty edges. The page's own box
    /// stays as it is, as highlights and drawings are placed by it.
    private func applyTrim() {
        guard let view = pdf?.pdfView, let document = view.document else { return }
        let whole = showsWholePages || pageInks == nil
        guard !whole || view.displayBox != .cropBox else { return }
        if let pageInks, !whole {
            for (index, part) in PageTrim.boxes(for: pageInks).enumerated() {
                guard let page = document.page(at: index) else { continue }
                let box = page.bounds(for: .cropBox)
                // A drawing covers its page from corner to corner, so its page is left whole.
                let part = page.rotation != 0 || ink?.hasDrawing(on: index) == true ? .whole : part
                page.setBounds(CGRect(x: box.minX + part.left * box.width, y: box.minY + (1 - part.bottom) * box.height,
                                      width: part.width * box.width, height: part.height * box.height), for: .trimBox)
            }
        }
        let page = view.currentPage
        view.displayBox = whole ? .cropBox : .trimBox
        view.layoutDocumentView()
        if pdfPaged {
            // Readium fits the page to the screen when it hears this.
            NotificationCenter.default.post(name: .PDFViewVisiblePagesChanged, object: view)
        } else {
            view.scaleFactor = view.scaleFactorForSizeToFit
        }
        if let page { view.go(to: page) }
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

    /// The same, asked for by the reader.
    func visitPDFPage(_ index: Int) {
        leaving()
        goToPDFPage(index)
    }

    func goToPDFPage(_ index: Int) {
        guard let view = pdf?.pdfView, let page = view.document?.page(at: index) else { return }
        view.go(to: page)
    }
    /// The chapter file and how far through its text the page on screen begins.
    var place: (href: String, progression: Double)? {
        // A PDF's map counts in pages.
        if isPDF { return currentPosition.map { (PageHref.of($0), 0) } }
        guard let locator = location, let progression = locator.locations.progression else { return nil }
        if let shown, shown.total > 0, shownHref == locator.href.string { return (shownHref, Double(shown.from) / Double(shown.total)) }
        return (locator.href.string, progression)
    }
    /// How far through the chapter's text the page on screen ends.
    var placeUntil: Double? {
        if isPDF { return 1 }
        guard let shown, shown.total > 0, shownHref == currentHref else { return nil }
        return Double(shown.to) / Double(shown.total)
    }

    // MARK: The text on the screen

    /// Asked of the script in the page after every move.
    private var shown: ShownText?
    private var shownHref = ""
    @ObservationIgnored private var shownFor: Locator?
    @ObservationIgnored private var lookTask: Task<Void, Never>?
    /// The page breaks, and the counting of places, are the web reader's own code.
    private static let script: String? = Bundle.module.url(forResource: "inpage", withExtension: "js", subdirectory: "Scripts")
        .flatMap { try? String(contentsOf: $0, encoding: .utf8) }
    /// Readium holds a chapter to be loaded once it has drawn a frame, and takes no
    /// other move until then. WebKit draws none in a view it thinks is out of sight,
    /// which now and then is the very chapter being gone to, and the book was stuck.
    /// So a frame that does not come is made up for by the clock.
    private static let framesWithoutScreen = """
    (() => {
      const ask = window.requestAnimationFrame.bind(window), drop = window.cancelAnimationFrame.bind(window), late = new Map();
      window.requestAnimationFrame = (then) => {
        const id = ask((at) => { clearTimeout(late.get(id)); late.delete(id); then(at); });
        late.set(id, setTimeout(() => { drop(id); late.delete(id); then(performance.now()); }, 400));
        return id;
      };
      window.cancelAnimationFrame = (id) => { clearTimeout(late.get(id)); late.delete(id); drop(id); };
    })()
    """
    private var isReflowable: Bool { publication?.metadata.layout != .fixed && !isPDF }

    func navigator(_ navigator: EPUBNavigatorViewController, setupUserScripts userContentController: WKUserContentController) {
        userContentController.addUserScript(WKUserScript(source: Self.framesWithoutScreen, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        guard isReflowable, let script = Self.script else { return }
        if settings.earmarkTitles, let cover {
            userContentController.addUserScript(WKUserScript(source: "window.earmarkTitles={light:'\(cover.heading)',dark:'\(cover.accent)'}",
                                                             injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        userContentController.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
        // A chapter can be loaded anew without the place changing, and comes back without its marking.
        userContentController.addUserScript(WKUserScript(source: "window.webkit.messageHandlers.earmarkLoaded.postMessage('')",
                                                         injectionTime: .atDocumentEnd, forMainFrameOnly: true))
        let listener = LoadedListener { [weak self] in self?.chapterLoaded() }
        userContentController.add(listener, name: "earmarkLoaded")
        letGoOfOldPages()
        listening.append((userContentController, listener))
        #if DEBUG
        ReaderDebug.watchLoading(userContentController)
        #endif
    }

    /// WebKit keeps whoever listens to a page, and what goes with it, until the
    /// listening is stopped: done for every chapter that is no longer there.
    @ObservationIgnored private var listening: [(page: WKUserContentController, by: LoadedListener)] = []
    private func letGoOfOldPages(all: Bool = false) {
        listening.removeAll { page, listener in
            guard all || listener.pageIsGone else { return false }
            page.removeAllScriptMessageHandlers()
            return true
        }
    }

    private func look() {
        guard isReflowable, let epub, let locator = location else { return }
        lookTask?.cancel()
        lookTask = Task { [weak self] in
            // Once now, and once more when a chapter that has only just arrived has settled.
            // On a slow device it may not answer yet; it is asked until it has, or the page
            // would go uncounted and what was missed unmarked until the next turn.
            var answers = 0
            for wait in [60, 400, 600, 1000, 2000, 3000, 4000, 6000, 10000, 15000] where answers < 2 {
                try? await Task.sleep(for: .milliseconds(wait))
                guard !Task.isCancelled else { return }
                guard case .success(let answer) = await epub.evaluateJavaScript("window.earmark ? earmark.here() : ''"),
                      let text = answer as? String, !text.isEmpty,
                      let found = try? JSONDecoder().decode(ShownText.self, from: Data(text.utf8)),
                      !Task.isCancelled, let self else { continue }
                self.timePage(found, href: locator.href.string)
                self.trace("shows \(found.from)..<\(found.to)")
                self.shown = found
                self.shownHref = locator.href.string
                self.shownFor = locator
                if self.heldBack {
                    self.takeHeldBack()
                    if !self.heldBack { self.saveSoon() }
                }
                await self.paintMissed()
                await self.paintNames()
                answers += 1
                // The words are those of the page, but the place may be one from before it got
                // here: then this brings the right one. The same place again is no news.
                guard !Task.isCancelled else { return }
                _ = await epub.evaluateJavaScript(Self.tellPlace)
            }
        }
    }

    /// Shows the page with one character of a chapter's text on it.
    /// - Parameter opening: the book was only just opened, at about this place.
    ///   It is on its way there, so it is not sent to the chapter again: that
    ///   would be by a guess, and before the pages are counted a bad one.
    func land(href: String, offset: Int, opening: Bool = false) {
        if isPDF {
            if let page = PageHref.number(href) { goToPDFPage(page - 1) }
            return
        }
        // The book is ready a moment before its saved place is gone to: a reader who
        // has already jumped or turned a page meanwhile is not taken back.
        if opening, jumpTask != nil || touched != .distantPast { return }
        jumpTask?.cancel()
        if !opening { restoreTarget = nil }
        // A page that is a picture is all of its chapter: there are no words to look for on it.
        guard isReflowable else {
            goal = nil
            guard let near = about(href, offset) else { return }
            jumpTask = Task { [weak self] in
                for _ in 0..<12 {
                    guard !Task.isCancelled, let self, let epub = self.epub else { return }
                    if await self.ask(epub, { await $0.go(to: near) }) != false { return }
                    try? await Task.sleep(for: .milliseconds(250))
                }
            }
            return
        }
        landingUntil = Date().addingTimeInterval(8)
        let since = Date()
        goal = about(href, offset).map { (href, $0.locations.progression ?? 0, since) }
        landing = since
        keeping?.cancel()
        jumpTask = Task { [weak self] in
            defer {
                if self?.landing == since { self?.landing = nil }
                self?.arrived(since)
            }
            guard let self, self.epub != nil else { return }
            // The chapter may still be loading; the script answers once it is there.
            var landed = false
            var sent: Date?
            var reopened = false
            var began = Date()
            @MainActor func reopen() {
                guard let near = self.about(href, offset) else { return }
                reopened = true
                self.reopenPages(at: near)
                self.landingUntil = Date().addingTimeInterval(12)
                began = Date()
            }
            while !landed, Date().timeIntervalSince(began) < 25 {
                if Task.isCancelled { return }
                if self.turned > since { break }
                if self.isIn(href) {
                    landed = await self.showText(at: offset)
                    // The chapter's page never came to life: a new one does.
                    if !landed, !reopened, Date().timeIntervalSince(began) > 8 { reopen() }
                } else if !opening, !reopened, sent.map({ Date().timeIntervalSince($0) > 5 }) ?? true {
                    guard let near = self.about(href, offset) else { return }
                    // A page view still settling refuses a move, so it is asked again. One that took
                    // it and is still elsewhere some seconds on is stuck, or has undone the move:
                    // asked again it could wait for ever, so the pages are opened anew.
                    var taken = false
                    if sent == nil {
                        for _ in 0..<12 where !taken {
                            guard !Task.isCancelled, let epub = self.epub else { return }
                            guard let answer = await self.ask(epub, { await $0.go(to: near) }) else { break }
                            taken = answer
                            if !taken { try? await Task.sleep(for: .milliseconds(250)) }
                        }
                    }
                    if Task.isCancelled { return }
                    if !taken { reopen() }
                    sent = Date()
                }
                if !landed { try? await Task.sleep(for: .milliseconds(150)) }
            }
            self.landingUntil = .distantPast
            if self.landing == since { self.landing = nil }
            guard landed else { return }
            self.landed = Date()
            // A chapter still settling can fall back to its start after that, or be
            // laid out anew (its typeface came late), which leaves other words here.
            // Or Readium, still busy with an earlier move, goes on with that. Until the
            // reader has touched the page, it was not them who went elsewhere.
            // It is over once the words have stayed on the screen for some seconds.
            let done = Date()
            var held = 0, elsewhere = 0
            while held < 10, Date().timeIntervalSince(done) < 20 {
                try? await Task.sleep(for: .milliseconds(350))
                if Task.isCancelled { return }
                guard self.touched < done else { return }
                guard self.isIn(href) else {
                    held = 0
                    elsewhere += 1
                    if elsewhere == 6, !reopened { reopen() }
                    continue
                }
                // No answer: the chapter is being loaded anew.
                guard let now = await self.layout(around: offset) else {
                    held = 0
                    continue
                }
                if Task.isCancelled { return }
                guard self.touched < done else { return }
                held += 1
                if now.away != 0 {
                    held = 0
                    self.trace("brought back to \(offset)")
                    _ = await self.showText(at: offset)
                    // The voice is not to take this for the reader's turning.
                    self.stood = nil
                }
                // Readium hears nothing of a move made while it still counts the chapter as
                // loading, and would show and save the chapter's beginning as the place. The
                // page is on show, so it is made to say again where it stands.
                // Or it does say the beginning, with words from further on the screen.
                if now.away == 0, self.shownHref == href, let shown = self.shown,
                   offset < shown.from || offset >= shown.to || self.saysBeginning(over: shown) {
                    held = min(held, 5)
                    _ = await self.epub?.evaluateJavaScript(Self.tellPlace)
                }
            }
        }
    }

    /// A place in a chapter by its share of the text: near the words, not yet on them.
    private func about(_ href: String, _ offset: Int) -> Locator? {
        guard let link = publication?.readingOrder.first(where: { ChapterFile.same($0.href, href) }) else { return nil }
        let chars = pages?.chapter(href)?.chars ?? 0
        return Locator(href: link.url(), mediaType: link.mediaType ?? .xhtml,
                       locations: .init(progression: chars > 0 ? min(1, Double(offset) / Double(chars)) : 0))
    }

    /// Readium's place is the chapter's first page, though the words on the screen are not its first.
    private func saysBeginning(over shown: ShownText) -> Bool {
        (location?.locations.progression ?? 0) == 0 && shown.from > 2 * (shown.to - shown.from)
    }

    /// When a finger or a key last did something to the page.
    @ObservationIgnored fileprivate(set) var touched = Date.distantPast

    private func isIn(_ href: String) -> Bool { location.map { ChapterFile.same($0.href.string, href) } == true }

    /// The size of the chapter as it is laid out now, and how many pages off some words are.
    private func layout(around offset: Int) async -> Stand? {
        let script = """
        (() => {
          const stand = window.earmark ? earmark.away(\(offset)) : '', all = document.scrollingElement;
          return stand && all ? JSON.stringify({ away: JSON.parse(stand).away, at: all.scrollWidth + all.scrollHeight }) : '';
        })()
        """
        guard let json = await answer(to: script) as? String else { return nil }
        return try? JSONDecoder().decode(Stand.self, from: Data(json.utf8))
    }

    /// While a page is being gone to, the voice does not ask for another.
    @ObservationIgnored private var landingUntil = Date.distantPast

    private func showText(at offset: Int) async -> Bool {
        await answer(to: "window.earmark ? earmark.goTo(\(offset)) : false") as? Bool == true
    }

    /// What a script in the page answers, or nil if it takes seconds: Readium keeps
    /// it waiting for the chapter to load, for ever if that never happens.
    private func answer(to script: String) async -> Any? {
        guard let epub else { return nil }
        final class Reply { var value: Any?; var came = false }
        let reply = Reply()
        Task { @MainActor in
            if case .success(let value) = await epub.evaluateJavaScript(script) { reply.value = value }
            reply.came = true
        }
        for _ in 0..<150 {
            if reply.came || Task.isCancelled { break }
            try? await Task.sleep(for: .milliseconds(20))
        }
        return reply.value
    }

    // MARK: The voice

    /// Whether the pages turn with the audiobook playing over the book: false
    /// once the reader has turned away from the page being read out.
    private(set) var following = true
    /// The sentence being read out; nil while nothing is.
    private(set) var spoken: SpokenSentence?
    @ObservationIgnored private var voiceTask: Task<Void, Never>?
    @ObservationIgnored private var voiceAsked = Date.distantPast
    @ObservationIgnored private var lastFollow = Date.distantPast
    /// Where the chapter stood when the voice was last heard: a change that was not ours is the reader's.
    @ObservationIgnored private var stood: (href: String, at: Int)?

    private struct Stand: Decodable {
        /// How many pages ahead the words are.
        var away: Int
        var at: Int
    }

    /// Whether the audiobook is over the book, also while it says what is not in the text.
    @ObservationIgnored private var voiceIsUp = false

    /// Told of every step of the voice, with nil where its words are not in
    /// the book: marks the sentence, and turns to its page when the voice gets there.
    func follow(_ sentence: SpokenSentence?, at ms: Int64, playing: Bool) {
        if !playing { voiceIsUp = false }
        if isPDF { return followInPDF(sentence) }
        guard isReflowable, let epub else { return }
        guard let sentence else {
            guard spoken != nil else { return }
            spoken = nil
            stood = nil
            Task { _ = await epub.evaluateJavaScript("window.earmark && earmark.wash('voice', 0, 0)") }
            return
        }
        beginVoice()
        spoken = sentence
        // A chapter let go before it had loaded never answers; the voice does not wait for it for ever.
        guard voiceTask == nil || Date().timeIntervalSince(voiceAsked) > 4 else { return }
        let asked = Date()
        voiceAsked = asked
        voiceTask = Task { [weak self] in
            await self?.keepUp(with: sentence.text, character: sentence.character(at: ms))
            if self?.voiceAsked == asked { self?.voiceTask = nil }
        }
    }

    /// Marks the word being said, over its sentence; nil for none.
    func mark(_ word: SpokenWord?) {
        guard isReflowable, let epub else { return }
        let here = word.map { said in currentHref.map { ChapterFile.same($0, said.href) } == true } ?? false
        Task { _ = await epub.evaluateJavaScript("window.earmark && earmark.word(\(here ? word!.at : -1))") }
    }

    private func beginVoice() {
        guard !voiceIsUp else { return }
        voiceIsUp = true
        following = true
        // The book may only just have opened, on its way to this very page.
        lastFollow = Date()
    }

    /// The same in a PDF, whose map says where on the page the words are.
    private func followInPDF(_ sentence: SpokenSentence?) {
        guard let sentence else {
            guard spoken != nil else { return }
            spoken = nil
            stood = nil
            return paintPDF()
        }
        beginVoice()
        let isNew = spoken?.text != sentence.text
        spoken = sentence
        if isNew { paintPDF() }
        guard let target = PageHref.number(sentence.text.href), let here = pdfPageIndex.map({ $0 + 1 }) else { return }
        let settled = Date().timeIntervalSince(lastFollow) > 1.5
        let moved = stood.map { $0.at != here } ?? false
        stood = ("", here)
        let onPage = pdfPagesInView.contains(target)
        if !following {
            if onPage, settled { following = true }
            return
        }
        guard settled, !onPage else { return }
        if moved {
            following = false
            return
        }
        lastFollow = Date()
        goToPDFPage(target - 1)
        stood = nil
    }

    /// The pages on the screen, counted from 1: one, two side by side, or parts of several.
    private var pdfPagesInView: Set<Int> {
        guard let view = pdf?.pdfView, let document = view.document else { return [] }
        let pages = pdfPaged && !pdfSpread ? [] : view.visiblePages
        return Set((pages + [view.currentPage].compactMap { $0 }).map { document.index(for: $0) + 1 })
    }

    /// Where the words are on a PDF's pages, once the book and its audiobook are lined up.
    @ObservationIgnored var map: AlignmentMap? {
        didSet { if isPDF { paintPDF() } }
    }
    @ObservationIgnored private var washes: [(page: PDFPage, mark: PDFAnnotation)] = []

    /// Washes what was missed, and over it the sentence being said, in the colours of the other readers.
    private func paintPDF() {
        for (page, mark) in washes { page.removeAnnotation(mark) }
        washes = []
        guard let document = pdf?.pdfView?.document else { return }
        var parts: [(page: Int?, boxes: [PageBox], tint: UIColor)] = []
        let byDevice = map == nil || aloud.map { $0.status != .off } == true
        if let map {
            parts = missed.map { (PageHref.number($0.href), map.boxes(of: $0), UIColor(red: 0.29, green: 0.64, blue: 0.59, alpha: 0.3)) }
            if !byDevice, let text = spoken?.text {
                parts.append((PageHref.number(text.href), map.boxes(of: text), UIColor(red: 0.96, green: 0.72, blue: 0.24, alpha: 0.45)))
            }
        }
        if let foundOnScan { parts.append((foundOnScan.page, foundOnScan.boxes, UIColor.systemOrange.withAlphaComponent(0.45))) }
        if byDevice, let text = spoken?.text { paintSpoken(text, in: document) }
        for (number, boxes, tint) in parts {
            guard let number, let page = document.page(at: number - 1) else { continue }
            let crop = page.bounds(for: .cropBox)
            for box in boxes.map({ $0.unturned(page.rotation) }) {
                let rect = CGRect(x: crop.minX + box.x * crop.width, y: crop.minY + (1 - box.y - box.height) * crop.height,
                                  width: box.width * crop.width, height: box.height * crop.height)
                let mark = PDFAnnotation(bounds: rect.insetBy(dx: -1, dy: -1), forType: .highlight, withProperties: nil)
                mark.color = tint
                page.addAnnotation(mark)
                washes.append((page, mark))
            }
        }
    }

    // MARK: Reading aloud with the device's voice

    /// The device's own voice, once it has been asked to read this book out.
    var aloud: ReadAloud?
    /// Where in its chapter's text the page on screen begins, when that is known.
    var shownOffset: Int? { shownHref == currentHref ? shown?.from : nil }
    var shownRange: Range<Int>? { shown.flatMap { shownHref == currentHref && $0.to > $0.from ? $0.from..<$0.to : nil } }
    func pagesInChapter(_ href: String) -> Int { pages?.chapter(href)?.chars ?? 0 }

    /// A PDF page's text for the voice, or what was read off its picture.
    func spokenPage(_ href: String) -> String {
        guard let number = PageHref.number(href), let page = pdf?.pdfView?.document?.page(at: number - 1) else { return "" }
        let text = page.string ?? ""
        if text.contains(where: { !$0.isWhitespace }) {
            var lines: [SpeechText.Line] = []
            var at = 0
            for line in text.split(separator: "\n", omittingEmptySubsequences: false) {
                let count = line.utf16.count
                if line.contains(where: { !$0.isWhitespace }), let bounds = page.selection(for: NSRange(location: at, length: count))?.bounds(for: page) {
                    lines.append(.init(from: at, to: at + count, y: bounds.minY, size: bounds.height, right: bounds.maxX))
                }
                at += count + 1
            }
            return SpeechText.flowing(text, lines: lines)
        }
        guard let read = scan?.pages.first(where: { $0.page == number }) else { return "" }
        var at = 0
        let lines = read.lines.map { line in
            defer { at += line.text.utf16.count + 1 }
            return SpeechText.Line(from: at, to: at + line.text.utf16.count, y: 1 - line.box.y - line.box.height, size: line.box.height, right: line.box.x + line.box.width)
        }
        return SpeechText.flowing(read.lines.map(\.text).joined(separator: "\n"), lines: lines)
    }

    /// Marks what the device's voice is saying on a PDF's page.
    private func paintSpoken(_ text: Passage, in document: PDFKit.PDFDocument) {
        guard let number = PageHref.number(text.href), let page = document.page(at: number - 1) else { return }
        let crop = page.bounds(for: .cropBox)
        var rects = page.selection(for: NSRange(location: text.from, length: text.to - text.from))?.selectionsByLine().map { $0.bounds(for: page) } ?? []
        if rects.isEmpty, let scan = scan?.pages.first(where: { $0.page == number }) {
            rects = scan.boxes(from: text.from, to: text.to).map { $0.unturned(page.rotation) }.map { box in
                CGRect(x: crop.minX + box.x * crop.width, y: crop.minY + (1 - box.y - box.height) * crop.height,
                       width: box.width * crop.width, height: box.height * crop.height)
            }
        }
        for rect in rects where rect.width > 0 {
            let mark = PDFAnnotation(bounds: rect.insetBy(dx: -1, dy: -1), forType: .highlight, withProperties: nil)
            mark.color = UIColor(red: 0.96, green: 0.72, blue: 0.24, alpha: 0.45)
            page.addAnnotation(mark)
            washes.append((page, mark))
        }
    }

    /// How many lines are washed with colour on a page, counted from 1.
    func washCount(onPage number: Int) -> Int {
        washes.filter { pdf?.pdfView?.document?.index(for: $0.page) == number - 1 }.count
    }

    private func keepUp(with text: Passage, character: Int) async {
        guard let epub, let here = currentHref else { return }
        let onChapter = ChapterFile.same(here, text.href)
        let script = "window.earmark ? (earmark.wash('voice', \(onChapter ? text.from : 0), \(onChapter ? text.to : 0)), earmark.away(\(onChapter ? character : 0))) : ''"
        guard case .success(let answer) = await epub.evaluateJavaScript(script), let json = answer as? String,
              let stand = try? JSONDecoder().decode(Stand.self, from: Data(json.utf8)), spoken != nil, Date() > landingUntil else { return }
        let settled = Date().timeIntervalSince(lastFollow) > 1.5
        let moved = stood.map { $0.href != here || $0.at != stand.at } ?? false
        stood = (here, stand.at)
        let onPage = onChapter && stand.away == 0
        if !following {
            // Back on the voice's own page, by turning or by its catching up: go along with it again.
            if onPage, settled { following = true }
            return
        }
        guard settled, !onPage else { return }
        if moved {
            following = false
            return
        }
        lastFollow = Date()
        land(href: text.href, offset: character)
        // Where that leads is not the reader's doing.
        stood = nil
    }

    /// Back to the page being read out.
    func returnToVoice() {
        following = true
        guard let spoken else { return }
        lastFollow = Date()
        land(href: spoken.text.href, offset: spoken.text.from)
        stood = nil
    }

    /// "What did I miss?": what was said in the last minutes, marked in the book until put away.
    var missed: [Passage] = [] {
        didSet { Task { await paintMissed() } }
    }

    @ObservationIgnored private var loadedTask: Task<Void, Never>?

    /// A chapter file has loaded: the one being read, or one beside it made ready.
    private func chapterLoaded() {
        guard !missed.isEmpty else { return }
        loadedTask?.cancel()
        loadedTask = Task { [weak self] in
            // Again a little later, by when it is certainly the chapter on the screen.
            for wait in [0, 500, 1500] {
                try? await Task.sleep(for: .milliseconds(wait))
                guard !Task.isCancelled else { return }
                await self?.paintMissed()
            }
        }
    }

    private func paintMissed() async {
        if isPDF { return paintPDF() }
        guard isReflowable, let epub, let here = currentHref else { return }
        let part = missed.first { ChapterFile.same($0.href, here) }
        _ = await epub.evaluateJavaScript("window.earmark && earmark.wash('missed', \(part?.from ?? 0), \(part?.to ?? 0))")
    }

    // MARK: How long is left

    private static let paceKey = "reader.pace"
    /// How fast this person reads, from the pages they turn one after another.
    private var pace: ReadingPace = UserDefaults.standard.data(forKey: ReaderModel.paceKey)
        .flatMap { try? JSONDecoder().decode(ReadingPace.self, from: $0) } ?? ReadingPace()
    /// Since when the page on the screen has been there.
    @ObservationIgnored private var pageSince: Date?

    /// Takes the time of the page just left, when this is the one after it.
    private func timePage(_ now: ShownText, href: String) {
        defer { if pageSince == nil { pageSince = Date() } }
        guard let before = shown, let since = pageSince else { return }
        let sameFile = shownHref == href
        // The same page measured again as it settled.
        if sameFile, abs(now.from - before.from) <= 40 { return }
        pageSince = nil
        let next = sameFile ? abs(now.from - before.to) <= 40 : now.from <= 40 && before.to >= before.total - 40
        guard next, spoken == nil, handsFree == nil else { return }
        let chars = before.to - before.from, ms = Date().timeIntervalSince(since) * 1000
        guard pace.read(chars: chars, ms: ms) else { return }
        pageRead?(chars, ms)
        if let data = try? JSONEncoder().encode(pace) { UserDefaults.standard.set(data, forKey: Self.paceKey) }
    }

    /// Time with the book out of sight is not reading.
    func putDown() { pageSince = nil }

    private var charsLeftInFile: Int? {
        guard let shown, shownHref == currentHref else { return nil }
        return max(0, shown.total - shown.from)
    }

    /// Nil where several chapters share a file: its end says nothing about the chapter.
    var timeLeftInChapter: String? {
        guard let chars = charsLeftInFile, let shown, let here else { return nil }
        // Until the book has been read through, it is not known where in a shared file the next chapter begins.
        if pages == nil, contents.filter({ entryPlaces[$0.id]?.file == here.file }).count > 1 { return nil }
        let left = nextEntryOffset.map { max(0, $0 - shown.from) } ?? chars
        return ReadingPace.left(ms: pace.time(for: left), in: "chapter")
    }

    var timeLeftInBook: String? { msLeftInBook.flatMap { ReadingPace.left(ms: $0, in: "book") } }
    private var msLeftInBook: Double? {
        guard let chars = charsLeftInFile, let href = currentHref, let pages,
              let index = pages.chapters.firstIndex(where: { ChapterFile.same($0.href, href) }) else { return nil }
        let after = pages.chapters[(index + 1)...].reduce(0) { $0 + $1.chars }
        return pace.time(for: chars + after)
    }

    // MARK: Who is who, and what happened

    /// A name in the text that was asked about.
    var askedAbout: CompanionView?
    /// There is something known, or somebody to ask.
    @ObservationIgnored var canAskNames = false
    /// What is known of the people in this book.
    var notes: BookNotes? {
        didSet { if notes != oldValue { paintNamesSoon() } }
    }
    /// People in it are known, and can be underlined.
    var hasNames: Bool { isReflowable && notes?.names.isEmpty == false }
    /// There are underlined names in the chapter on the screen.
    @ObservationIgnored private var namesUnderlined = false

    func paintNamesSoon() { Task { await paintNames() } }

    /// Underlines the people met so far, where the chapter on the screen names them.
    private func paintNames() async {
        guard isReflowable, let epub, hasNames || namesUnderlined else { return }
        var marks: [BookNotes.NameMark] = []
        if ReadingAids.shared.names, let notes {
            guard let here = soFar else { return }
            marks = notes.names(in: here.end)
        }
        guard let data = try? JSONEncoder().encode(marks) else { return }
        namesUnderlined = !marks.isEmpty
        _ = await epub.evaluateJavaScript("window.earmark && earmark.names(\(String(decoding: data, as: UTF8.self)))")
    }

    /// Tells who somebody is, if the finger came down on an underlined name.
    fileprivate func askAboutTapped() async -> Bool {
        struct Tapped: Decodable { let id: Int; let text: String }
        guard let epub, case .success(let answer) = await epub.evaluateJavaScript("window.earmark ? earmark.nameTapped() : ''"),
              let json = answer as? String, let name = try? JSONDecoder().decode(Tapped.self, from: Data(json.utf8)) else { return false }
        askedAbout = .who(name.text, person: name.id)
        return true
    }
    private static let whoAction = EditingAction(title: "Who's this?", action: #selector(ReaderHostController.whoIsSelection))

    /// Only for what could be a name, and only where there is an answer to be had.
    func navigator(_: SelectableNavigator, canPerformAction action: EditingAction, for selection: Selection) -> Bool {
        action != Self.whoAction || (canAskNames && NameText.name(in: selection.locator.text.highlight ?? "") != nil)
    }

    func askAboutSelection() {
        let words = pdf?.pdfView?.currentSelection?.string ?? epub?.currentSelection?.locator.text.highlight
        guard let name = words.flatMap(NameText.name) else { return }
        pdf?.pdfView?.clearSelection()
        epub?.clearSelection()
        askedAbout = .who(name)
    }

    /// How far the reader has got: a page counts as read when it is on show.
    var soFar: ReadSoFar? {
        if isPDF {
            guard let page else { return nil }
            return ReadSoFar(page: BookSpot(href: PageHref.of(page), progression: 0, percent: percent),
                             end: BookSpot(href: PageHref.of(page), progression: 1, percent: percent),
                             chapter: currentEntry.flatMap(Self.pdfPage).map { BookSpot(href: PageHref.of($0), progression: 0) })
        }
        // Without the words of the page: a picture has been seen whole, and of other
        // chapters only what comes before them is sure to have been read.
        if shown == nil, let href = currentHref {
            return ReadSoFar(page: BookSpot(href: href, progression: 0, percent: percent),
                             end: BookSpot(href: href, progression: isReflowable ? 0 : 1, percent: percent))
        }
        guard let shown, let href = currentHref, shownHref == href else { return nil }
        let begins = currentEntry.flatMap { entryPlaces[$0.id] }
        let file = begins.flatMap { place in publication?.readingOrder.indices.contains(place.file) == true ? publication?.readingOrder[place.file].href : nil }
        return ReadSoFar(page: BookSpot(href: href, offset: shown.from, percent: percent),
                         end: BookSpot(href: href, offset: shown.to, percent: percent),
                         chapter: file.map { BookSpot(href: $0, offset: begins?.offset ?? 0) })
    }

    func pageNumber(of spot: BookSpot) -> Int? {
        if isPDF { return PageHref.number(spot.href) }
        guard let href = spot.href else { return nil }
        return pages?.page(href: href, offset: offset(of: spot))
    }

    private func offset(of spot: BookSpot) -> Int {
        spot.offset ?? Int((spot.progression ?? 0) * Double(pagesInChapter(spot.href ?? "")))
    }

    func visit(_ spot: BookSpot) {
        guard let href = spot.href else { return }
        leaving()
        land(href: href, offset: offset(of: spot))
    }

    var firstWords: String? { shownHref == currentHref ? shown?.words : nil }

    /// The page that the last words on the screen are on: a wide screen holds more than one.
    fileprivate var pageAtTheEnd: Int? {
        guard let shown, shownHref == currentHref else { return nil }
        return pages?.page(href: shownHref, offset: max(shown.from, shown.to - 1))
    }

    // MARK: Page numbers

    /// Counted from the length of every chapter, once the book is open.
    private(set) var pages: PageMap?

    /// The page last gone to by its number, and where it begins.
    private var asked: (page: Int, href: String, offset: Int)?

    /// The page on the screen, counted from 1.
    var page: Int? {
        if isPDF { return currentPosition }
        guard let href = currentHref, let pages else { return nil }
        if let shown, shownHref == href {
            // A wide screen can hold more than one page. Of those it is the one that was asked for.
            if let asked, asked.href == href, asked.offset >= shown.from, asked.offset < shown.to { return asked.page }
            return pages.page(href: href, offset: shown.from)
        }
        return location?.locations.progression.flatMap { pages.page(href: href, fraction: $0) }
    }

    /// The chapter being read, by the contents list where the file itself does not say.
    var chapterNow: String? {
        if isPDF {
            return currentEntry?.title
        }
        return currentEntry?.title ?? chapterTitle
    }

    /// Where each entry of the contents begins: which file of the book, and which character of its text.
    private var entryPlaces: [Int: (file: Int, offset: Int)] = [:]
    /// The places in each file that a link can lead to, once the book has been read through.
    @ObservationIgnored private var marks: [Int: [String: Int]] = [:]

    private func placeEntries() {
        guard let publication, !isPDF else { return }
        let files = Dictionary(publication.readingOrder.enumerated().map { (ChapterFile.plain($0.element.href), $0.offset) }, uniquingKeysWith: { a, _ in a })
        var places: [Int: (file: Int, offset: Int)] = [:]
        for entry in contents {
            switch entry.target {
            case .link(let link):
                guard let file = files[ChapterFile.plain(link.href)] else { continue }
                let mark = link.href.firstIndex(of: "#").map { String(link.href[link.href.index(after: $0)...]) }
                places[entry.id] = (file, mark.flatMap { marks[file]?[$0.removingPercentEncoding ?? $0] } ?? 0)
            case .text(let href, let offset):
                if let file = files[ChapterFile.plain(href)] { places[entry.id] = (file, offset) }
            case .page: break
            }
        }
        entryPlaces = places
        fileOfHref = files
    }
    @ObservationIgnored private var fileOfHref: [String: Int] = [:]

    /// The character a link to a mark in a chapter leads to, if that is known by now.
    private func markedPlace(_ link: ReadiumShared.Link) -> (href: String, offset: Int)? {
        guard let publication, let hash = link.href.firstIndex(of: "#") else { return nil }
        let mark = String(link.href[link.href.index(after: hash)...])
        guard let file = fileOfHref[ChapterFile.plain(link.href)], publication.readingOrder.indices.contains(file),
              let offset = marks[file]?[mark.removingPercentEncoding ?? mark] else { return nil }
        return (publication.readingOrder[file].href, offset)
    }

    /// The file on the screen, and the first character after the screen.
    private var here: (file: Int, until: Int)? {
        guard let href = currentHref, let file = fileOfHref[ChapterFile.plain(href)] else { return nil }
        if let shown, shownHref == href { return (file, shown.to) }
        return (file, Int((location?.locations.progression ?? 0) * Double(pages?.chapter(href)?.chars ?? 0)) + 1)
    }

    /// The entry of the contents that the page on the screen belongs to.
    var currentEntry: ContentsEntry? {
        if isPDF {
            guard let page else { return nil }
            return contents.last { Self.pdfPage($0).map { $0 <= page } ?? false }
        }
        guard let here else { return nil }
        var best: (entry: ContentsEntry, file: Int, offset: Int)?
        for entry in contents {
            guard let place = entryPlaces[entry.id], place.file < here.file || (place.file == here.file && place.offset < max(1, here.until)) else { continue }
            if let known = best, (known.file, known.offset) > (place.file, place.offset) { continue }
            best = (entry, place.file, place.offset)
        }
        return best?.entry
    }

    /// Where in this file the next chapter begins, if one does.
    private var nextEntryOffset: Int? {
        guard let here else { return nil }
        return entryPlaces.values.filter { $0.file == here.file && $0.offset >= here.until }.map(\.offset).min()
    }

    /// The page an entry of the contents begins on.
    func pageNumber(of entry: ContentsEntry) -> Int? {
        if isPDF { return Self.pdfPage(entry) }
        guard let pages, let place = entryPlaces[entry.id], pages.chapters.indices.contains(place.file) else { return nil }
        return pages.page(href: pages.chapters[place.file].href, offset: place.offset)
    }

    private static func pdfPage(_ entry: ContentsEntry) -> Int? {
        switch entry.target {
        case .page(let index): return index + 1
        case .link(let link): return pdfPage(link)
        case .text: return nil
        }
    }

    var pageCount: Int? { isPDF ? (pdfPageCount > 0 ? pdfPageCount : nil) : pages?.total }

    /// Pages after this one before the next chapter begins.
    var pagesLeftInChapter: Int? {
        guard let page else { return nil }
        if isPDF {
            let next = contents.compactMap(Self.pdfPage).filter { $0 > page }.min()
            return next.map { $0 - page - 1 }
        }
        guard let href = currentHref, let chapter = pages?.chapter(href), pages?.chapters.count ?? 0 > 1 else { return nil }
        if let next = nextEntryOffset, let first = pages?.page(href: href, offset: next) { return max(0, first - page) }
        return max(0, chapter.first + chapter.count - 1 - page)
    }

    private static func pdfPage(_ link: ReadiumShared.Link) -> Int? {
        link.href.split(separator: "#").last.flatMap { $0.hasPrefix("page=") ? Int($0.dropFirst(5)) : nil }
    }

    func pageNumber(of row: AnnotationRow) -> Int? {
        if isPDF { return row.locator["locations"]?["position"]?.intValue }
        guard let href = row.locator["href"]?.stringValue else { return nil }
        if let offset = row.textOffset { return pages?.page(href: href, offset: offset) }
        return row.locator["locations"]?["progression"]?.doubleValue.flatMap { pages?.page(href: href, fraction: $0) }
    }

    func goToPage(_ number: Int) {
        leaving()
        if isPDF { return goToPDFPage(number - 1) }
        guard let place = pages?.place(page: number), let href = place.href else { return }
        asked = (number, href, place.offset ?? 0)
        land(href: href, offset: place.offset ?? 0)
    }

    /// Measures every chapter, and makes a contents list from the headings
    /// when the book came without one.
    private func readText() {
        guard isReflowable, let publication else { return }
        let needsContents = contents.count < 2
        textTask = Task { [weak self] in
            var texts: [(href: String, chars: Int)] = []
            var found: [(href: String, heading: Heading)] = []
            for link in publication.readingOrder {
                guard !Task.isCancelled else { return }
                let data = try? await publication.get(link)?.read().get()
                let text = await Task.detached(priority: .utility) { () -> (Int, [Heading], [String: Int]) in
                    let text = ChapterText(html: data ?? Data())
                    return (text.length, needsContents ? text.headings() : [], text.marks)
                }.value
                let href = link.url().string
                self?.marks[texts.count] = text.2
                texts.append((href, text.0))
                found += text.1.map { (href, $0) }
            }
            guard !Task.isCancelled, let self else { return }
            self.pages = PageMap(texts)
            guard needsContents, found.count > self.contents.count else { return self.placeEntries() }
            // The highest kind of heading in the book is its first level, whichever tag it uses.
            let top = found.map(\.heading.level).min() ?? 0
            self.contents = found.enumerated().map { index, each in
                ContentsEntry(id: index, title: each.heading.title, level: each.heading.level - top,
                              target: .text(href: each.href, offset: each.heading.offset))
            }
            self.placeEntries()
        }
    }

    /// The same for a PDF: its larger and bolder lines, leaving out what is
    /// printed along the top or foot of every page.
    private func readPDFHeadings() {
        guard isPDF, contents.count < 2 else { return }
        let file = file
        textTask = Task { [weak self] in
            // A copy of its own: PDFKit's documents are not to be shared between threads.
            let entries = await Task.detached(priority: .utility) { PDFHeadings.find(in: file) }.value
            guard !Task.isCancelled, let self, entries.count > self.contents.count else { return }
            self.contents = entries.enumerated().map { index, entry in
                ContentsEntry(id: index, title: entry.title, level: entry.level, target: .page(entry.page - 1))
            }
        }
    }
    @ObservationIgnored private var textTask: Task<Void, Never>?
    /// Drawing on PDF pages; nil for EPUBs.
    @ObservationIgnored private(set) var ink: InkController?
    /// While on, touches on a PDF page draw instead of turning pages.
    var isDrawing = false {
        didSet {
            applyTrim()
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
            if onlyThisBook {
                ReaderSettings.keep(settings, book: editionID)
            } else {
                settings.save()
                NotificationCenter.default.post(name: Self.settingsChanged, object: self)
            }
            if settings.trimsPDF != oldValue.trimsPDF {
                measureEdges()
                applyTrim()
            }
            if settings.warmth != oldValue.warmth || settings.warmthStrength != oldValue.warmthStrength { host?.warm(settings) }
            applySettings()
            if settings.earmarkTitles != oldValue.earmarkTitles { renewPages() } else if settings.fontFamily != oldValue.fontFamily { takeOwnFont() }
        }
    }
    var systemIsDark = false {
        didSet { if systemIsDark != oldValue { applySettings() } }
    }

    /// Said when the settings that all books share have changed: in another window, or in the app's settings.
    static let settingsChanged = Notification.Name("earmark.readerSettings")
    @ObservationIgnored private var settingsObserver: NSObjectProtocol?

    /// This book looks as it was made to, whatever the others look like.
    private(set) var onlyThisBook = false

    func keepForThisBook(_ only: Bool) {
        guard only != onlyThisBook else { return }
        onlyThisBook = only
        ReaderSettings.keep(only ? settings : nil, book: editionID)
        if !only { settings = ReaderSettings.load() }
    }

    @ObservationIgnored private let editionID: String
    /// The colours of the book's cover, for the names of its chapters. Set before it is opened.
    @ObservationIgnored var cover: CoverColours?
    @ObservationIgnored private let file: URL
    @ObservationIgnored private let save: (JSON, Double, Bool) -> Void
    @ObservationIgnored private(set) var publication: Publication?
    @ObservationIgnored fileprivate var turner: PageTurner?
    @ObservationIgnored private var pendingSave: Task<Void, Never>?
    @ObservationIgnored private var latest: Locator?
    @ObservationIgnored private var location: Locator?
    @ObservationIgnored private let db: AppDatabase?
    @ObservationIgnored private let saveAnnotation: (AnnotationRow) -> AnnotationRow?
    @ObservationIgnored private var annotationTask: Task<Void, Never>?
    @ObservationIgnored private var searchTask: Task<Void, Never>?
    @ObservationIgnored private(set) var currentPosition: Int?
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
        super.init()
        if let own = ReaderSettings.load(book: editionID) {
            onlyThisBook = true
            settings = own
            // That was not the reader's doing.
            userTouchedControls = false
        }
        fontsObserver = NotificationCenter.default.addObserver(forName: FontShelf.changed, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.takeOwnFont() }
        }
        settingsObserver = NotificationCenter.default.addObserver(forName: Self.settingsChanged, object: nil, queue: .main) { [weak self] note in
            let sender = note.object as AnyObject?
            MainActor.assumeIsolated {
                guard let self, sender !== self, !self.onlyThisBook else { return }
                self.settings = ReaderSettings.load()
            }
        }
    }

    /// The book is closed: no move goes on being tried, as that would keep its
    /// pages loaded behind whatever is opened next.
    func close() {
        aloud?.stop()
        stopHandsFree()
        speedReading?.pause()
        letGoOfOldPages(all: true)
        jumpTask?.cancel()
        lookTask?.cancel()
        loadedTask?.cancel()
        voiceTask?.cancel()
        trimTask?.cancel()
    }

    deinit {
        #if DEBUG
        ReaderDebug.countLive(-1)
        #endif
        settingsObserver.map(NotificationCenter.default.removeObserver)
        fontsObserver.map(NotificationCenter.default.removeObserver)
        wayBackTask?.cancel()
        annotationTask?.cancel()
        searchTask?.cancel()
        inkTask?.cancel()
        lookTask?.cancel()
        textTask?.cancel()
        jumpTask?.cancel()
    }

    // The PDF view is about to load its document: the moment to add the ink layer.
    func navigator(_ navigator: PDFNavigatorViewController, setupPDFView view: PDFDocumentView) {
        if pdfPaged, !pdfSpread {
            // One page at a time without PDFKit's page controller, under which
            // drawings on the pages are not reliably shown.
            view.usePageViewController(false)
            view.displayMode = .singlePage
        }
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

    /// How far down the screen the text begins.
    static func textTop(compact: Bool) -> CGFloat {
        compact ? 34 : UIDevice.current.userInterfaceIdiom == .phone ? 80 : 62
    }

    // MARK: Opening

    private static let damaged = "This file is damaged or is not a real book file. Replace it on the server, then download it again."

    /// - Parameter place: where to open instead of the saved place, when the
    ///   reader has come from the audiobook.
    func open(savedProgress: ProgressRow?, at place: BookPlace? = nil) async {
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
        if let place {
            if let page = PageHref.number(place.href), let link = publication.readingOrder.first {
                start = Locator(href: link.url(), mediaType: link.mediaType ?? .pdf,
                                locations: .init(fragments: [PageHref.of(page)], progression: place.percent, totalProgression: place.percent, position: page))
            } else if let href = place.href, let link = publication.readingOrder.first(where: { ChapterFile.same($0.href, href) }) {
                start = Locator(href: link.url(), mediaType: link.mediaType ?? .xhtml, locations: .init(progression: place.progression))
            } else if let far = place.percent {
                start = await publication.locate(progression: far)
            }
            percent = place.percent ?? percent
        } else if let saved = savedProgress, !saved.finished {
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
        goal = start.map { ($0.href.string, $0.locations.progression ?? 0, Date()) }

        do {
            let navigator: any UIViewController & VisualNavigator
            if publication.conforms(to: .pdf) {
                pdfLeftwards = Self.readsLeftwards(file)
                let made = try PDFNavigatorViewController(
                    publication: publication,
                    initialLocation: start,
                    config: .init(
                        preferences: pdfPreferences,
                        editingActions: EditingAction.defaultActions + [
                            EditingAction(title: "Highlight", action: #selector(ReaderHostController.highlightSelection)),
                            EditingAction(title: "Add note", action: #selector(ReaderHostController.noteSelection)),
                            Self.whoAction,
                        ]
                    )
                )
                made.delegate = self
                pdf = made
                navigator = made
            } else {
                let made = try makeEPUB(publication, at: start)
                epub = made
                navigator = made
            }
            show(navigator)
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
                    entries.append(ContentsEntry(id: entries.count, title: link.title ?? "Untitled", level: level, target: .link(link)))
                    walk(link.children, level: level + 1)
                }
            }
            walk(links, level: 0)
            contents = entries
            placeEntries()
        }
        // To the very words, where they are known: from the audiobook, or
        // left by another device or at another size of text.
        if let place {
            if let href = place.href, let offset = place.offset, !isPDF { land(href: href, offset: offset, opening: true) }
        } else if let saved = savedProgress, !saved.finished, isReflowable,
                  let href = saved.locator["href"]?.stringValue, let offset = saved.locator["locations"]?["textOffset"]?.intValue {
            land(href: href, offset: offset, opening: true)
        }
        if isPDF { readPDFHeadings() } else { readText() }
    }

    /// The pages of an EPUB, opened at a place.
    private func makeEPUB(_ publication: Publication, at start: Locator?) throws -> EPUBNavigatorViewController {
        knownFonts = Set(FontShelf.shared.families)
        let made = try EPUBNavigatorViewController(
            publication: publication,
            initialLocation: start,
            config: .init(
                preferences: preferences(),
                editingActions: EditingAction.defaultActions + [
                    EditingAction(title: "Highlight", action: #selector(ReaderHostController.highlightSelection)),
                    EditingAction(title: "Add note", action: #selector(ReaderHostController.noteSelection)),
                    Self.whoAction,
                ],
                // The page fills the screen. Readium keeps text out
                // of the safe area; on a phone held upright that
                // leaves it tight under the camera island, so give
                // it a little more room there.
                contentInset: [
                    .compact: (top: Self.textTop(compact: true), bottom: 34),
                    .regular: (top: Self.textTop(compact: false), bottom: 62),
                ],
                // One chapter either side: a jump is only over when these are loaded too.
                preloadPreviousPositionCount: 1,
                preloadNextPositionCount: 1,
                fontFamilyDeclarations: Self.bundledFonts + Self.ownFonts
            )
        )
        made.delegate = self
        made.observeDecorationInteractions(inGroup: "highlights") { [weak self] event in
            guard let self, let row = self.annotations.first(where: { $0.id == event.decoration.id }) else { return }
            self.tapTaken = Date()
            self.editing = row
        }
        return made
    }

    /// When a tap last went to something on the page: a link or a highlight.
    @ObservationIgnored private var tapTaken = Date.distantPast
    /// Words were selected when the finger came down; a tap then lets go of them.
    @ObservationIgnored private var selectedBefore = false
    private var hasSelection: Bool {
        if let view = pdf?.pdfView { return view.currentSelection?.string?.isEmpty == false }
        return epub?.currentSelection != nil
    }

    /// A finger comes down on the page. False when a tap there is not for the controls.
    fileprivate func mayBeTapped() -> Bool {
        selectedBefore = hasSelection
        trace("finger down, selected \(selectedBefore)")
        return !isDrawing
    }

    /// A tap anywhere on the page shows or hides the controls, unless it was for
    /// a link, a highlight, an underlined name or words that were selected.
    fileprivate func pageTapped(at point: CGPoint) {
        trace("tapped at \(Int(point.x)), \(Int(point.y))")
        guard !selectedBefore, !isDrawing else { return }
        if let view = pdf?.pdfView {
            let place = view.convert(point, from: nil)
            if let page = view.page(for: place, nearest: false), page.annotation(at: view.convert(place, to: page)) != nil { return }
        }
        let began = Date()
        Task { [weak self] in
            // The page hears of the tap a moment after this.
            try? await Task.sleep(for: .milliseconds(80))
            guard let self else { return }
            let took = await self.tookTap()
            self.trace("the page took the tap: \(took), a link or highlight: \(self.tapTaken >= began), selected \(self.hasSelection)")
            guard !took, self.tapTaken < began, !self.hasSelection else { return }
            self.userTouchedControls = true
            self.showControls.toggle()
        }
    }

    /// Whether the tap was for something the page knows of. A page that does not answer took nothing.
    private func tookTap() async -> Bool {
        guard epub != nil, isReflowable else { return false }
        final class Answer { var taken: Bool? }
        let answer = Answer()
        Task {
            if self.namesUnderlined, await self.askAboutTapped() {
                answer.taken = true
            } else if case .success(let said) = await self.epub?.evaluateJavaScript("window.earmark ? earmark.pressedSomething() : false") {
                answer.taken = said as? Bool ?? false
            } else {
                answer.taken = false
            }
        }
        for _ in 0..<20 {
            if let taken = answer.taken { return taken }
            try? await Task.sleep(for: .milliseconds(15))
        }
        return false
    }

    /// Puts pages on the screen, with everything that answers to a finger or a key.
    private func show(_ navigator: any UIViewController & VisualNavigator) {
        // Pages turn with a swipe, or the arrow keys and the space bar. Taps are heard by the host.
        navigator.addObserver(.key { [weak self] event in
            guard let self, event.modifiers.isEmpty else { return false }
            switch event.key {
            case .arrowDown where self.moveRuler != nil: self.moveRuler?(1)
            case .arrowUp where self.moveRuler != nil: self.moveRuler?(-1)
            case .character(let key):
                switch key.lowercased() {
                case "r": ReadingAids.shared.ruler.toggle()
                case "h": self.toggleHandsFree()
                case "s": self.speedAsked = true
                default: return false
                }
            case .arrowDown, .space: self.turnByKey(1)
            case .arrowUp: self.turnByKey(-1)
            case .arrowRight: self.turnByKey(self.isRightToLeft ? -1 : 1)
            case .arrowLeft: self.turnByKey(self.isRightToLeft ? 1 : -1)
            default: return false
            }
            return true
        })
        let host = ReaderHostController(navigator: navigator)
        setUpTurning(of: navigator)
        host.model = self
        if !isPDF { host.texture(settings.texture, dark: pageIsDark) }
        host.warm(settings)
        if UIDevice.current.userInterfaceIdiom == .phone || UIDevice.current.userInterfaceIdiom == .pad { host.addBrightnessSwipe() }
        self.host = host
    }

    /// Opens the pages anew at a place. The page view can get stuck on a chapter
    /// that never finishes loading, and then takes no other move; a new one does.
    private func reopenPages(at place: Locator) {
        guard let publication, let old = epub, let made = try? makeEPUB(publication, at: place) else { return }
        #if DEBUG
        ReaderDebug.reopenings += 1
        trace("pages opened anew")
        #endif
        old.delegate = nil
        epub = made
        show(made)
        drawHighlights()
    }

    /// Asks the page view to make a move: whether it took it, or nil if it does
    /// not answer, as when it waits for a chapter that never loads.
    private func ask(_ navigator: any VisualNavigator, _ move: @escaping @MainActor (any VisualNavigator) async -> Bool) async -> Bool? {
        final class Answer { var taken: Bool? }
        let answer = Answer()
        let asking = Task { @MainActor in answer.taken = await move(navigator) }
        for _ in 0..<200 {
            if answer.taken != nil { return answer.taken }
            if Task.isCancelled { break }
            try? await Task.sleep(for: .milliseconds(25))
        }
        asking.cancel()
        return answer.taken
    }

    var title: String? { publication?.metadata.title }

    // MARK: Moving around

    // MARK: The way back

    /// Where the reader was before jumping elsewhere, offered for a while.
    struct WayBack: Equatable {
        var locator: Locator
        var offset: Int?
        var page: Int?
    }
    private var wayBackPlace: WayBack?
    @ObservationIgnored private var wayBackTask: Task<Void, Never>?
    /// Not while it leads to the page on the screen.
    var wayBack: WayBack? {
        guard var wayBackPlace else { return nil }
        // Jumped before the pages were counted: now they may be.
        if wayBackPlace.page == nil, !isPDF {
            let href = wayBackPlace.locator.href.string
            wayBackPlace.page = wayBackPlace.offset.flatMap { pages?.page(href: href, offset: $0) }
                ?? wayBackPlace.locator.locations.progression.flatMap { pages?.page(href: href, fraction: $0) }
        }
        if let there = wayBackPlace.page, let page { return there == page ? nil : wayBackPlace }
        return wayBackPlace.locator == location ? nil : wayBackPlace
    }

    /// Before a jump the reader asked for. After several, the way back is still to where they were reading.
    private func leaving() {
        guard let location, state == .ready else { return }
        if wayBack == nil {
            wayBackPlace = WayBack(locator: location, offset: shownOffset, page: page)
        }
        wayBackTask?.cancel()
        wayBackTask = Task { [weak self] in
            // The time counts from when the jump has landed.
            repeat { try? await Task.sleep(for: .milliseconds(500)) } while !Task.isCancelled && (self?.landingUntil ?? .distantPast) > Date()
            try? await Task.sleep(for: .seconds(25))
            if !Task.isCancelled { self?.wayBackPlace = nil }
        }
    }

    func goBack() {
        guard let place = wayBackPlace else { return }
        forgetWayBack()
        if isPDF {
            if let page = place.page { goToPDFPage(page - 1) }
        } else if let offset = place.offset {
            // With two pages beside each other the words may come back on the right one: it is still the page gone back to.
            if let page = place.page { asked = (page, place.locator.href.string, offset) }
            land(href: place.locator.href.string, offset: offset)
        } else {
            travel(to: place.locator) { await $0.go(to: place.locator) }
        }
    }

    func forgetWayBack() {
        wayBackTask?.cancel()
        wayBackPlace = nil
    }

    /// The page view was made wider or narrower beside a panel: the same words stay on the screen.
    func resized() {
        guard state == .ready else { return }
        if isPDF {
            applyTrim()
            if let view = pdf?.pdfView {
                view.layoutDocumentView()
                if pdfPaged { NotificationCenter.default.post(name: .PDFViewVisiblePagesChanged, object: view) } else { view.scaleFactor = view.scaleFactorForSizeToFit }
            }
        } else if let href = currentHref, let offset = shownOffset {
            // A narrower page often begins with earlier words. Made wide again with no page turned
            // meanwhile, it goes back to the words it had, and does not creep towards the front.
            let first = kept.flatMap { $0.href == href && $0.touched == touched ? $0.offset : nil } ?? offset
            kept = (href, first, touched)
            land(href: href, offset: first)
        }
    }
    /// The first words when the page's width was last changed, and when the reader had last touched it.
    @ObservationIgnored private var kept: (href: String, offset: Int, touched: Date)?

    func go(to entry: ContentsEntry) {
        leaving()
        switch entry.target {
        case .link(let link): travel(to: link)
        case .text(let href, let offset): land(href: href, offset: offset)
        case .page(let index): goToPDFPage(index)
        }
    }

    /// Moves to a position saved by another device.
    func jump(to row: ProgressRow) {
        leaving()
        if row.locator["href"] != nil, let target = try? Locator(jsonString: row.locator.text) {
            travel(to: target) { await $0.go(to: target) }
        } else {
            goToFraction(row.percent)
        }
    }

    func goToFraction(_ fraction: Double) {
        leaving()
        jumpTask?.cancel()
        jumpTask = Task { [weak self] in
            guard let target = await self?.publication?.locate(progression: min(max(fraction, 0), 1)), !Task.isCancelled else { return }
            self?.travel(to: target) { await $0.go(to: target) }
        }
    }

    private func travel(to link: ReadiumShared.Link) {
        // Where a mark is in the text is known once the book has been read through. By its words a
        // place is found for certain; by its mark the page could stay at the start of the file,
        // which in a book with many chapters in one file is another chapter altogether.
        if isReflowable, let place = markedPlace(link) { return land(href: place.href, offset: place.offset) }
        jumpTask?.cancel()
        jumpTask = Task { [weak self] in
            let place = await self?.publication?.locate(link)
            guard !Task.isCancelled else { return }
            self?.travel(to: place) { await $0.go(to: link) }
        }
    }

    /// Makes a move the reader asked for. The page view refuses one while it is
    /// still settling from the last (a heavy chapter can take a second or two),
    /// so ask again rather than lose it. A newer move cancels this one.
    /// - Parameter place: where it leads. While the text is being laid out anew
    ///   a move can be taken and then undone, or get stuck, so with this it is
    ///   looked at some seconds later, and the pages opened anew there if need be.
    private func travel(to place: Locator? = nil, _ move: @escaping @MainActor (any VisualNavigator) async -> Bool, then: (@MainActor () -> Void)? = nil) {
        jumpTask?.cancel()
        restoreTarget = nil
        let before = location
        let since = Date()
        goal = place.map { ($0.href.string, $0.locations.progression ?? 0, since) }
        jumpTask = Task { [weak self] in
            defer { self?.arrived(since) }
            var refusals = 0
            while refusals < 40 {
                guard !Task.isCancelled, let self, let navigator = self.navigator else { return }
                let answer = await self.ask(navigator, move)
                self.trace("asked: \(answer.map { "\($0)" } ?? "no answer")")
                if Task.isCancelled { return }
                if answer == true {
                    guard let place, !self.isPDF else { break }
                    // Asking again for a chapter that is still loading makes Readium wait for
                    // it and refuse everything else, so it is given time to arrive.
                    if await self.arrives(at: place) { break }
                }
                if let place, !self.isPDF, answer != false || refusals > 12 {
                    if Task.isCancelled { return }
                    self.reopenPages(at: place)
                    _ = await self.arrives(at: place)
                    break
                }
                refusals += 1
                try? await Task.sleep(for: .milliseconds(250))
            }
            if !Task.isCancelled { then?() }
            // While a chapter is being laid out the move can be undone just after, or get
            // no further than the chapter's first page, for as long as that takes: found
            // there, or at the very place it was made from, it is made again, until it
            // has held for a while.
            guard let place else { return }
            let made = Date()
            let want = place.locations.progression ?? 0
            // A move of less than a few pages may rightly end where it began.
            let isFar = place.locations.fragments.isEmpty
                && (before?.href.string != place.href.string || abs(want - (before?.locations.progression ?? 0)) > 0.02)
            // A link can lead to a mark in the chapter, and only the page knows where that is.
            let mark = place.locations.fragments.first
            var held = 0, undone = 0
            while held < 6, undone < (isFar || mark != nil ? 12 : 6) {
                try? await Task.sleep(for: .milliseconds(800))
                guard !Task.isCancelled, let self, !self.isPDF, let navigator = self.navigator, let now = self.location else { return }
                guard self.touched < made else { return }
                // With a mark to go to, only the page can say whether it got there: it may well be in
                // the right file and at the start of it.
                if let mark, self.isIn(place.href.string), await self.isOnScreen(mark) {
                    held += 1
                    continue
                }
                let isBack = before.map { $0.href.string == now.href.string && $0.locations.progression == now.locations.progression } ?? false
                guard isBack || mark != nil || (isFar && self.isStuckAtStart(now, short: want, of: place.href.string)) else {
                    if isFar, self.saysStart(now, short: want, of: place.href.string) {
                        // The page is there, but Readium did not hear it move and tells of the chapter's first.
                        undone += 1
                        self.trace("there, but not told, \(undone)")
                        _ = await self.answer(to: Self.tellPlace)
                        continue
                    }
                    held += 1
                    continue
                }
                held = 0
                undone += 1
                self.trace("undone, \(undone)")
                if isFar || mark != nil, undone == 6 {
                    self.reopenPages(at: place)
                } else {
                    _ = await self.ask(navigator, move)
                    // Readium may not have heard that the page moved.
                    _ = await self.answer(to: "window.dispatchEvent(new Event('scroll'))")
                }
            }
        }
    }
    @ObservationIgnored private var jumpTask: Task<Void, Never>?

    /// Whether a mark in the chapter is on the page shown (one that is not in the chapter at all
    /// is not waited for). The page is made to say where
    /// it stands as well, in case it was not heard when it moved.
    private func isOnScreen(_ mark: String) async -> Bool {
        guard let data = try? JSONEncoder().encode(mark.removingPercentEncoding ?? mark), let id = String(data: data, encoding: .utf8) else { return false }
        return await answer(to: """
        (() => {
          window.dispatchEvent(new Event('scroll'));
          const element = document.getElementById(\(id));
          if (!element) return true;
          const box = element.getBoundingClientRect();
          return box.left > -1 && box.left < innerWidth && box.top < innerHeight && box.bottom > -1;
        })()
        """) as? Bool == true
    }

    /// For the self-test: what became of a move, and when.
    fileprivate func trace(_ what: String) {
        #if DEBUG
        ReaderDebug.traced(what)
        #endif
    }

    /// On a chapter's first page, when the place wanted is further on than that page goes.
    private func isStuckAtStart(_ now: Locator, short want: Double, of href: String) -> Bool {
        guard saysStart(now, short: want, of: href) else { return false }
        guard let shown, shownHref == now.href.string, shown.total > 0 else { return true }
        return Double(shown.to) / Double(shown.total) < want - 0.02
    }

    /// Told to be at a chapter's start, when the place wanted is further on.
    private func saysStart(_ now: Locator, short want: Double, of href: String) -> Bool {
        ChapterFile.same(now.href.string, href) && (now.locations.progression ?? 0) < 0.005 && want > 0.02
    }

    /// A move is over, unless another has been asked for since: where the book stands now is the place.
    private func arrived(_ since: Date) {
        guard goal?.since == since else { return }
        takeHeldBack()
        goal = nil
        if latest != nil { saveSoon() }
    }

    /// A chapter of one page is at its start wherever in it one goes: seen once its words are known.
    private func takeHeldBack() {
        guard heldBack, let location, !isPassing(location), !isBelied(location) else { return }
        heldBack = false
        latest = location
    }

    private func arrives(at place: Locator) async -> Bool {
        for _ in 0..<30 {
            try? await Task.sleep(for: .milliseconds(200))
            if Task.isCancelled { return false }
            if isIn(place.href.string) { return true }
        }
        return false
    }

    // MARK: Footnotes

    /// A footnote being shown over the page.
    struct Footnote: Identifiable, Equatable {
        let id = UUID()
        let text: String
        let link: ReadiumShared.Link
        static func == (a: Footnote, b: Footnote) -> Bool { a.id == b.id }
    }
    var footnote: Footnote?

    /// A link in the text was pressed. A footnote is shown where the reader is;
    /// any other link is gone to.
    func navigator(_ navigator: VisualNavigator, shouldNavigateToLink link: ReadiumShared.Link) -> Bool {
        tapTaken = Date()
        guard isReflowable, let mark = link.href.firstIndex(of: "#") else { return true }
        let id = String(link.href[link.href.index(after: mark)...])
        Task { [weak self] in
            guard let self else { return }
            let text = await self.noteText(link, id: id.removingPercentEncoding ?? id)
            if text.isEmpty {
                self.leaving()
                self.travel(to: link)
            } else { self.footnote = Footnote(text: text, link: link) }
        }
        return false
    }

    private func noteText(_ link: ReadiumShared.Link, id: String) async -> String {
        guard let epub, let here = currentHref, case .success(let answer) = await epub.evaluateJavaScript("window.earmark ? earmark.onNoteMark() : false"),
              answer as? Bool == true else { return "" }
        func quoted(_ text: String) -> String {
            (try? JSONEncoder().encode(text)).flatMap { String(data: $0, encoding: .utf8) } ?? "''"
        }
        var script = "earmark.note(\(quoted(id)))"
        if !ChapterFile.same(link.href, here) {
            guard let publication, let file = publication.readingOrder.first(where: { ChapterFile.same($0.href, link.href) }) ?? publication.resources.first(where: { ChapterFile.same($0.href, link.href) }),
                  let data = try? await publication.get(file)?.read().get(), data.count < 4_000_000 else { return "" }
            script = "earmark.note(\(quoted(id)), \(quoted(String(decoding: data, as: UTF8.self))))"
        }
        guard case .success(let text) = await epub.evaluateJavaScript(script) else { return "" }
        return (text as? String) ?? ""
    }

    /// From the footnote on the screen to the page it is printed on.
    func goToFootnote() {
        guard let link = footnote?.link else { return }
        footnote = nil
        leaving()
        travel(to: link)
    }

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
        // It belongs to the page that has its words on it, whatever the size of the text.
        let words = !isPDF && shownHref == href ? shown : nil
        return annotations.first { row in
            guard row.isBookmark, let at = row.locator["href"]?.stringValue, isPDF || ChapterFile.same(at, href) else { return false }
            if let words {
                if let offset = row.textOffset { return offset >= words.from && offset < words.to }
                if let progression = row.locator["locations"]?["progression"]?.doubleValue, words.total > 0 {
                    let offset = progression * Double(words.total)
                    return offset >= Double(words.from) - 1 && offset < Double(words.to)
                }
            }
            return row.locator["locations"]?["position"]?.intValue == currentPosition
        }
    }

    func toggleBookmark() {
        userTouchedControls = true
        // Just after a jump the words at hand can still be those of the page before: they say
        // which page the bookmark is on, so the page is asked first.
        guard isReflowable, let place = location, shownFor != place else { return changeBookmark() }
        Task { [weak self] in
            let text = await self?.answer(to: "window.earmark ? earmark.here() : ''") as? String
            guard let self else { return }
            if let text, let found = try? JSONDecoder().decode(ShownText.self, from: Data(text.utf8)), self.location == place {
                self.shown = found
                self.shownHref = place.href.string
                self.shownFor = place
            }
            self.changeBookmark()
        }
    }

    private func changeBookmark() {
        if var existing = bookmarkHere {
            existing.deleted = true
            _ = saveAnnotation(existing)
            return
        }
        guard let location, let text = try? location.jsonString(), var json = JSON(text: text) else { return }
        if case .object(var fields) = json {
            if let chapter = chapterNow { fields["title"] = .string(chapter) }
            if let shown, shownHref == location.href.string {
                json = withTextOffset(.object(fields), shown.from)
                if case .object(var more) = json, !shown.words.isEmpty {
                    // The page's first words: they name the bookmark in lists.
                    more["text"] = .object(["highlight": .string(shown.words)])
                    json = .object(more)
                }
            } else {
                json = .object(fields)
            }
        }
        let now = Date().millis
        _ = saveAnnotation(AnnotationRow(editionID: editionID, kind: AnnotationRow.bookmark, locator: json,
                                         createdAt: now, updatedAt: now))
    }

    private func withTextOffset(_ locator: JSON, _ offset: Int) -> JSON {
        guard case .object(var fields) = locator else { return locator }
        var locations: [String: JSON] = [:]
        if case .object(let known)? = fields["locations"] { locations = known }
        locations["textOffset"] = .number(Double(offset))
        fields["locations"] = .object(locations)
        return .object(fields)
    }

    /// Gives a bookmark a name of the reader's own; an empty one takes it away.
    func rename(_ row: AnnotationRow, to name: String) {
        var changed = row
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        changed.text = trimmed.isEmpty ? nil : trimmed
        if changed != row { _ = saveAnnotation(changed) }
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
        leaving()
        if !isPDF, let href = row.locator["href"]?.stringValue, let offset = row.textOffset { return land(href: href, offset: offset) }
        guard let locator = row.readiumLocator else { return }
        travel { await $0.go(to: locator) }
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
        if isPDF, let scan {
            searchTask = Task { [weak self] in
                let found = await Task.detached(priority: .userInitiated) { scan.find(query) }.value
                guard !Task.isCancelled, let self else { return }
                let base = self.location
                self.searchHits = found.enumerated().map { index, each in
                    let locator = Locator(href: base?.href ?? AnyURL(string: "publication.pdf")!, mediaType: .pdf, title: "Page \(each.page)",
                                          locations: .init(fragments: [PageHref.of(each.page)], position: each.page),
                                          text: .init(after: each.after, before: each.before, highlight: each.match))
                    return SearchHit(id: index, locator: locator, onScan: (each.page, each.boxes))
                }
                self.isSearching = false
            }
            return
        }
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
        pdf?.pdfView?.highlightedSelections = nil
        if foundOnScan != nil {
            foundOnScan = nil
            paintPDF()
        }
    }

    /// The words of a scanned book, for searching it.
    @ObservationIgnored var scan: ScanText?
    /// The search result that was gone to in one.
    @ObservationIgnored private var foundOnScan: (page: Int, boxes: [PageBox])?

    /// Goes to a search result and marks the matching words on the page.
    func go(to hit: SearchHit) {
        leaving()
        if let place = hit.onScan {
            goToPDFPage(place.page - 1)
            foundOnScan = place
            return paintPDF()
        }
        travel(to: hit.locator, { await $0.go(to: hit.locator) }, then: { [weak self] in
            self?.epub?.apply(decorations: [Decoration(id: "search", locator: hit.locator,
                                                       style: .underline(tint: .systemOrange))], in: "search")
        })
    }

    /// Goes to words found from the library, once the book stands where it was
    /// left, so that there is a way back to that.
    func show(_ found: InsideResults.Place, wasRead: Bool) async {
        // A slow device takes its time to say where it stands, and then with which words.
        for turn in 0..<250 where currentHref == nil || (isReflowable && shownOffset == nil && turn < 150) {
            try? await Task.sleep(for: .milliseconds(100))
        }
        guard !Task.isCancelled else { return }
        if wasRead { leaving() }
        userTouchedControls = true
        showControls = false
        let quote = found.quote
        if let number = PageHref.number(found.href) {
            goToPDFPage(number - 1)
            guard let view = pdf?.pdfView, let page = view.document?.page(at: number - 1), let text = page.string else { return }
            let range = (text as NSString).range(of: quote.match, options: [.caseInsensitive, .diacriticInsensitive])
            guard range.location != NSNotFound, let selection = page.selection(for: range) else { return }
            selection.color = UIColor.systemOrange.withAlphaComponent(0.45)
            view.highlightedSelections = [selection]
            return
        }
        land(href: found.href, offset: found.offset)
        guard var mark = about(found.href, found.offset), !quote.match.isEmpty else { return }
        mark.text = .init(after: quote.after.replacingOccurrences(of: "…", with: ""), before: quote.before.replacingOccurrences(of: "…", with: ""), highlight: quote.match)
        epub?.apply(decorations: [Decoration(id: "search", locator: mark, style: .underline(tint: .systemOrange))], in: "search")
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
        let look = settings.colors(systemDark: systemIsDark)
        return EPUBPreferences(
            backgroundColor: ReadiumNavigator.Color(hex: look.page),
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
            textColor: ReadiumNavigator.Color(hex: look.ink),
            theme: pageIsDark ? .dark : .light,
            wordSpacing: own && settings.wordSpacing > 0 ? settings.wordSpacing : nil
        )
    }

    private func applySettings() {
        userTouchedControls = true
        epub?.submitPreferences(preferences())
        if isPDF { colourAroundPages() } else { host?.texture(settings.texture, dark: pageIsDark) }
    }

    /// The colour around a PDF's pages. The views PDFKit puts between itself and the pages
    /// have a grey of their own, and are made anew when the pages are laid out another way.
    private func colourAroundPages() {
        guard let view = pdf?.pdfView else { return }
        let colour = pageBackground
        func paint(_ each: UIView) {
            // The pages themselves stay as they are.
            guard !String(describing: type(of: each)).contains("Page") else { return }
            if each === view || each is UIScrollView || (each.backgroundColor?.cgColor.alpha ?? 0) > 0 {
                if each.backgroundColor != colour { each.backgroundColor = colour }
            }
            each.subviews.forEach(paint)
        }
        paint(view)
    }

    /// The page colour, so the area around the page matches it.
    var pageBackground: UIColor {
        UIColor(hex: settings.colors(systemDark: systemIsDark).page)
    }
    var pageInk: UIColor { UIColor(hex: settings.colors(systemDark: systemIsDark).ink) }

    var pageIsDark: Bool { settings.colors(systemDark: systemIsDark).isDark }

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
        // On a device that is held up the page can take far longer to come. Nobody who has not
        // touched it has gone to the start of the chapter.
        guard Date() < restoreDeadline || (!isPDF && touched == .distantPast), target.href.string == locator.href.string || isPDF,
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
                for wait in [0.6, 4, 10, 20] {
                    try? await Task.sleep(for: .seconds(wait))
                    guard let self, let target = self.restoreTarget, wait < 1 || self.touched == .distantPast, let navigator = self.navigator else { return }
                    _ = await self.ask(navigator) { await $0.go(to: target) }
                }
            }
        }
        return true
    }

    /// Where the pages are being taken, until they have been seen to stay there.
    @ObservationIgnored private var goal: (href: String, progression: Double, since: Date)?
    /// The last place reported was not taken for the reader's.
    @ObservationIgnored private var heldBack = false

    private func isPassing(_ locator: Locator) -> Bool {
        guard let goal, !isPDF, touched < goal.since, Date().timeIntervalSince(goal.since) < 40 else { return false }
        guard ChapterFile.same(locator.href.string, goal.href) else { return true }
        return goal.progression > 0.02 && (locator.locations.progression ?? 0) < 0.005
            && !(shown.map { shownHref == locator.href.string && $0.total > 0 && $0.from <= $0.to - $0.from && Double($0.to) / Double($0.total) >= goal.progression } ?? false)
    }

    /// Told to be at the start of a chapter, when the words last seen on the screen are from further on.
    /// Either Readium did not hear where the page went, or it has just gone there: the words are looked
    /// up at once, and until then it is not taken for the reader's place.
    private func isBelied(_ locator: Locator) -> Bool {
        guard !isPDF, (locator.locations.progression ?? 0) < 0.005, let shown, shownHref == locator.href.string else { return false }
        return shown.from > 2 * (shown.to - shown.from)
    }

    /// The contents entry for the file being read, when exactly one points
    /// into it. (Several chapters in one file cannot be told apart by place.)
    private func soleContentsTitle(for locator: Locator) -> String? {
        let file = locator.href.string.split(separator: "#").first.map(String.init)
        let matches = contents.filter {
            switch $0.target {
            case .link(let link): return link.href.split(separator: "#").first.map(String.init) == file
            case .text(let href, _): return href == file
            case .page: return false
            }
        }
        return matches.count == 1 ? matches[0].title : nil
    }

    func navigator(_ navigator: Navigator, locationDidChange locator: Locator) {
        if isPDF { colourAroundPages() }
        if isFalseStart(locator) { return }
        // On the way to a place, the start of its chapter or another chapter may be
        // reported first. Saved, it would be where the book opens if closed just then.
        let passing = isPassing(locator) || isBelied(locator)
        heldBack = passing
        if !passing { latest = locator }
        // The PDF's pages exist only once it has loaded; draw its highlights then.
        if isPDF, location == nil {
            location = locator
            drawPDFHighlights()
            paintPDF()
            measureEdges()
        }
        // The pages were laid out anew, in a view that shows them whole.
        if isPDF, pageInks != nil, !showsWholePages, pdf?.pdfView?.displayBox == .cropBox { applyTrim() }
        location = locator
        trace("at \(locator.locations.progression ?? -1)")
        currentPosition = locator.locations.position
        percent = locator.locations.totalProgression ?? percent
        chapterTitle = locator.title ?? soleContentsTitle(for: locator)
        currentHref = locator.href.string
        look()
        saveSoon()
    }

    private func saveSoon() {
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
        takeHeldBack()
        if let ms = msLeftInBook { LeftInBook.keep(Int64(ms), of: editionID) }
        guard let latest, let text = try? latest.jsonString(), var json = JSON(text: text) else { return }
        self.latest = nil
        if let shown, shownFor == latest { json = withTextOffset(json, shown.from) }
        let fraction = latest.locations.totalProgression ?? percent
        save(json, fraction, fraction >= 0.995)
    }

    func navigator(_ navigator: Navigator, presentError error: NavigatorError) {
        // Non-fatal: the page stays where it is.
    }
}

/// Passes on that a chapter has loaded. The web view keeps hold of this, and must not keep the reader.
private final class LoadedListener: NSObject, WKScriptMessageHandler {
    private let loaded: @MainActor () -> Void
    private weak var page: WKWebView?
    private var hasLoaded = false
    /// It was there, and has been closed since.
    var pageIsGone: Bool { hasLoaded && page == nil }
    init(_ loaded: @escaping @MainActor () -> Void) { self.loaded = loaded }
    func userContentController(_: WKUserContentController, didReceive message: WKScriptMessage) {
        page = message.webView
        hasLoaded = true
        loaded()
    }
}

#if DEBUG
extension ReaderModel {
    /// Where the reader thinks it is and what Readium is busy with.
    func debugStanding(goingTo page: Int) -> String {
        let c = self
        let place = c.pages?.place(page: page)
        func inside(_ any: Any?, _ names: String...) -> Any? {
            var at = any
            for name in names {
                guard let it = at else { return nil }
                var mirror: Mirror? = Mirror(reflecting: it)
                var found: Any?
                while let m = mirror, found == nil { found = m.children.first { $0.label == name }?.value; mirror = m.superclassMirror }
                at = found.flatMap { value in Mirror(reflecting: value).displayStyle == .optional ? Mirror(reflecting: value).children.first?.value : value }
            }
            return at
        }
        let state = inside(c.epub, "state").map { String("\($0)".prefix(90)) } ?? "?"
        let index = inside(c.epub, "paginationView", "currentIndex").map { "\($0)" } ?? "?"
        return "to \(place?.href ?? "?") \(place?.offset ?? -1); at \(c.currentHref ?? "nowhere") \(location?.locations.progression ?? -1), shown \(c.shownHref ?? "-") \(c.shown?.from ?? -1)-\(c.shown?.to ?? -1), page \(c.page ?? -1); Readium \(state), view \(index)"
    }
    func debugWhereabouts(goingTo page: Int) async -> String {
        guard let epub, let offset = pages?.place(page: page)?.offset else { return "no book" }
        guard case .success(let answer) = await epub.evaluateJavaScript("[location.pathname.split('/').pop(), document.visibilityState, scrollX, document.scrollingElement.scrollWidth, innerWidth, window.earmark ? earmark.here() : 'none', window.earmark ? earmark.away(\(offset)) : ''].join(' ')") else { return "failed" }
        return "\(answer)"
    }
}

private final class StageListener: NSObject, WKScriptMessageHandler {
    private let heard: @MainActor (WKWebView?, String) -> Void
    init(_ heard: @escaping @MainActor (WKWebView?, String) -> Void) { self.heard = heard }
    func userContentController(_: WKUserContentController, didReceive message: WKScriptMessage) { heard(message.webView, "\(message.body)") }
}
#endif

enum ChapterFile {
    /// The same file, however its address is escaped and whatever part of it is meant.
    static func same(_ a: String, _ b: String) -> Bool { plain(a) == plain(b) }
    static func plain(_ href: String) -> String {
        let file = String(href.prefix { $0 != "#" })
        return file.removingPercentEncoding ?? file
    }
}

/// Looks at small pictures of a PDF's pages for where the printing is.
private enum PDFEdges {
    static func measure(_ file: URL) -> [PageTrim.Box?] {
        guard let document = PDFDocument(url: file) else { return [] }
        return (0..<document.pageCount).map { index in
            // Past this, a page is taken to be like the others.
            guard index < 1200, !Task.isCancelled else { return nil }
            return autoreleasepool { document.page(at: index).flatMap(ink) }
        }
    }

    private static func ink(on page: PDFPage) -> PageTrim.Box? {
        guard let page = page.pageRef else { return nil }
        let box = page.getBoxRect(.cropBox)
        guard box.width > 0, box.height > 0 else { return nil }
        let width = 160, height = min(480, max(16, Int((160 * box.height / box.width).rounded())))
        guard let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width,
                                      space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return nil }
        context.setFillColor(gray: 1, alpha: 1)
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        context.scaleBy(x: CGFloat(width) / box.width, y: CGFloat(height) / box.height)
        context.translateBy(x: -box.minX, y: -box.minY)
        context.interpolationQuality = .medium
        context.drawPDFPage(page)
        guard let data = context.data else { return nil }
        return PageTrim.ink(Array(UnsafeRawBufferPointer(start: data, count: width * height)), width: width, height: height)
    }
}

/// Reads through a PDF for lines that look like headings.
private enum PDFHeadings {
    /// Longer PDFs than this are read no further: the start of a very long list is better than a long wait.
    static let mostPages = 1500

    static func find(in file: URL) -> [PDFContents.Entry] {
        guard let document = PDFDocument(url: file) else { return [] }
        let count = min(document.pageCount, mostPages)
        var lines: [PDFContents.Line] = []
        for index in 0..<count {
            if Task.isCancelled { return [] }
            autoreleasepool {
                guard let page = document.page(at: index) else { return }
                let box = page.bounds(for: .cropBox)
                guard box.width > 0, box.height > 0, let all = page.selection(for: box) else { return }
                for line in all.selectionsByLine() {
                    let text = (line.string ?? "").split(whereSeparator: \.isWhitespace).joined(separator: " ")
                    guard !text.isEmpty, let styled = line.attributedString else { continue }
                    var size = 0.0
                    var bold = true
                    styled.enumerateAttribute(.font, in: NSRange(location: 0, length: styled.length)) { value, range, _ in
                        guard let font = value as? UIFont,
                              !styled.attributedSubstring(from: range).string.allSatisfy(\.isWhitespace) else { return }
                        size = max(size, (font.pointSize * 2).rounded() / 2)
                        let named = font.fontName.range(of: "bold|black|heavy", options: [.regularExpression, .caseInsensitive]) != nil
                        if !named, !font.fontDescriptor.symbolicTraits.contains(.traitBold) { bold = false }
                    }
                    guard size > 0 else { continue }
                    let at = line.bounds(for: page)
                    lines.append(.init(page: index + 1, text: text, size: size, bold: bold,
                                       down: min(1, max(0, 1 - (at.minY - box.minY) / box.height)),
                                       centred: abs(at.midX - box.midX) < box.width * 0.03 && at.width < box.width * 0.7))
                }
            }
        }
        return PDFContents.entries(lines, pages: count)
    }
}

#if DEBUG
/// For the app's self-test: reach the open reader without a finger.
@MainActor
public enum ReaderDebug {
    static weak var current: ReaderModel?
    public static var isOpen: Bool { current?.state == .ready }
    /// The book was closed: its reader can live on for a moment, and is not to be taken for the next one.
    public static func forget() { current = nil }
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
    public static var placeUntil: Double? { current?.placeUntil }
    /// Whether the pages go along with the voice, and the words being said; nil while nothing is read out.
    public static var following: Bool { current?.following ?? false }
    public static var spoken: Passage? { current?.spoken?.text }
    /// Has a made-up voice read a page of the open PDF, or stops it.
    public static func voiceInPDF(page: Int?) {
        guard let c = current, c.isPDF else { return }
        if c.map == nil {
            c.map = AlignmentMap(resources: (1...max(1, c.pdfPageCount)).map {
                .init(href: PageHref.of($0), chars: 100, lines: [[0, 0.1, 0.12, 0.8, 0.03], [50, 0.1, 0.17, 0.6, 0.03]])
            }, points: [[0, 0, 0]])
        }
        c.follow(page.map { SpokenSentence(text: Passage(href: PageHref.of($0), from: 0, to: 100), startMs: 0, endMs: 1000) }, at: 0, playing: page != nil)
    }
    /// Has the device's own voice read from this page on, or stops it.
    public static func readAloud() { current?.readAloud(title: "Test", language: nil) }
    /// What it is saying, and where.
    public static var saying: (href: String, text: String)? { current?.aloud?.saying.map { ($0.href, $0.phrase.say) } }
    public static func washCount(onPage page: Int) -> Int { current?.washCount(onPage: page) ?? 0 }
    /// Where the marking of what was missed stands, for the self-test's log.
    public static func missedState() async -> String {
        guard let c = current, let epub = c.epub else { return "no book" }
        var page = "no answer"
        if case .success(let answer) = await epub.evaluateJavaScript("[!!window.earmark, location.pathname.split('/').pop(), document.readyState].join(' ')") { page = "\(answer)" }
        return "at \(c.currentHref ?? "nowhere"), missed \(c.missed.map { "\($0.href) \($0.from)-\($0.to)" }), page: \(page)"
    }
    public static var missedCount: Int { current?.missed.count ?? 0 }
    public static var timeLeft: [String] { [current?.timeLeftInChapter, current?.timeLeftInBook].compactMap { $0 } }
    public static func returnToVoice() { current?.returnToVoice() }
    /// Marks a word of the sentence being said, as a map that knows when each is said would.
    public static func markWord() {
        guard let c = current, let text = c.spoken?.text else { return }
        c.mark(SpokenWord(href: text.href, at: text.from))
    }
    /// The words washed with colour on the page, asked of the page itself.
    public static func washed(_ kind: String) async -> String {
        guard let epub = current?.epub,
              case .success(let answer) = await epub.evaluateJavaScript("(() => { const m = CSS.highlights && CSS.highlights.get('earmark-\(kind)'); return m ? [...m][0].toString() : '' })()") else { return "" }
        return (answer as? String) ?? ""
    }
    public static func saveNow() { current?.saveNow() }
    /// The underlined names in the chapter on the screen, and those of them on the page, asked of the page itself.
    public static func underlined(onPage: Bool = false) async -> [String] {
        guard let epub = current?.epub, case .success(let answer) = await epub.evaluateJavaScript("JSON.stringify([...((window.CSS && CSS.highlights && CSS.highlights.get('earmark-names')) || [])].filter(r => { const b = r.getBoundingClientRect(); return !\(onPage) || (b.left >= 0 && b.right <= innerWidth) }).map(r => r.toString()))"),
              let json = answer as? String else { return [] }
        return (try? JSONDecoder().decode([String].self, from: Data(json.utf8))) ?? []
    }
    /// Taps an underlined name on the page, as far as the page can tell. True when it was one.
    public static func tapUnderlined() async -> Bool {
        guard let c = current, let epub = c.epub else { return false }
        _ = await epub.evaluateJavaScript("(() => { for (const r of CSS.highlights.get('earmark-names') || []) { const b = r.getClientRects()[0]; if (b.left >= 0 && b.right <= innerWidth) return dispatchEvent(new PointerEvent('pointerdown', { clientX: b.left + 4, clientY: b.top + 4 })) } })()")
        return await c.askAboutTapped()
    }
    /// "Who's this?" for a name, or the people, story and questions.
    public static func ask(who name: String) { current?.askedAbout = .who(name) }
    public static func openCompanion(_ tab: String, story: Bool = false) {
        current?.askedAbout = .book(tab: CompanionSheet.Tab(rawValue: tab) ?? .people, ask: story ? .recent : nil)
    }
    public static var canAskNames: Bool { current?.canAskNames ?? false }
    public static var soFar: ReadSoFar? { current?.soFar }
    public static func visit(_ spot: BookSpot) { current?.visit(spot) }
    public static func pageNumber(of spot: BookSpot) -> Int? { current?.pageNumber(of: spot) }
    public static var page: Int? { current?.page }
    public static var pageCount: Int? { current?.pageCount }
    public static var pageAtTheEnd: Int? { current?.pageAtTheEnd }
    public static func goToPage(_ number: Int) { current?.goToPage(number) }
    /// The page that "Back to page" offers, and going there.
    public static var wayBack: Int? { current?.wayBack?.page }
    public static func goBack() { current?.goBack() }
    public static func forgetWayBack() { current?.forgetWayBack() }
    public static var chapterNow: String? { current?.chapterNow }
    /// Each entry of the contents and the page it begins on.
    public static var entryPages: [(title: String, page: Int?)] { current.map { c in c.contents.map { ($0.title, c.pageNumber(of: $0)) } } ?? [] }
    /// How wide the page view is.
    public static var pageWidth: Double { Double(current?.host?.view.bounds.width ?? 0) }
    public static func keepForThisBook(_ only: Bool) { current?.keepForThisBook(only) }
    public static var fontSize: Double { current?.settings.fontSize ?? 0 }
    /// The first words on the page, as the script in the page reports them; nil when it is not running.
    public static var firstWords: String? { current?.firstWords }
    /// Turns a page as a key would.
    public static func turn(_ way: Int) { current?.turnPage(way) }
    public static var isTurning: Bool { current?.turner?.isTurning ?? false }
    public static func setMovement(_ movement: PageMovement) { current?.movement = movement }
    /// Drags a page part of the way as a finger would, holds it, and lets go.
    public static func drag(_ way: Int, to progress: CGFloat, holding: Duration, turning: Bool) async {
        guard let c = current else { return }
        // As the finger does: from here on the page is the reader's to move.
        c.touched = Date()
        await c.turner?.testDrag(way, axis: c.movement, to: progress, pause: holding, turning: turning)
    }
    public static var isPaged: Bool { current?.pdf?.pdfView?.displayMode == .singlePage }
    /// Highlights a match of some words well into the open PDF, standing in for a finger.
    public static func highlightPDF(_ words: String, color: String, note: String? = nil) -> Bool {
        guard let c = current, let all = c.pdf?.pdfView?.document?.findString(words, withOptions: .caseInsensitive),
              let found = all.dropFirst(105).first ?? all.last else { return false }
        return c.addPDFHighlight(found, color: HighlightColor.named(color), note: note) != nil
    }
    public static var highlightCount: Int { current?.highlights.count ?? -1 }
    /// Removes every highlight in the open book, so repeated self-test runs do not pile them up.
    public static func removeHighlights() { if let c = current { for row in c.highlights { c.remove(row) } } }
    public static func drawTestStroke(page: Int) -> Bool { current?.ink?.drawTestStroke(page: page) ?? false }
    public static var pagesWithInk: Int { current?.ink?.pagesWithInk ?? -1 }
    public static func setDrawing(_ on: Bool) { current?.isDrawing = on }
    public static func editFirstHighlight() { current?.editing = current?.highlights.first }
    /// Puts a footnote in the chapter and presses its mark, as a finger would.
    public static func pressFootnote() async -> Bool {
        guard let epub = current?.epub, case .success(let found) = await epub.evaluateJavaScript("""
        (() => {
          const p = document.querySelector('p'); if (!p) return false;
          p.insertAdjacentHTML('beforeend', '<sup><a href="#test-note">7</a></sup>');
          document.body.insertAdjacentHTML('beforeend', '<p id="test-note">7. The words of the note.</p>');
          p.querySelector('a[href="#test-note"]').click(); return true })()
        """) else { return false }
        return found as? Bool == true
    }
    public static var footnote: String? { current?.footnote?.text }
    public static func closeFootnote() { current?.footnote = nil }
    /// How much of the open PDF's page is shown, across and down, and how much of the screen it fills on its longer side.
    public static var shownPart: (width: Double, height: Double, onScreen: Double)? {
        guard let view = current?.pdf?.pdfView, let page = view.currentPage else { return nil }
        let shown = page.bounds(for: view.displayBox), all = page.bounds(for: .cropBox)
        let box = view.convert(shown, from: page)
        // On a wide screen it is the height that a page fills.
        return (shown.width / all.width, shown.height / all.height, max(box.width / view.bounds.width, box.height / view.bounds.height))
    }
    public static func clearSearch() { current?.clearSearch() }
    // The reading aids.
    public static func setRuler(_ on: Bool) { ReadingAids.shared.ruler = on }
    public static func moveRuler(_ way: Int) { current?.moveRuler?(way) }
    public static func setHandsFree(_ on: Bool, pace: Int = 220) {
        ReadingAids.shared.pace = pace
        if on { current?.startHandsFree() } else { current?.stopHandsFree() }
    }
    public static var isHandsFree: Bool { current?.handsFree?.playing ?? false }
    public static var stripOffset: Double? { (current?.strip?.contentOffset.y).map(Double.init) }
    public static func askSpeedReading() { current?.speedAsked = true }
    public static var speedWord: (at: Int, text: String)? { current?.speedReading?.word.map { ($0.at, $0.text) } }
    public static func pauseSpeedReading() { current?.speedReading?.pause() }
    public static func endSpeedReading() { current?.endSpeedReading() }
    /// Where the page on the screen begins and ends in its chapter's text.
    /// The views around a PDF's pages, with their colours, and whether each is the page colour or clear.
    public static var aroundPDF: (views: String, same: Bool)? {
        guard let current, let view = current.pdf?.pdfView else { return nil }
        var lines: [String] = []
        var same = true
        // The same colour written down in two ways is one colour.
        func tone(_ colour: UIColor) -> [Int] {
            var (red, green, blue, alpha): (CGFloat, CGFloat, CGFloat, CGFloat) = (0, 0, 0, 0)
            colour.getRed(&red, green: &green, blue: &blue, alpha: &alpha)
            return [red, green, blue, alpha].map { Int(($0 * 255).rounded()) }
        }
        func look(_ each: UIView) {
            let name = String(describing: type(of: each))
            guard !name.contains("Page") else { return }
            let alpha = each.backgroundColor?.cgColor.alpha ?? 0
            if alpha > 0, let colour = each.backgroundColor, tone(colour) != tone(current.pageBackground) { same = false }
            lines.append("\(name) \(each.backgroundColor?.description ?? "none")")
            each.subviews.forEach(look)
        }
        look(view)
        return (lines.joined(separator: "; "), same)
    }
    public static var shownRange: Range<Int>? { current?.shownRange }
    /// Adds one of the app's own fonts as if it were the person's.
    public static func addFont(named name: String) async -> String? {
        guard let file = Bundle.module.url(forResource: "Atkinson-Regular", withExtension: "woff2", subdirectory: "Fonts") else { return "no font" }
        let copy = FileManager.default.temporaryDirectory.appending(path: name + ".woff2")
        try? FileManager.default.removeItem(at: copy)
        do { try FileManager.default.copyItem(at: file, to: copy) } catch { return error.localizedDescription }
        return await FontShelf.shared.add([copy])
    }
    public static var ownFonts: [String] { FontShelf.shared.families }
    public static func removeFonts() async { for family in FontShelf.shared.families { await FontShelf.shared.remove(family: family) } }
    /// The typeface the open page has loaded and is set in.
    public static func fontInUse(_ family: String) async -> Bool {
        guard case .success(let value)? = await current?.epub?.evaluateJavaScript("[...document.fonts].some(f => f.family.replace(/[\"']/g, '') === '\(family)' && f.status === 'loaded')") else { return false }
        return value as? Bool ?? false
    }
    /// How often the pages had to be opened anew because a move got stuck.
    static var reopenings = 0
    public static var pagesReopened: Int { reopenings }
    /// Every chapter's way from an empty web view to being drawn, for the self-test's log.
    public private(set) static var stages: [(at: Date, what: String)] = []
    static func traced(_ what: String) { stages.append((Date(), what)) }
    /// How long the page on the screen takes to answer at all.
    public static func answerTime() async -> TimeInterval {
        let began = Date()
        _ = await current?.epub?.evaluateJavaScript("1")
        return Date().timeIntervalSince(began)
    }
    public static func standing(goingTo page: Int) -> String { current?.debugStanding(goingTo: page) ?? "no book" }
    public static func whereabouts(goingTo page: Int) async -> String { await current?.debugWhereabouts(goingTo: page) ?? "no book" }
    private static let webViews = NSHashTable<WKWebView>.weakObjects()
    /// How many web views exist: those of the chapter shown and its neighbours, unless some are not let go.
    public static var webViewCount: Int { webViews.allObjects.count }
    private static var webViewsMade = 0
    static func watchLoading(_ controller: WKUserContentController) {
        webViewsMade += 1
        let number = webViewsMade
        stages.append((Date(), "\(number) made"))
        let script = """
        (() => {
          const tell = (what) => window.webkit.messageHandlers.earmarkStage.postMessage(what + ' ' + location.pathname.split('/').pop() + ' ' + document.visibilityState);
          tell('start');
          document.addEventListener('DOMContentLoaded', () => tell('parsed'));
          addEventListener('load', () => { tell('loaded'); requestAnimationFrame(() => tell('drawn')); setTimeout(() => tell('timer'), 0) });
        })()
        """
        controller.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        controller.add(StageListener { page, what in
            stages.append((Date(), "\(number) \(what)"))
            if let page, !webViews.contains(page) { webViews.add(page) }
        }, name: "earmarkStage")
    }
    public static func change(_ edit: (inout ReaderSettings) -> Void) { if let c = current { var s = c.settings; edit(&s); c.settings = s } }
}
#endif
#endif
