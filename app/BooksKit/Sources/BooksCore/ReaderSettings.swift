import Foundation

/// The reader's typography choices, shared by every book and kept on the device.
public struct ReaderSettings: Codable, Equatable, Sendable {
    public enum Theme: String, Codable, CaseIterable, Sendable {
        case auto
        case light, cream, paper, sepia, green, sky, cherry, solarized
        case gray, slate, gruvbox, nord, deepSea, midnight, plum, dark
        /// Colours of one's own, kept in `ownColors`.
        case custom
        public var label: String {
            switch self {
            case .auto: return "Auto"
            case .light: return "White"
            case .cream: return "Cream"
            case .paper: return "Paper"
            case .sepia: return "Sepia"
            case .green: return "Green"
            case .sky: return "Sky"
            case .cherry: return "Cherry"
            case .solarized: return "Solarized"
            case .gray: return "Grey"
            case .slate: return "Slate"
            case .gruvbox: return "Gruvbox"
            case .nord: return "Nord"
            case .deepSea: return "Deep sea"
            case .midnight: return "Midnight"
            case .plum: return "Plum"
            case .dark: return "Black"
            case .custom: return "Mine"
            }
        }
        /// Nil for Auto, which follows the device, and for one's own.
        public var colors: PageColors? {
            switch self {
            case .auto, .custom: return nil
            case .light: return PageColors(page: "#FFFFFF", ink: "#121212")
            case .cream: return PageColors(page: "#F3EAD6", ink: "#24312F")
            case .paper: return PageColors(page: "#F7F4EC", ink: "#22201C")
            case .sepia: return PageColors(page: "#FAF4E8", ink: "#3B2F20")
            case .green: return PageColors(page: "#CFE8D2", ink: "#22352A")
            case .sky: return PageColors(page: "#DDE9F4", ink: "#1D2E3F")
            case .cherry: return PageColors(page: "#F9E3E5", ink: "#43212A")
            case .solarized: return PageColors(page: "#FDF6E3", ink: "#4A5B62")
            case .gray: return PageColors(page: "#4A4A4C", ink: "#E2E2E2")
            case .slate: return PageColors(page: "#1C1C1E", ink: "#D6D6D8")
            case .gruvbox: return PageColors(page: "#282828", ink: "#EBDBB2")
            case .nord: return PageColors(page: "#2E3440", ink: "#D8DEE9")
            case .deepSea: return PageColors(page: "#002B36", ink: "#A9B8B8")
            case .midnight: return PageColors(page: "#10182B", ink: "#C6D1E5")
            case .plum: return PageColors(page: "#2B1A22", ink: "#E6CDD6")
            case .dark: return PageColors(page: "#000000", ink: "#D6D6D6")
            }
        }
        /// Those that Auto can turn to by day and by night.
        public static let lights: [Theme] = [.light, .cream, .paper, .sepia, .green, .sky, .cherry, .solarized]
        public static let darks: [Theme] = [.gray, .slate, .gruvbox, .nord, .deepSea, .midnight, .plum, .dark]
    }

    /// The colours of the page, with the device in light or dark mode.
    public func colors(systemDark: Bool) -> PageColors {
        let plain = PageColors(page: "#FFFFFF", ink: "#121212")
        switch theme {
        case .auto: return (systemDark ? darkTheme : lightTheme).colors ?? plain
        case .custom: return ownColors
        default: return theme.colors ?? plain
        }
    }

    public enum Columns: String, Codable, CaseIterable, Sendable {
        case auto, one, two
        public var label: String {
            switch self {
            case .auto: return "Auto"
            case .one: return "One"
            case .two: return "Two"
            }
        }
    }

    /// nil keeps the book's own typeface.
    public var fontFamily: String? = "Literata"
    /// Chapter names in Earmark's lettering and the colour of the cover, or as the book has them.
    public var earmarkTitles: Bool = true
    /// 1.0 is the book's size.
    public var fontSize: Double = 1.1
    public var lineHeight: Double = 1.55
    /// 1.0 is the standard page margin.
    public var pageMargins: Double = 1.2
    public var theme: Theme = .auto
    /// What Auto shows while the device is in light mode, and in dark mode.
    public var lightTheme: Theme = .cream
    public var darkTheme: Theme = .dark
    public var ownColors = PageColors(page: "#F3ECDD", ink: "#2B2621")
    public var texture: PageTexture = .none
    public var justify: Bool = false
    public var scroll: Bool = false
    /// When on, the book's own spacing and alignment win over the two settings above.
    public var publisherStyles: Bool = false
    /// Columns of text on a wide screen.
    public var columns: Columns = .auto
    /// How one page gives way to the next.
    public var turnStyle: TurnStyle = .slide
    public var animatePageTurns: Bool {
        get { turnStyle != .none }
        set { if newValue != animatePageTurns { turnStyle = newValue ? .slide : .none } }
    }
    /// What the top and the two bottom corners of the page say.
    public var topLine: PageLine = .chapter
    public var leftLine: PageLine = .pagesLeft
    public var rightLine: PageLine = .page
    /// Pages turn with a swipe up instead of a swipe sideways.
    public var turnsDown: Bool = false
    public var hyphenate: Bool = true
    /// Extra space between paragraphs, in lines; 0 keeps first-line indents only.
    public var paragraphSpacing: Double = 0
    /// Extra space between letters and between words, in ems.
    public var letterSpacing: Double = 0
    public var wordSpacing: Double = 0
    /// Heavier or lighter text; 1.0 is the typeface's normal weight.
    public var fontWeight: Double = 1.0
    /// Warmer pages, for the eyes at night.
    public var warmth: PageWarmth = .off
    public var warmthStrength: Double = 0.6
    /// PDFs are shown without the empty edges of their pages.
    public var trimsPDF: Bool = true
    /// Marks each word as the audiobook says it.
    public var marksWords: Bool = true
    /// A finger moved up or down the left edge of the page changes the brightness.
    public var edgeBrightness: Bool = true

    public init() {}

    // Settings saved by an earlier version lack the newer keys; they keep their defaults.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        fontFamily = try c.decodeIfPresent(String.self, forKey: .fontFamily)
        fontSize = try c.decodeIfPresent(Double.self, forKey: .fontSize) ?? 1.0
        lineHeight = try c.decodeIfPresent(Double.self, forKey: .lineHeight) ?? 1.4
        pageMargins = try c.decodeIfPresent(Double.self, forKey: .pageMargins) ?? 1.0
        theme = (try? c.decodeIfPresent(Theme.self, forKey: .theme)) ?? .auto
        justify = try c.decodeIfPresent(Bool.self, forKey: .justify) ?? false
        scroll = try c.decodeIfPresent(Bool.self, forKey: .scroll) ?? false
        publisherStyles = try c.decodeIfPresent(Bool.self, forKey: .publisherStyles) ?? true
        columns = (try? c.decodeIfPresent(Columns.self, forKey: .columns)) ?? .auto
        // Before there were styles, turning was animated or it was not.
        let animated = (try? decoder.container(keyedBy: OldKeys.self).decodeIfPresent(Bool.self, forKey: .animatePageTurns)) ?? true
        turnStyle = (try? c.decodeIfPresent(TurnStyle.self, forKey: .turnStyle)) ?? (animated ? .slide : .none)
        lightTheme = (try? c.decodeIfPresent(Theme.self, forKey: .lightTheme)) ?? .light
        darkTheme = (try? c.decodeIfPresent(Theme.self, forKey: .darkTheme)) ?? .dark
        ownColors = (try? c.decodeIfPresent(PageColors.self, forKey: .ownColors)) ?? ownColors
        texture = (try? c.decodeIfPresent(PageTexture.self, forKey: .texture)) ?? .none
        topLine = (try? c.decodeIfPresent(PageLine.self, forKey: .topLine)) ?? .chapter
        leftLine = (try? c.decodeIfPresent(PageLine.self, forKey: .leftLine)) ?? .pagesLeft
        rightLine = (try? c.decodeIfPresent(PageLine.self, forKey: .rightLine)) ?? .page
        turnsDown = try c.decodeIfPresent(Bool.self, forKey: .turnsDown) ?? false
        hyphenate = try c.decodeIfPresent(Bool.self, forKey: .hyphenate) ?? true
        paragraphSpacing = try c.decodeIfPresent(Double.self, forKey: .paragraphSpacing) ?? 0
        letterSpacing = try c.decodeIfPresent(Double.self, forKey: .letterSpacing) ?? 0
        wordSpacing = try c.decodeIfPresent(Double.self, forKey: .wordSpacing) ?? 0
        fontWeight = try c.decodeIfPresent(Double.self, forKey: .fontWeight) ?? 1.0
        warmth = (try? c.decodeIfPresent(PageWarmth.self, forKey: .warmth)) ?? .off
        warmthStrength = try c.decodeIfPresent(Double.self, forKey: .warmthStrength) ?? 0.6
        marksWords = try c.decodeIfPresent(Bool.self, forKey: .marksWords) ?? true
        trimsPDF = try c.decodeIfPresent(Bool.self, forKey: .trimsPDF) ?? true
        edgeBrightness = try c.decodeIfPresent(Bool.self, forKey: .edgeBrightness) ?? true
        if let titles = try c.decodeIfPresent(Bool.self, forKey: .earmarkTitles) {
            earmarkTitles = titles
        } else {
            // From before Earmark had a look of its own. Somebody who never chose
            // one for the text gets it, and any other choice stands.
            earmarkTitles = false
            if matches(Self.booksOwn) { self = applying(Self.presets[0]) }
            if lightTheme == .light { lightTheme = .cream }
        }
    }

    /// The look every book had before: whatever its publisher set.
    private static let booksOwn: Preset = {
        var s = ReaderSettings()
        s.fontFamily = nil
        s.earmarkTitles = false
        s.fontSize = 1.0
        s.lineHeight = 1.4
        s.pageMargins = 1.0
        s.publisherStyles = true
        return Preset(name: "Book's own", symbol: "book.closed", settings: s)
    }()

    private enum OldKeys: String, CodingKey { case animatePageTurns }

    public static let paragraphSpacingRange: ClosedRange<Double> = 0...2
    public static let letterSpacingRange: ClosedRange<Double> = 0...0.3
    public static let wordSpacingRange: ClosedRange<Double> = 0...0.6
    public static let fontWeightRange: ClosedRange<Double> = 0.6...1.8

    public static let fontFamilies: [String] = [
        "Literata", "Atkinson Hyperlegible", "Iowan Old Style", "Palatino", "Georgia", "Athelas", "Seravek", "Helvetica Neue", "OpenDyslexic",
    ]
    public static let fontSizeRange: ClosedRange<Double> = 0.7...2.6
    public static let lineHeightRange: ClosedRange<Double> = 1.0...2.2
    public static let pageMarginsRange: ClosedRange<Double> = 0.4...2.4

    /// A named set of typography choices. Applying one leaves the theme and
    /// the pages-or-scroll choice alone.
    public struct Preset: Identifiable, Equatable, Sendable {
        public var name: String
        public var symbol: String
        public var settings: ReaderSettings
        public var id: String { name }
    }

    private static func make(_ family: String?, size: Double, line: Double, margins: Double, justify: Bool = false) -> ReaderSettings {
        var s = ReaderSettings()
        s.fontFamily = family
        s.fontSize = size
        s.lineHeight = line
        s.pageMargins = margins
        s.justify = justify
        s.publisherStyles = false
        return s
    }

    public static let presets: [Preset] = [
        Preset(name: "Earmark", symbol: "book", settings: ReaderSettings()),
        booksOwn,
        Preset(name: "Comfortable", symbol: "sofa", settings: make("Literata", size: 1.1, line: 1.6, margins: 1.2)),
        Preset(name: "Compact", symbol: "rectangle.compress.vertical", settings: make("Georgia", size: 0.9, line: 1.3, margins: 0.7, justify: true)),
        Preset(name: "Large print", symbol: "textformat.size.larger", settings: make("Seravek", size: 1.5, line: 1.7, margins: 0.8)),
    ]

    /// This preset's typography with the current theme and scroll choice kept.
    public func applying(_ preset: Preset) -> ReaderSettings {
        var next = self
        let look = preset.settings
        next.fontFamily = look.fontFamily
        next.earmarkTitles = look.earmarkTitles
        next.fontSize = look.fontSize
        next.fontWeight = look.fontWeight
        next.lineHeight = look.lineHeight
        next.pageMargins = look.pageMargins
        next.justify = look.justify
        next.publisherStyles = look.publisherStyles
        next.hyphenate = look.hyphenate
        next.paragraphSpacing = look.paragraphSpacing
        next.letterSpacing = look.letterSpacing
        next.wordSpacing = look.wordSpacing
        return next
    }

    /// Whether the typography (not theme or scroll) matches a preset.
    public func matches(_ preset: Preset) -> Bool { applying(preset) == self }

    private static let customKey = "reader.settings.custom"

    /// The typography the user saved as their own, if any.
    public static func loadCustom(from defaults: UserDefaults = .standard) -> Preset? {
        guard let data = defaults.data(forKey: customKey),
              let settings = try? JSONDecoder().decode(ReaderSettings.self, from: data) else { return nil }
        return Preset(name: "Mine", symbol: "person", settings: settings)
    }

    public func saveAsCustom(to defaults: UserDefaults = .standard) {
        if let data = try? JSONEncoder().encode(self) { defaults.set(data, forKey: Self.customKey) }
    }

    private static let key = "reader.settings"

    public static func load(from defaults: UserDefaults = .standard) -> ReaderSettings {
        guard let data = defaults.data(forKey: key),
              let settings = try? JSONDecoder().decode(ReaderSettings.self, from: data) else { return ReaderSettings() }
        return settings
    }

    public func save(to defaults: UserDefaults = .standard) {
        if let data = try? JSONEncoder().encode(self) { defaults.set(data, forKey: Self.key) }
    }

    /// The settings kept for one book only, if it has its own.
    public static func load(book: String, from defaults: UserDefaults = .standard) -> ReaderSettings? {
        defaults.data(forKey: "\(key).book.\(book)").flatMap { try? JSONDecoder().decode(ReaderSettings.self, from: $0) }
    }

    /// Keeps settings for one book; nil lets it follow the others again.
    public static func keep(_ settings: ReaderSettings?, book: String, in defaults: UserDefaults = .standard) {
        let name = "\(key).book.\(book)"
        if let settings, let data = try? JSONEncoder().encode(settings) { defaults.set(data, forKey: name) } else { defaults.removeObject(forKey: name) }
    }

    /// How the pages of an EPUB are gone through.
    public var movement: PageMovement {
        get { scroll ? .scroll : turnsDown ? .down : .sideways }
        set {
            scroll = newValue == .scroll
            if newValue != .scroll { turnsDown = newValue == .down }
        }
    }
}

/// How the reader moves through a book.
public enum PageMovement: String, CaseIterable, Sendable {
    /// A page at a time, swiped sideways.
    case sideways
    /// A page at a time, swiped up.
    case down
    /// One long strip.
    case scroll

    public var label: String {
        switch self {
        case .sideways: "Sideways"
        case .down: "Down"
        case .scroll: "Scroll"
        }
    }
    public var symbol: String {
        switch self {
        case .sideways: "arrow.left.arrow.right"
        case .down: "arrow.up.arrow.down"
        case .scroll: "scroll"
        }
    }
}
