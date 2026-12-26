#if os(iOS)
import BooksCore
import SwiftUI
import UIKit

/// Lies over the page and takes some of the blue out of it, as warm light
/// does: white becomes cream and black stays black.
final class WarmthView: UIView {
    var amount: Double = 0 {
        didSet {
            guard amount != oldValue else { return }
            isHidden = amount <= 0
            let tint = PageWarmth.tint(amount)
            UIView.animate(withDuration: 0.6) {
                self.backgroundColor = UIColor(red: tint.red, green: tint.green, blue: tint.blue, alpha: 1)
            }
        }
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        isHidden = true
        backgroundColor = .white
        isUserInteractionEnabled = false
        isAccessibilityElement = false
        // Multiplied with what is underneath, not laid over it.
        layer.compositingFilter = "multiplyBlendMode"
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }
}

/// Shown while the brightness is being changed.
final class BrightnessLabel: UIVisualEffectView {
    private let icon = UIImageView(image: UIImage(systemName: "sun.max.fill"))
    private let bar = UIProgressView(progressViewStyle: .default)

    var value: CGFloat = 0 {
        didSet {
            bar.progress = Float(value)
            icon.image = UIImage(systemName: value < 0.35 ? "sun.min.fill" : "sun.max.fill")
        }
    }

    init() {
        super.init(effect: UIGlassEffect())
        icon.contentMode = .scaleAspectFit
        icon.tintColor = .label
        bar.progressTintColor = .label
        let row = UIStackView(arrangedSubviews: [icon, bar])
        row.spacing = 12
        row.alignment = .center
        row.translatesAutoresizingMaskIntoConstraints = false
        contentView.addSubview(row)
        NSLayoutConstraint.activate([
            icon.widthAnchor.constraint(equalToConstant: 24),
            bar.widthAnchor.constraint(equalToConstant: 140),
            row.topAnchor.constraint(equalTo: contentView.topAnchor, constant: 12),
            row.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -12),
            row.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: 18),
            row.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -20),
        ])
        cornerConfiguration = .capsule()
        isUserInteractionEnabled = false
        isAccessibilityElement = false
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    func show(in view: UIView) {
        layer.removeAllAnimations()
        alpha = 1
        guard superview == nil else { return }
        translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(self)
        NSLayoutConstraint.activate([
            centerXAnchor.constraint(equalTo: view.centerXAnchor),
            topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 60),
        ])
    }

    func hide() {
        UIView.animate(withDuration: 0.3, delay: 0.5) { self.alpha = 0 } completion: { done in
            if done { self.removeFromSuperview() }
        }
    }
}

/// A footnote, over the page it is mentioned on.
struct FootnoteView: View {
    let note: ReaderModel.Footnote
    let goTo: () -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                Text(note.text)
                    .font(.system(.body, design: .serif))
                    .lineSpacing(4)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 22).padding(.vertical, 8)
            }
            .navigationTitle("Footnote")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "xmark") { dismiss() } }
                ToolbarItem(placement: .primaryAction) { Button("Go to it", action: goTo) }
            }
        }
        .presentationDetents([.fraction(0.32), .large])
        .presentationBackgroundInteraction(.enabled(upThrough: .fraction(0.32)))
        // Glass over a page of text lets its words through, and the note is words too.
        .presentationBackground(Color(uiColor: .secondarySystemGroupedBackground))
    }
}

/// Warmer pages and the brightness swipe, among the text settings.
struct PageLightSection: View {
    @Bindable var reader: ReaderModel

    var body: some View {
        Section {
            Picker("Warm pages", selection: $reader.settings.warmth) {
                ForEach(PageWarmth.allCases, id: \.self) { Text($0.label).tag($0) }
            }
            if reader.settings.warmth != .off {
                LabeledContent("Warmth") {
                    Slider(value: $reader.settings.warmthStrength, in: 0.2...1).frame(maxWidth: 220)
                }
            }
            Toggle("Mark each word as it is said", isOn: $reader.settings.marksWords)
            if UIDevice.current.userInterfaceIdiom != .mac {
                Toggle("Swipe the left edge for brightness", isOn: $reader.settings.edgeBrightness)
            }
        } footer: {
            if reader.settings.warmth == .evenings { Text("Pages turn warmer from 8 in the evening until 7 in the morning.") }
        }
    }
}
#endif
