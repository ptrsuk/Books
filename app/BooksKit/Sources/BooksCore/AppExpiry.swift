import Foundation

/// Until when this copy of the app opens. One signed with a free Apple
/// account stops after seven days, and has to be installed again.
public enum AppExpiry {
    /// Nil for a copy that does not stop: from a store, or in the simulator.
    public static let date: Date? = {
        let names = [Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision"),
                     Bundle.main.bundleURL.appendingPathComponent("Contents/embedded.provisionprofile")]
        return names.compactMap { $0 }.lazy.compactMap { try? Data(contentsOf: $0) }.compactMap(expiry(in:)).first
    }()

    /// The date in a signed profile, which is a property list with a signature around it.
    static func expiry(in profile: Data) -> Date? {
        guard let start = profile.range(of: Data("<?xml".utf8)), let end = profile.range(of: Data("</plist>".utf8)), start.lowerBound < end.upperBound,
              let list = try? PropertyListSerialization.propertyList(from: profile[start.lowerBound..<end.upperBound], format: nil) as? [String: Any] else { return nil }
        return list["ExpirationDate"] as? Date
    }

    /// Whether it is time to say so: from two days before.
    public static func isNear(_ date: Date, now: Date = Date()) -> Bool { date.timeIntervalSince(now) < 2 * 86_400 }

    /// When to remind: at six in the evening of the day before, or in an hour if that has passed.
    public static func reminder(for date: Date, now: Date = Date(), calendar: Calendar = .current) -> Date? {
        guard date > now.addingTimeInterval(3600) else { return nil }
        let before = calendar.date(byAdding: .day, value: -1, to: date) ?? date
        let evening = calendar.date(bySettingHour: 18, minute: 0, second: 0, of: before) ?? before
        return max(evening, now.addingTimeInterval(3600))
    }
}
