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
