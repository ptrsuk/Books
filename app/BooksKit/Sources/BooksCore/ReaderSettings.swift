import Foundation

/// The reader's typography choices, shared by every book and kept on the device.
public struct ReaderSettings: Codable, Equatable, Sendable {
    public enum Theme: String, Codable, CaseIterable, Sendable {
        case auto, light, sepia, green, gray, dark
        public var label: String {
            switch self {
            case .auto: return "Auto"
            case .light: return "White"
            case .sepia: return "Sepia"
            case .green: return "Green"
            case .gray: return "Grey"
            case .dark: return "Black"
            }
        }
        /// Page and ink colours as #RRGGBB; nil for Auto, which follows the device.
        public var colors: (page: String, ink: String)? {
            switch self {
            case .auto: return nil
            case .light: return ("#FFFFFF", "#121212")
            case .sepia: return ("#FAF4E8", "#3B2F20")
            case .green: return ("#CFE8D2", "#22352A")
            case .gray: return ("#4A4A4C", "#E2E2E2")
            case .dark: return ("#000000", "#D6D6D6")
            }
        }
        public var isDark: Bool { self == .gray || self == .dark }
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
    public var fontFamily: String?
    /// 1.0 is the book's size.
    public var fontSize: Double = 1.0
    public var lineHeight: Double = 1.4
    /// 1.0 is the standard page margin.
    public var pageMargins: Double = 1.0
    public var theme: Theme = .auto
    public var justify: Bool = false
    public var scroll: Bool = false
    /// When on, the book's own spacing and alignment win over the two settings above.
    public var publisherStyles: Bool = true
    /// Columns of text on a wide screen.
    public var columns: Columns = .auto
    /// Slide from page to page on a tap, rather than cutting straight to it.
    public var animatePageTurns: Bool = true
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
        animatePageTurns = try c.decodeIfPresent(Bool.self, forKey: .animatePageTurns) ?? true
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
    }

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
        Preset(name: "Book's own", symbol: "book.closed", settings: ReaderSettings()),
        Preset(name: "Comfortable", symbol: "sofa", settings: make("Literata", size: 1.1, line: 1.6, margins: 1.2)),
        Preset(name: "Compact", symbol: "rectangle.compress.vertical", settings: make("Georgia", size: 0.9, line: 1.3, margins: 0.7, justify: true)),
        Preset(name: "Large print", symbol: "textformat.size.larger", settings: make("Seravek", size: 1.5, line: 1.7, margins: 0.8)),
    ]

    /// This preset's typography with the current theme and scroll choice kept.
    public func applying(_ preset: Preset) -> ReaderSettings {
        var next = preset.settings
        next.theme = theme
        next.scroll = scroll
        next.columns = columns
        next.animatePageTurns = animatePageTurns
        next.turnsDown = turnsDown
        next.warmth = warmth
        next.warmthStrength = warmthStrength
        next.trimsPDF = trimsPDF
        next.marksWords = marksWords
        next.edgeBrightness = edgeBrightness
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
