#if os(iOS)
import BooksCore
import UIKit

/// Turns pages by sliding, curling or fading the old one away off the new one
/// lying underneath, sideways or up. A drag moves the page with the finger, and letting go
/// either finishes the turn or puts the page back. The new page is shown by
/// `step`, which may take a moment; the old one stays in place until then.
@MainActor
final class PageTurner: NSObject, UIGestureRecognizerDelegate {
    /// The view that shows the pages. A picture of it is what slides away.
    private let page: UIView
    /// Goes one page on (1) or back (-1) with no animation; false at the ends of the book.
    private let step: (_ way: Int) async -> Bool
    /// Which way a drag turns pages just now; nil when dragging is not for turning.
    var dragAxis: () -> PageMovement? = { nil }
    /// Whether a drag from this point may turn the page this way.
    var mayDrag: (_ way: Int, _ from: CGPoint) -> Bool = { _, _ in true }
    /// Whether there is a page this way, where that is known beforehand.
    var hasPage: (_ way: Int) -> Bool = { _ in true }
    /// The next page is on the left.
    var rightToLeft: () -> Bool = { false }
    /// How the old page goes; with none, the new one is simply there.
    var style: () -> TurnStyle = { .slide }
    var background: () -> UIColor = { .systemBackground }

    /// Nothing is to move sideways just now.
    var onlyDown: () -> Bool = { false }
    /// A chapter shown as one long strip. Pulling on where it has come to its end asks for the next one.
    var strip: () -> UIScrollView? = { nil }
    var pastTheEnd: (_ way: Int) -> Void = { _ in }
    /// The drag under way goes sideways where only down counts.
    private var ignoring = false
    private var pull: UIPanGestureRecognizer?
    /// Which ends of the strip were in sight when the finger came down.
    private var ends = (top: false, foot: false)

    private struct Turn {
        let id: Int
        /// The old page's picture.
        let picture: UIView
        let axis: PageMovement
        let way: Int
        /// Where the new page comes from: 1 is the right or the bottom.
        let from: CGFloat
        let extent: CGFloat
        let stepped: Task<Bool, Never>
        let style: TurnStyle
        var progress: CGFloat = 0
        /// Being put back rather than turned.
        var undoing = false
    }

    private var turn: Turn?
    private var animator: UIViewPropertyAnimator?
    /// A curl is moved frame by frame.
    private var spring: SpringRun?
    /// Every step waits for the one before it.
    private var lastStep: Task<Bool, Never>?
    private var turns = 0
    /// A drag with no page to turn to only gives a little.
    private var pulling = false
    /// How much of the way the new page moves, against the old one's whole way.
    private let depth: CGFloat = 0.25

    init(page: UIView, step: @escaping (_ way: Int) async -> Bool) {
        self.page = page
        self.step = step
        super.init()
        let pan = UIPanGestureRecognizer(target: self, action: #selector(dragged))
        pan.maximumNumberOfTouches = 1
        // Two fingers on a trackpad, on an iPad or a Mac.
        pan.allowedScrollTypesMask = .continuous
        pan.delegate = self
        page.addGestureRecognizer(pan)
        let pull = UIPanGestureRecognizer(target: self, action: #selector(pulled))
        pull.maximumNumberOfTouches = 1
        pull.allowedScrollTypesMask = .continuous
        pull.cancelsTouchesInView = false
        pull.delegate = self
        page.addGestureRecognizer(pull)
        self.pull = pull
    }

    // MARK: A tap or a key

    func go(_ way: Int, axis: PageMovement) {
        finishNow()
        guard hasPage(way) else { return }
        guard style() != .none, let id = begin(way, axis: axis) else {
            take(way)
            return
        }
        settle(id, velocity: 0)
    }

    // MARK: A drag

    func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
        guard let pan = recognizer as? UIPanGestureRecognizer else { return false }
        let speed = pan.velocity(in: page.superview), moved = pan.translation(in: page.superview)
        if pan === pull { return abs(speed.y) > abs(speed.x) * 1.5 && strip() != nil }
        ignoring = abs(speed.x) > abs(speed.y) * 1.2 && onlyDown()
        if ignoring {
            let now = pan.location(in: page)
            return mayDrag(1, CGPoint(x: now.x - moved.x, y: now.y - moved.y))
        }
        guard let axis = dragAxis() else { return false }
        let along = axis == .down ? speed.y : speed.x, across = axis == .down ? speed.x : speed.y
        guard abs(along) > abs(across) * 1.2 else { return false }
        let now = pan.location(in: page)
        return mayDrag(way(along, axis), CGPoint(x: now.x - moved.x, y: now.y - moved.y))
    }

    /// The page view's own scrolling waits to hear that a drag is not a page turn.
    func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
        recognizer !== pull && other is UIPanGestureRecognizer && other.view is UIScrollView && (dragAxis() != nil || onlyDown())
    }

    func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith _: UIGestureRecognizer) -> Bool {
        recognizer === pull
    }

    @objc private func pulled(_ pull: UIPanGestureRecognizer) {
        guard let strip = strip() else { return }
        let last = strip.contentSize.height + strip.adjustedContentInset.bottom - strip.bounds.height
        let now = (top: strip.contentOffset.y <= -strip.adjustedContentInset.top + 2, foot: strip.contentOffset.y >= last - 2)
        switch pull.state {
        case .began: ends = now
        case .ended:
            let down = pull.translation(in: page).y
            if down < -70, ends.foot, now.foot { pastTheEnd(1) } else if down > 70, ends.top, now.top { pastTheEnd(-1) }
        default: break
        }
    }

    /// Dragging the page left or up brings the next one, or the one before where the next is on the left.
    private func way(_ along: CGFloat, _ axis: PageMovement) -> Int {
        let forward = along < 0
        return (axis == .down || !rightToLeft() ? forward : !forward) ? 1 : -1
    }

    @objc private func dragged(_ pan: UIPanGestureRecognizer) {
        guard !ignoring, let space = page.superview else { return }
        let moved = pan.translation(in: space), speed = pan.velocity(in: space)
        switch pan.state {
        case .began:
            finishNow()
            guard let axis = dragAxis() else { return }
            let way = way(axis == .down ? speed.y : speed.x, axis)
            pulling = !hasPage(way)
            if !pulling, style() != .none { _ = begin(way, axis: axis) }
        case .changed:
            if pulling, style() != .none {
                let down = dragAxis() == .down
                page.transform = CGAffineTransform(translationX: down ? 0 : moved.x * 0.15, y: down ? moved.y * 0.15 : 0)
            } else if let turn {
                drag(to: -(turn.axis == .down ? moved.y : moved.x) * turn.from / turn.extent)
            }
        case .ended, .cancelled, .failed:
            let ended = pan.state == .ended
            if pulling {
                pulling = false
                UIView.animate(withDuration: 0.4, delay: 0, usingSpringWithDamping: 1, initialSpringVelocity: 0) { self.page.transform = .identity }
            } else if let turn {
                release(velocity: ended ? -(turn.axis == .down ? speed.y : speed.x) * turn.from / turn.extent : 0, ended: ended)
            } else if ended, let axis = dragAxis() {
                // Without the animation nothing follows the finger; the page changes when it is lifted.
                let along = axis == .down ? moved.y : moved.x
                if abs(along) > 40 { take(way(along, axis)) }
            }
        default: break
        }
    }

    private func drag(to progress: CGFloat) {
        turn?.progress = min(max(progress, 0), 1)
        lay()
    }

    /// - Parameter velocity: in page widths (or heights) a second, towards the turn.
    private func release(velocity: CGFloat, ended: Bool = true) {
        guard let turn else { return }
        // A flick turns the page however short it was; a slow drag has to bring it a third of the way.
        let turns = ended && velocity > -0.3 && (velocity > 0.45 || turn.progress > 0.33)
        self.turn?.undoing = !turns
        settle(turn.id, velocity: velocity)
    }

    // MARK: The turn itself

    @discardableResult
    private func take(_ way: Int) -> Task<Bool, Never> {
        let before = lastStep, step = step
        let next = Task { @MainActor in
            _ = await before?.value
            return await step(way)
        }
        lastStep = next
        return next
    }

    private func begin(_ way: Int, axis: PageMovement) -> Int? {
        guard let space = page.superview, page.window != nil else { return nil }
        let extent = axis == .down ? page.bounds.height : page.bounds.width
        guard extent > 0 else { return nil }
        let mirrored = axis != .down && rightToLeft()
        let from: CGFloat = (way > 0) != mirrored ? 1 : -1
        var style = style()
        var made: UIView?
        if style == .curl {
            made = PageCurlView(of: page, axis: axis, from: from, background: background())
            if made == nil { style = .slide }
        }
        guard let picture = made ?? page.snapshotView(afterScreenUpdates: false) else { return nil }
        turns += 1
        let id = turns
        picture.frame = page.frame
        picture.isUserInteractionEnabled = false
        picture.isAccessibilityElement = false
        if style == .slide {
            picture.layer.shadowColor = UIColor.black.cgColor
            picture.layer.shadowOpacity = 0.22
            picture.layer.shadowRadius = 14
            picture.layer.shadowOffset = .zero
            picture.layer.shadowPath = UIBezierPath(rect: picture.bounds).cgPath
        }
        space.backgroundColor = background()
        space.insertSubview(picture, aboveSubview: page)
        // Out of sight until it is the new page.
        page.alpha = 0
        let stepped = take(way)
        turn = Turn(id: id, picture: picture, axis: axis, way: way, from: from, extent: extent, stepped: stepped, style: style)
        lay()
        Task { @MainActor [weak self] in
            let moved = await stepped.value
            guard let self, self.turn?.id == id else { return }
            if moved { self.page.alpha = 1 }
        }
        return id
    }

    private func lay() {
        guard let turn else { return }
        switch turn.style {
        case .curl: return (turn.picture as? PageCurlView)?.show(turn.progress) ?? ()
        case .fade: return turn.picture.alpha = 1 - turn.progress
        case .slide, .none: break
        }
        func shifted(_ by: CGFloat) -> CGAffineTransform {
            turn.axis == .down ? CGAffineTransform(translationX: 0, y: by) : CGAffineTransform(translationX: by, y: 0)
        }
        turn.picture.transform = shifted(-turn.from * turn.extent * turn.progress)
        page.transform = shifted(turn.from * turn.extent * depth * (1 - turn.progress))
    }

    /// Finishes the turn, or puts the page back, once the new page is there.
    private func settle(_ id: Int, velocity: CGFloat) {
        Task { @MainActor [weak self] in
            guard let stepped = self?.turn?.stepped else { return }
            let moved = await stepped.value
            guard let self, let turn = self.turn, turn.id == id else { return }
            // The end of the book: there was nothing to turn to.
            if !moved { self.turn?.undoing = true }
            let undoing = turn.undoing || !moved
            let left = undoing ? turn.progress : 1 - turn.progress
            let towards = undoing ? -velocity : velocity
            if turn.style == .curl {
                self.spring = SpringRun(from: turn.progress, to: undoing ? 0 : 1, speed: min(max(velocity, -8), 8), moved: { [weak self] now in
                    guard let self, self.turn?.id == id else { return }
                    self.drag(to: now)
                }, done: { [weak self] in
                    guard let self, self.turn?.id == id else { return }
                    self.end()
                })
                return
            }
            let spring = UISpringTimingParameters(dampingRatio: 1, initialVelocity: CGVector(dx: left > 0.01 ? min(max(towards / left, 0), 12) : 0, dy: 0))
            let animator = UIViewPropertyAnimator(duration: 0.5, timingParameters: spring)
            self.animator = animator
            self.turn?.progress = undoing ? 0 : 1
            animator.addAnimations { self.lay() }
            animator.addCompletion { [weak self] _ in
                guard let self, self.turn?.id == id else { return }
                self.end()
            }
            animator.startAnimation()
        }
    }

    /// Clears up. A page that was put back is gone back to under its picture.
    private func end() {
        guard let turn else { return }
        self.turn = nil
        animator = nil
        spring = nil
        page.transform = .identity
        page.alpha = 1
        guard turn.undoing else {
            turn.picture.removeFromSuperview()
            return
        }
        let stepped = turn.stepped
        let before = lastStep, step = step
        lastStep = Task { @MainActor in
            _ = await before?.value
            var back = false
            if await stepped.value { back = await step(-turn.way) }
            turn.picture.removeFromSuperview()
            return back
        }
    }

    /// The next turn does not wait for the last one to come to rest.
    private func finishNow() {
        animator?.stopAnimation(true)
        spring?.stop()
        end()
    }

    #if DEBUG
    /// Stands in for a finger: drags part of the way, waits there, and lets go.
    func testDrag(_ way: Int, axis: PageMovement, to progress: CGFloat, pause: Duration, turning: Bool) async {
        finishNow()
        guard begin(way, axis: axis) != nil else { return }
        for part in 1...10 {
            drag(to: progress * CGFloat(part) / 10)
            try? await Task.sleep(for: .milliseconds(16))
        }
        try? await Task.sleep(for: pause)
        release(velocity: turning ? 1 : -1)
    }
    var isTurning: Bool { turn != nil }
    #endif
}
#endif
