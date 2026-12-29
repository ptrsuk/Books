import Foundation

/// The colours the app takes from the cover of the book in hand. The rule is
/// the same on the web: web/src/library/coverColours.ts, tested with the same covers.
public struct CoverColours: Codable, Equatable, Sendable {
    /// Behind everything: the cover's darker colour, taken right down.
    public var ground: String
    /// Buttons and meters: its lighter colour, clear to see on the ground.
    public var accent: String
    /// Words on the accent.
    public var onAccent: String
    /// Chapter names on a light page.
    public var heading: String

    private static let gold = 44.0
    /// How deep the ground is under a cover with next to no colour.
    private static let grey = 0.12
    private static let bins = 24
    private static let step = 360.0 / Double(bins)

    /// The colours of a picture, from its dots as red, green, blue and one more, 0 to 255.
    public init(dots: [UInt8]) {
        let bins = Self.bins, step = Self.step
        var weight = [Double](repeating: 0, count: bins), depth = weight, height = weight, past = weight
        var all = 0.0
        for at in stride(from: 0, to: dots.count - dots.count % 4, by: 4) {
            let r = Double(dots[at]) / 255, g = Double(dots[at + 1]) / 255, b = Double(dots[at + 2]) / 255
            let c = max(r, g, b) - min(r, g, b)
            if c < 0.05 { continue }
            let (h, s, l) = Self.hsl(r, g, b)
            let bin = min(bins - 1, Int(h / step))
            weight[bin] += c
            depth[bin] += c * s
            height[bin] += c * l
            // How far past the start of its bin the colour is.
            past[bin] += c * (h - Double(bin) * step)
            all += c
        }
        // Next to no colour: ink blue and gold.
        if all <= Double(dots.count / 4) * 0.04 {
            self = Self.made(205, Self.grey, Self.gold, 0.7)
            return
        }
        func sum(_ of: [Double], _ bin: Int) -> Double { of[bin] + of[(bin + 1) % bins] + of[(bin + bins - 1) % bins] }
        func best(_ allowed: (Int) -> Bool) -> Int {
            var found = -1
            for bin in 0..<bins where allowed(bin) && (found < 0 || sum(weight, bin) > sum(weight, found)) { found = bin }
            return found
        }
        func about(_ bin: Int) -> (hue: Double, s: Double, l: Double, weight: Double) {
            let found = sum(weight, bin)
            let total = found > 0 ? found : 1
            // Of the bin and its neighbours the middle, so that a colour on the edge of two is still itself.
            let turn = (sum(past, bin) + step * (weight[(bin + 1) % bins] - weight[(bin + bins - 1) % bins])) / total
            return ((Double(bin) * step + turn + 360).truncatingRemainder(dividingBy: 360), sum(depth, bin) / total, sum(height, bin) / total, found)
        }
        let main = about(best { _ in true })
        let mainBin = Int(main.hue / step) % bins
        func apart(_ bin: Int) -> Int { min(abs(bin - mainBin), bins - abs(bin - mainBin)) }
        func isWarm(_ hue: Double) -> Bool { hue < 100 || hue >= 330 }
        // A red book stays red, whatever else is on it.
        if main.hue >= 330 || main.hue < 20 {
            self = Self.made(main.hue, main.s, Self.gold, 0.75)
            return
        }
        // Gold on blue, whichever of the two there is more of.
        let across = about(best { apart($0) >= 3 && isWarm((Double($0) + 0.5) * step) != isWarm(main.hue) })
        if across.weight >= main.weight * 0.05 {
            let (cool, bright) = isWarm(main.hue) ? (across, main) : (main, across)
            self = Self.made(cool.hue, cool.s, bright.hue, bright.s)
            return
        }
        let other = about(best { apart($0) >= 3 })
        if other.weight >= main.weight * 0.04 {
            // Of two alike the darker is the ground and the lighter stands out on it.
            let (dark, bright) = main.l <= other.l ? (main, other) : (other, main)
            self = Self.made(dark.hue, dark.s, bright.hue, bright.s)
            return
        }
        let warm = main.hue >= 15 && main.hue <= 70
        self = Self.made(main.hue, main.s, warm ? main.hue : Self.gold, warm ? main.s : 0.75)
    }

    /// For a book without a cover: from the colour it is bound in.
    public init(binding hue: Double) {
        let (r, g, b) = Self.rgb(hue * 360, 0.45, 0.35)
        self.init(dots: [UInt8(r * 255), UInt8(g * 255), UInt8(b * 255), 255])
    }

    init(ground: String, accent: String, onAccent: String, heading: String) {
        self.ground = ground
        self.accent = accent
        self.onAccent = onAccent
        self.heading = heading
    }

    private static func made(_ groundHue: Double, _ groundDepth: Double, _ found: Double, _ accentDepth: Double) -> CoverColours {
        // Brass, ochre and sand all shine as gold.
        let accentHue = found >= 25 && found <= 60 ? (found + 3 * gold) / 4 : found
        let groundS = groundDepth == grey ? grey : min(0.6, max(0.36, groundDepth * 1.15))
        let ground = light(groundHue, groundS, 0.14)
        let accentS = min(0.86, max(0.8, accentDepth))
        var accentL = 0.66
        while accentL < 0.92, contrast(light(accentHue, accentS, accentL), ground) < 8 { accentL += 0.02 }
        // On the darkest of the light pages it still has to be read.
        var headingL = 0.26
        while headingL > 0.06, contrast(light(groundHue, groundS, headingL), 0.72) < 7 { headingL -= 0.02 }
        return CoverColours(ground: hex(groundHue, groundS, 0.14), accent: hex(accentHue, accentS, accentL),
                            onAccent: hex(groundHue, groundS, 0.1), heading: hex(groundHue, groundS, headingL))
    }

    private static func hsl(_ r: Double, _ g: Double, _ b: Double) -> (Double, Double, Double) {
        let top = max(r, g, b), low = min(r, g, b), l = (top + low) / 2, c = top - low
        if c == 0 { return (0, 0, l) }
        let s = c / (1 - abs(2 * l - 1))
        let h = top == r ? ((g - b) / c + 6).truncatingRemainder(dividingBy: 6) : top == g ? (b - r) / c + 2 : (r - g) / c + 4
        return (h * 60, s, l)
    }

    private static func rgb(_ h: Double, _ s: Double, _ l: Double) -> (Double, Double, Double) {
        let a = s * min(l, 1 - l)
        func part(_ n: Double) -> Double {
            let k = (n + h / 30).truncatingRemainder(dividingBy: 12)
            return l - a * max(-1, min(k - 3, 9 - k, 1))
        }
        return (part(0), part(8), part(4))
    }

    private static func hex(_ h: Double, _ s: Double, _ l: Double) -> String {
        let (r, g, b) = rgb(h, s, l)
        return "#" + [r, g, b].map { part in
            let digits = String(Int((part * 255 + 0.5).rounded(.down)), radix: 16)
            return digits.count < 2 ? "0" + digits : digits
        }.joined()
    }

    private static func light(_ h: Double, _ s: Double, _ l: Double) -> Double {
        let (r, g, b) = rgb(h, s, l)
        func line(_ c: Double) -> Double { c <= 0.03928 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4) }
        return 0.2126 * line(r) + 0.7152 * line(g) + 0.0722 * line(b)
    }
    private static func contrast(_ a: Double, _ b: Double) -> Double { (max(a, b) + 0.05) / (min(a, b) + 0.05) }
}
