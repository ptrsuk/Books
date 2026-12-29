#if os(iOS)
import SwiftUI
import UIKit

/// Listens for a finger, or two on a trackpad, going sideways over the app's
/// main screens. What scrolls sideways itself comes first, and so does
/// whatever lies over these screens, such as an open book.
struct SideSwipe: UIViewRepresentable {
    /// Whether there is a screen that way: 1 for the one to the right, -1 to the left.
    var leads: (_ way: Int) -> Bool
    var moved: (_ across: CGFloat) -> Void
    /// The way to go, or 0 to go back.
    var ended: (_ way: Int) -> Void

    func makeCoordinator() -> Listener { Listener(self) }

    func makeUIView(context: Context) -> Anchor {
        let anchor = Anchor()
        anchor.isUserInteractionEnabled = false
        anchor.listener = context.coordinator
        return anchor
    }

    func updateUIView(_: Anchor, context: Context) { context.coordinator.swipe = self }

    /// Finds the view all the screens are in, once there is one.
    final class Anchor: UIView {
        weak var listener: Listener?
        override func didMoveToWindow() {
            super.didMoveToWindow()
            listener?.listen(on: window?.rootViewController?.view)
        }
    }

    @MainActor final class Listener: NSObject, UIGestureRecognizerDelegate {
        var swipe: SideSwipe
        private lazy var pan: UIPanGestureRecognizer = {
            let pan = UIPanGestureRecognizer(target: self, action: #selector(dragged))
            pan.maximumNumberOfTouches = 1
            pan.allowedScrollTypesMask = .continuous
            pan.delegate = self
            return pan
        }()

        init(_ swipe: SideSwipe) { self.swipe = swipe }

        func listen(on view: UIView?) {
            pan.view?.removeGestureRecognizer(pan)
            view?.addGestureRecognizer(pan)
        }

        func gestureRecognizerShouldBegin(_: UIGestureRecognizer) -> Bool {
            guard let view = pan.view else { return false }
            let speed = pan.velocity(in: view), moved = pan.translation(in: view)
            let way = speed.x < 0 ? 1 : -1
            guard abs(speed.x) > abs(speed.y) * 1.3, swipe.leads(way) else { return false }
            let now = pan.location(in: view)
            var under = view.hitTest(CGPoint(x: now.x - moved.x, y: now.y - moved.y), with: nil)
            while let each = under, each !== view {
                if each is UISlider { return false }
                if let strip = each as? UIScrollView, strip.isScrollEnabled, strip.contentSize.width > strip.bounds.width + 1 {
                    // Until it has nothing more to show that way.
                    let first = -strip.adjustedContentInset.left
                    let last = strip.contentSize.width + strip.adjustedContentInset.right - strip.bounds.width
                    if way > 0 ? strip.contentOffset.x < last - 1 : strip.contentOffset.x > first + 1 { return false }
                }
                under = each.superview
            }
            return true
        }

        /// Lists wait to hear that a finger is not going sideways, as pages do in PageTurner.
        func gestureRecognizer(_: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
            other is UIPanGestureRecognizer && other.view is UIScrollView
        }

        @objc private func dragged() {
            guard let view = pan.view else { return }
            let across = pan.translation(in: view).x
            switch pan.state {
            case .began, .changed:
                swipe.moved(across)
            case .ended:
                let speed = pan.velocity(in: view).x
                let way = across < 0 ? 1 : -1
                let far = abs(across) > view.bounds.width * 0.35
                let quick = abs(across) > 24 && abs(speed) > 350
                let onward = across * speed >= 0 || abs(speed) < 100
                swipe.ended((far || quick) && onward ? way : 0)
            case .cancelled, .failed:
                swipe.ended(0)
            default: break
            }
        }
    }
}
#endif
