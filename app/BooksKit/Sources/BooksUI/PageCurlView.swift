#if os(iOS)
import BooksCore
import UIKit

/// A picture of a page that curls over and away, off the page underneath.
/// It is cut into strips: one lying flat, several round the roll and one face
/// down, each a layer of its own, so nothing has to be drawn while it moves.
final class PageCurlView: UIView {
    private let axis: PageMovement
    /// The edge being lifted: 1 is the right or the bottom one, -1 the left.
    private let from: CGFloat
    private let dot: CGFloat
    private var strips: [CALayer] = []
    private var shades: [CALayer] = []
    private var isBack: [Bool] = []
    private let picture: CGImage
    private let paper: CGColor
    private let isDark: Bool
    /// The shadow of the roll on the page underneath, and of the lifted edge on this one.
    private let ahead = CAGradientLayer(), behind = CAGradientLayer()
    private static let steps = 22

    init?(of page: UIView, axis: PageMovement, from: CGFloat, background: UIColor) {
        self.axis = axis
        self.from = from
        dot = max(1, page.traitCollection.displayScale)
        let format = UIGraphicsImageRendererFormat()
        format.scale = dot
        format.opaque = true
        var drawn = false
        let image = UIGraphicsImageRenderer(bounds: page.bounds, format: format).image { context in
            background.setFill()
            context.fill(page.bounds)
            drawn = page.drawHierarchy(in: page.bounds, afterScreenUpdates: false)
                // On a Mac there may be no picture of the page as it was last on the screen.
                || page.drawHierarchy(in: page.bounds, afterScreenUpdates: true)
        }
        guard drawn, let picture = image.cgImage else { return nil }
        self.picture = picture
        var white: CGFloat = 1
        background.resolvedColor(with: page.traitCollection).getWhite(&white, alpha: nil)
        isDark = white < 0.45
        // The back of a dark page is a little lighter than its face, or the curl could not be seen.
        paper = (isDark ? background.mixed(with: .white, by: 0.13) : background.mixed(with: .black, by: 0.03)).cgColor
        super.init(frame: page.frame)
        clipsToBounds = true
        isUserInteractionEnabled = false
        isAccessibilityElement = false
        for gradient in [ahead, behind] {
            gradient.colors = [UIColor.black.withAlphaComponent(isDark ? 0.55 : 0.28).cgColor, UIColor.black.withAlphaComponent(0.08).cgColor, UIColor.clear.cgColor]
            gradient.locations = [0, 0.4, 1]
        }
        layer.addSublayer(ahead)
        for index in 0..<(Self.steps + 2) {
            let strip = CALayer(), shade = CALayer()
            strip.contentsGravity = .resize
            strip.masksToBounds = true
            shade.backgroundColor = UIColor.black.cgColor
            strip.addSublayer(shade)
            layer.addSublayer(strip)
            strips.append(strip)
            shades.append(shade)
            isBack.append(false)
            face(index, back: false)
            if index == 0 { layer.addSublayer(behind) }
        }
        show(0)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    private var along: CGFloat { axis == .down ? bounds.height : bounds.width }
    private var across: CGFloat { axis == .down ? bounds.width : bounds.height }

    private func face(_ index: Int, back: Bool) {
        isBack[index] = back
        strips[index].contents = back ? nil : picture
        strips[index].backgroundColor = back ? paper : nil
    }

    private func round(_ value: CGFloat) -> CGFloat { (value * dot).rounded() / dot }

    /// A stretch of the page, measured from the edge it is bound at.
    private func box(_ a: CGFloat, _ b: CGFloat, grown: CGFloat = 0) -> CGRect {
        let low = round(min(a, b)), high = round(max(a, b))
        let start = from > 0 ? low : along - high
        let out = across * grown
        return axis == .down ? CGRect(x: -out, y: start, width: across + 2 * out, height: high - low)
            : CGRect(x: start, y: -out, width: high - low, height: across + 2 * out)
    }

    func show(_ progress: CGFloat) {
        let width = along
        guard width > 0 else { return }
        let curl = PageCurl(width: width, progress: progress)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        for (index, piece) in curl.pieces(Self.steps).enumerated() {
            let start = curl.place(piece.from), end = curl.place(piece.to)
            let middle = curl.place((piece.from + piece.to) / 2)
            let back = middle.angle > .pi / 2
            if back != isBack[index] { face(index, back: back) }
            let strip = strips[index]
            // What is nearer the eye looks a little larger.
            strip.frame = box(start.at, end.at, grown: middle.height / width / 12)
            strip.isHidden = piece.to - piece.from < 0.01
            if !back {
                let a = piece.from / width, b = piece.to / width
                let low = from > 0 ? a : 1 - b
                strip.contentsRect = axis == .down ? CGRect(x: 0, y: low, width: 1, height: b - a) : CGRect(x: low, y: 0, width: b - a, height: 1)
            }
            shades[index].frame = strip.bounds
            let turned = CGFloat(middle.angle)
            shades[index].opacity = Float(back ? 0.05 + 0.27 * (1 + cos(turned)) : 0.32 * sin(turned))
        }
        // Shadows are darkest while the page is well up in the air.
        let up = Float(min(1, progress * 6) * min(1, (1 - progress) * 5))
        let roll = min(curl.fold + curl.radius, width)
        ahead.frame = box(roll - 1, roll + curl.radius * 1.6)
        ahead.opacity = up
        let edge = curl.place(width)
        behind.isHidden = edge.angle < .pi
        behind.frame = box(edge.at - curl.radius * 0.7, edge.at + 1)
        behind.opacity = up
        let forward = from > 0
        func aim(_ gradient: CAGradientLayer, outwards: Bool) {
            let near: CGFloat = outwards == forward ? 0 : 1
            gradient.startPoint = axis == .down ? CGPoint(x: 0.5, y: near) : CGPoint(x: near, y: 0.5)
            gradient.endPoint = axis == .down ? CGPoint(x: 0.5, y: 1 - near) : CGPoint(x: 1 - near, y: 0.5)
        }
        aim(ahead, outwards: true)
        aim(behind, outwards: false)
        CATransaction.commit()
    }
}

/// Moves a number to where it should be as a spring would, frame by frame,
/// for what cannot be left to an animation of the system's.
@MainActor
final class SpringRun: NSObject {
    private var link: CADisplayLink?
    private var last: CFTimeInterval = 0
    private var value: Double, speed: Double
    private let target: Double, stiffness: Double
    private let moved: (Double) -> Void, done: () -> Void

    init(from value: Double, to target: Double, speed: Double, stiffness: Double = 9, moved: @escaping (Double) -> Void, done: @escaping () -> Void) {
        self.value = value
        self.target = target
        self.speed = speed
        self.stiffness = stiffness
        self.moved = moved
        self.done = done
        super.init()
        let link = CADisplayLink(target: self, selector: #selector(tick))
        link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
        link.add(to: .main, forMode: .common)
        self.link = link
    }

    @objc private func tick(_ link: CADisplayLink) {
        defer { last = link.timestamp }
        guard last > 0 else { return }
        // A frame that came late does not make it leap.
        var left = min(link.timestamp - last, 0.05)
        while left > 0 {
            let step = min(left, 0.004)
            speed += (-stiffness * stiffness * (value - target) - 2 * stiffness * speed) * step
            value += speed * step
            left -= step
        }
        if abs(value - target) < 0.002, abs(speed) < 0.05 {
            stop()
            moved(target)
            done()
        } else {
            moved(value)
        }
    }

    func stop() {
        link?.invalidate()
        link = nil
    }
}

extension UIColor {
    func mixed(with other: UIColor, by part: CGFloat) -> UIColor {
        var a = (r: CGFloat(0), g: CGFloat(0), b: CGFloat(0), a: CGFloat(0)), c = a
        getRed(&a.r, green: &a.g, blue: &a.b, alpha: &a.a)
        other.getRed(&c.r, green: &c.g, blue: &c.b, alpha: &c.a)
        return UIColor(red: a.r + (c.r - a.r) * part, green: a.g + (c.g - a.g) * part, blue: a.b + (c.b - a.b) * part, alpha: 1)
    }

    /// From "#RRGGBB".
    convenience init(hex: String) {
        let parts = PageColors.parts(hex) ?? (1, 1, 1)
        self.init(red: parts.red, green: parts.green, blue: parts.blue, alpha: 1)
    }
}
#endif
