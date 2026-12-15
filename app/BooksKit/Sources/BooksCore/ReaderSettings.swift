import Foundation

/// The reader's typography choices, shared by every book and kept on the device.
public struct ReaderSettings: Codable, Equatable, Sendable {
    public enum Theme: String, Codable, CaseIterable, Sendable {
        case auto, light, sepia, dark
        public var label: String {
            switch self {
            case .auto: return "Auto"
            case .light: return "Light"
            case .sepia: return "Sepia"
            case .dark: return "Dark"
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

    public init() {}

    public static let fontFamilies: [String] = [
        "Iowan Old Style", "Palatino", "Georgia", "Athelas", "Seravek", "Helvetica Neue", "OpenDyslexic",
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
        Preset(name: "Comfortable", symbol: "sofa", settings: make("Iowan Old Style", size: 1.1, line: 1.6, margins: 1.2)),
        Preset(name: "Compact", symbol: "rectangle.compress.vertical", settings: make("Georgia", size: 0.9, line: 1.3, margins: 0.7, justify: true)),
        Preset(name: "Large print", symbol: "textformat.size.larger", settings: make("Seravek", size: 1.5, line: 1.7, margins: 0.8)),
    ]

    /// This preset's typography with the current theme and scroll choice kept.
    public func applying(_ preset: Preset) -> ReaderSettings {
        var next = preset.settings
        next.theme = theme
        next.scroll = scroll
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
