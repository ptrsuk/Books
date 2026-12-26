import Foundation

/// When pages take on a warmer colour, as lamps do of an evening.
/// The web reader has the same rule in web/src/reader/warmth.ts.
public enum PageWarmth: String, Codable, CaseIterable, Sendable {
    case off, evenings, always

    public var label: String {
        switch self {
        case .off: "Off"
        case .evenings: "Evenings"
        case .always: "Always"
        }
    }

    /// How far along the warmth is, from 0 to 1. Evenings begin at eight and
    /// end at seven, and it comes and goes over an hour so nobody sees it happen.
    public func amount(at date: Date, calendar: Calendar = .current) -> Double {
        switch self {
        case .off: return 0
        case .always: return 1
        case .evenings:
            let parts = calendar.dateComponents([.hour, .minute], from: date)
            let hour = Double(parts.hour ?? 12) + Double(parts.minute ?? 0) / 60
            if hour >= 20 { return min(1, hour - 20) }
            if hour < 6 { return 1 }
            return max(0, 7 - hour)
        }
    }

    /// What white becomes, as red, green and blue from 0 to 1.
    public static func tint(_ amount: Double) -> (red: Double, green: Double, blue: Double) {
        let a = min(max(amount, 0), 1)
        return (1, 1 - 0.20 * a, 1 - 0.50 * a)
    }
}

/// Finds the empty edges of printed pages, so a PDF can be shown without them.
/// Boxes are fractions of the page from its top left corner.
public enum PageTrim {
    public struct Box: Equatable, Sendable, Codable {
        public var left, top, right, bottom: Double
        public init(left: Double, top: Double, right: Double, bottom: Double) {
            self.left = left; self.top = top; self.right = right; self.bottom = bottom
        }
        public static let whole = Box(left: 0, top: 0, right: 1, bottom: 1)
        public var width: Double { right - left }
        public var height: Double { bottom - top }
        func union(_ other: Box) -> Box {
            Box(left: min(left, other.left), top: min(top, other.top), right: max(right, other.right), bottom: max(bottom, other.bottom))
        }
    }

    /// Where the printing is on a small grey picture of a page, one byte to a
    /// dot; nil for an empty page. The paper is whatever shade its rim mostly is.
    public static func ink(_ dots: [UInt8], width: Int, height: Int) -> Box? {
        guard width > 8, height > 8, dots.count >= width * height else { return nil }
        var shades = [Int](repeating: 0, count: 256)
        for x in 0..<width { shades[Int(dots[x])] += 1; shades[Int(dots[(height - 1) * width + x])] += 1 }
        for y in 0..<height { shades[Int(dots[y * width])] += 1; shades[Int(dots[y * width + width - 1])] += 1 }
        let paper = shades.indices.max { shades[$0] < shades[$1] } ?? 255
        var columns = [Int](repeating: 0, count: width), rows = [Int](repeating: 0, count: height)
        for y in 0..<height {
            for x in 0..<width where abs(Int(dots[y * width + x]) - paper) > 28 {
                columns[x] += 1
                rows[y] += 1
            }
        }
        // A speck of dust on a scan is not printing.
        guard let left = columns.firstIndex(where: { $0 > 1 }), let right = columns.lastIndex(where: { $0 > 1 }),
              let top = rows.firstIndex(where: { $0 > 1 }), let bottom = rows.lastIndex(where: { $0 > 1 }) else { return nil }
        return Box(left: Double(left) / Double(width), top: Double(top) / Double(height),
                   right: Double(right + 1) / Double(width), bottom: Double(bottom + 1) / Double(height))
    }

    /// The part of each page to show. Left and right pages have one box each,
    /// so the text stands still from page to page; a page with more on it than
    /// the others is shown whole enough for all of it. A page nothing is known
    /// of, and a book with no edges worth taking off, is left whole.
    public static func boxes(for inks: [Box?]) -> [Box] {
        func usual(_ side: Int) -> Box? {
            let known = inks.enumerated().filter { $0.offset % 2 == side }.compactMap(\.element)
            guard known.count >= 3 else { return nil }
            // Nearly all of the pages fit in it: covers and full-page pictures have no say.
            func at(_ part: Double, _ values: [Double]) -> Double { values.sorted()[min(values.count - 1, Int(Double(values.count) * part))] }
            return Box(left: at(0.08, known.map(\.left)), top: at(0.08, known.map(\.top)),
                       right: at(0.92, known.map(\.right)), bottom: at(0.92, known.map(\.bottom)))
        }
        guard var odd = usual(0) ?? usual(1), var even = usual(1) ?? usual(0) else { return inks.map { _ in .whole } }
        // The same height and width on both sides, or the size of the text would change with every page.
        let top = min(odd.top, even.top), bottom = max(odd.bottom, even.bottom), width = max(odd.width, even.width)
        func evened(_ box: Box) -> Box {
            let spare = (width - box.width) / 2
            return Box(left: box.left - spare, top: top, right: box.right + spare, bottom: bottom)
        }
        odd = evened(odd)
        even = evened(even)
        return inks.enumerated().map { index, ink in
            guard let ink else { return .whole }
            let box = roomy((index % 2 == 0 ? odd : even).union(ink))
            return box.width > 0.94 && box.height > 0.94 ? .whole : box
        }
    }

    /// With a little paper left around the printing.
    private static func roomy(_ box: Box) -> Box {
        Box(left: max(0, box.left - 0.025), top: max(0, box.top - 0.02), right: min(1, box.right + 0.025), bottom: min(1, box.bottom + 0.02))
    }
}

/// Where a sleep timer stopped an audiobook. Whoever set it was asleep some
/// time before that, so next time there is a way back.
public struct SleepMark: Codable, Equatable, Sendable {
    public var editionID: String
    /// Where the book was when the timer was set, and when it ran out.
    public var from: Int64
    public var to: Int64
    public var at: Date

    public init(editionID: String, from: Int64, to: Int64, at: Date) {
        self.editionID = editionID; self.from = from; self.to = to; self.at = at
    }

    /// Worth asking about after a night's sleep or a long nap, not a pause to
    /// set the timer again, and not weeks later.
    public func isWorthOffering(editionID: String, positionMs: Int64, now: Date = Date()) -> Bool {
        let rested = now.timeIntervalSince(at)
        return editionID == self.editionID && rested >= 20 * 60 && rested < 4 * 86_400
            && to - from >= 60_000 && abs(positionMs - to) < 90_000
    }

    /// The places offered: a few minutes back, and where the timer was set.
    public var choices: [(label: String, positionMs: Int64)] {
        var found = [5, 10, 20].map { ("\($0) min back", to - Int64($0) * 60_000) }.filter { $0.1 > from + 60_000 }
        found.append(("Where I set it", from))
        return found
    }

    private static let key = "player.sleptAt"
    public static func load(from defaults: UserDefaults = .standard) -> SleepMark? {
        defaults.data(forKey: key).flatMap { try? JSONDecoder().decode(SleepMark.self, from: $0) }
    }
    public static func save(_ mark: SleepMark?, to defaults: UserDefaults = .standard) {
        defaults.set(mark.flatMap { try? JSONEncoder().encode($0) }, forKey: key)
    }
}
