import Foundation

/// The colours of a page and its ink, as #RRGGBB.
/// The web reader has the same ones in web/src/reader/prefs.ts.
public struct PageColors: Codable, Equatable, Hashable, Sendable {
    public var page: String
    public var ink: String
    public init(page: String, ink: String) {
        self.page = page
        self.ink = ink
    }

    /// Red, green and blue from 0 to 1.
    public static func parts(_ hex: String) -> (red: Double, green: Double, blue: Double)? {
        let digits = hex.hasPrefix("#") ? hex.dropFirst() : hex[...]
        guard digits.count == 6, let value = UInt32(digits, radix: 16) else { return nil }
        return (Double((value >> 16) & 0xFF) / 255, Double((value >> 8) & 0xFF) / 255, Double(value & 0xFF) / 255)
    }

    public static func hex(red: Double, green: Double, blue: Double) -> String {
        func byte(_ value: Double) -> Int { Int((min(max(value, 0), 1) * 255).rounded()) }
        return String(format: "#%02X%02X%02X", byte(red), byte(green), byte(blue))
    }

    /// How light a colour is to the eye, from 0 to 1 (the WCAG measure).
    static func light(_ hex: String) -> Double {
        guard let p = parts(hex) else { return 1 }
        func linear(_ c: Double) -> Double { c <= 0.03928 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4) }
        return 0.2126 * linear(p.red) + 0.7152 * linear(p.green) + 0.0722 * linear(p.blue)
    }

    public var isDark: Bool { Self.light(page) < 0.18 }

    /// From 1 (the same colour) to 21 (black on white). Under 4.5 is tiring to read.
    public var contrast: Double {
        let a = Self.light(page), b = Self.light(ink)
        return (max(a, b) + 0.05) / (min(a, b) + 0.05)
    }
}

/// How one page gives way to the next.
public enum TurnStyle: String, Codable, CaseIterable, Sendable {
    /// The old page slides off the new one.
    case slide
    /// It curls over, as paper does.
    case curl
    case fade
    case none

    public var label: String {
        switch self {
        case .slide: "Slide"
        case .curl: "Curl"
        case .fade: "Fade"
        case .none: "None"
        }
    }
}

/// What a corner of the page can say while the controls are away.
public enum PageLine: String, Codable, CaseIterable, Sendable {
    case none, title, chapter, page, percent, pagesLeft, chapterTime, bookTime, clock, battery

    public var label: String {
        switch self {
        case .none: "Nothing"
        case .title: "Book title"
        case .chapter: "Chapter"
        case .page: "Page number"
        case .percent: "How far through"
        case .pagesLeft: "Pages left in chapter"
        case .chapterTime: "Time left in chapter"
        case .bookTime: "Time left in book"
        case .clock: "Clock"
        case .battery: "Battery"
        }
    }
}

/// What the page seems to be made of. A small tile of greys is worked out
/// here, and laid over the page as light and shade. The web reader makes the
/// same tiles in web/src/reader/texture.ts.
public enum PageTexture: String, Codable, CaseIterable, Sendable {
    case none, paper, linen, parchment

    public var label: String {
        switch self {
        case .none: "Smooth"
        case .paper: "Paper"
        case .linen: "Linen"
        case .parchment: "Parchment"
        }
    }

    /// The tile is this many dots across and down: half as many points, as a sharp screen has two to a point.
    public static let side = 256

    /// Numbers that look random and are the same every time.
    struct Dice {
        var state: UInt32
        mutating func next() -> Double {
            state = state &* 1_664_525 &+ 1_013_904_223
            return Double(state >> 8) / 16_777_216
        }
    }

    /// Smooth patches about `size` dots wide, from 0 to 1, that meet at the tile's edges.
    static func patches(_ size: Int, seed: UInt32) -> [Double] {
        let count = side / size
        var dice = Dice(state: seed)
        let corners = (0..<count * count).map { _ in dice.next() }
        var out = [Double](repeating: 0, count: side * side)
        func ease(_ t: Double) -> Double { t * t * (3 - 2 * t) }
        for y in 0..<side {
            let row = y / size, down = ease(Double(y % size) / Double(size))
            for x in 0..<side {
                let column = x / size, along = ease(Double(x % size) / Double(size))
                func corner(_ r: Int, _ c: Int) -> Double { corners[(r % count) * count + c % count] }
                let top = corner(row, column) * (1 - along) + corner(row, column + 1) * along
                let bottom = corner(row + 1, column) * (1 - along) + corner(row + 1, column + 1) * along
                out[y * side + x] = top * (1 - down) + bottom * down
            }
        }
        return out
    }

    /// How much is taken off each dot's light: 0 is none, 255 is all of it.
    public func tile() -> [UInt8] {
        let side = Self.side
        var shade = [Double](repeating: 0, count: side * side)
        func add(_ size: Int, _ depth: Double, _ seed: UInt32) {
            for (index, value) in Self.patches(size, seed: seed).enumerated() { shade[index] += value * depth }
        }
        switch self {
        case .none: break
        case .paper:
            add(1, 0.035, 11)
            add(2, 0.035, 12)
            add(8, 0.02, 13)
        case .linen:
            var dice = Dice(state: 21)
            let down = (0..<side).map { _ in 0.6 + 0.4 * dice.next() }
            let across = (0..<side).map { _ in 0.6 + 0.4 * dice.next() }
            for y in 0..<side {
                for x in 0..<side {
                    // Threads over and under one another, two dots thick.
                    let over = (x / 2 + y / 2) % 2 == 0
                    shade[y * side + x] = over ? 0.055 * down[x] : 0.02 * across[y]
                    if (over ? x : y) % 2 == 1 { shade[y * side + x] += 0.025 }
                }
            }
        case .parchment:
            // Broad and faint: any stronger, and it looks stained.
            add(128, 0.045, 31)
            add(64, 0.025, 32)
            add(4, 0.02, 33)
            add(1, 0.035, 34)
        }
        return shade.map { UInt8(min(max($0, 0), 1) * 255) }
    }
}

/// The shape of a page as it curls over: flat up to the fold, round a roll,
/// and then flat again, lying face down over the rest of itself. Lengths run
/// from the edge the page is bound at to the edge being lifted.
public struct PageCurl: Equatable, Sendable {
    public let width: Double
    /// Of the roll the page goes round.
    public let radius: Double
    /// Where the page leaves the ground.
    public let fold: Double

    /// - Parameter progress: 0 is a page lying flat, 1 one that is gone.
    public init(width: Double, progress: Double) {
        self.width = width
        // It starts tight, as a lifted corner is, and opens out.
        let p = min(max(progress, 0), 1)
        radius = width * (0.03 + 0.07 * min(1, p * 3))
        fold = width - p * (width + radius)
    }

    /// Where a line of the page has come to, how high it is, and how far round it has gone (0 to pi).
    public func place(_ along: Double) -> (at: Double, height: Double, angle: Double) {
        let past = along - fold
        if past <= 0 { return (along, 0, 0) }
        let angle = past / radius
        if angle < .pi { return (fold + radius * sin(angle), radius * (1 - cos(angle)), angle) }
        return (fold - (past - .pi * radius), 2 * radius, .pi)
    }

    /// The page in pieces from the bound edge outwards: one that lies flat, `steps`
    /// round the roll, and one face down. Some are empty.
    public func pieces(_ steps: Int) -> [(from: Double, to: Double)] {
        let start = min(max(fold, 0), width), end = min(max(fold + .pi * radius, 0), width)
        var out = [(from: 0.0, to: start)]
        for step in 0..<steps {
            out.append((from: start + (end - start) * Double(step) / Double(steps), to: start + (end - start) * Double(step + 1) / Double(steps)))
        }
        out.append((from: end, to: width))
        return out
    }
}
