import Foundation

/// How a cover goes into the 2:3 frame every cover in a list has. The web
/// reader's `coverfit.ts` follows the same rule.
public enum CoverFit {
    public static let frame: CGFloat = 2.0 / 3.0
    private static let mostLost: CGFloat = 0.125

    /// True when filling the frame would cut off more than an eighth of the picture.
    public static func showsWhole(width: CGFloat, height: CGFloat) -> Bool {
        guard width > 0, height > 0 else { return false }
        let ratio = width / height
        return 1 - min(ratio / frame, frame / ratio) > mostLost
    }
}
