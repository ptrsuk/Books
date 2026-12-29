import BooksCore
import SwiftUI

/// Read or listen: the two forms of the title that is open. Choosing the
/// other one goes to the same words in it.
struct ModeSwitch: View {
    enum Mode { case read, listen }
    let mode: Mode
    let isBusy: Bool
    let change: () -> Void
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.onAccent) private var onAccent

    var body: some View {
        HStack(spacing: 2) {
            side("Read", "book.fill", .read, says: "Read from here")
            side("Listen", "headphones", .listen, says: "Listen from here")
        }
        .padding(3)
        .background(.quaternary.opacity(0.6), in: .capsule)
        .fixedSize()
    }

    private func side(_ title: String, _ icon: String, _ side: Mode, says: String) -> some View {
        Button {
            if side != mode { change() }
        } label: {
            HStack(spacing: 6) {
                if isBusy, side != mode {
                    ProgressView().controlSize(.small)
                } else {
                    Image(systemName: icon)
                }
                Text(title)
            }
            .font(.subheadline.weight(.semibold))
            .lineLimit(1)
            .padding(.horizontal, 14)
            .frame(minHeight: 34)
            .foregroundStyle(side == mode ? AnyShapeStyle(onAccent ?? (colorScheme == .dark ? .black : .white)) : AnyShapeStyle(.primary))
            .background { if side == mode { Capsule().fill(Color.accentColor) } }
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .disabled(isBusy)
        .accessibilityLabel(side == mode ? title : says)
        .accessibilityAddTraits(side == mode ? .isSelected : [])
        .sensoryFeedback(.selection, trigger: mode)
    }
}

/// A short message over whatever is open.
struct NoticeBar: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        if let notice = model.notice {
            Text(notice)
                .font(.callout)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 18).padding(.vertical, 12)
                .glassEffect(.regular, in: .rect(cornerRadius: 22, style: .continuous))
                .padding(.horizontal, 24)
                .frame(maxWidth: 480)
                .transition(.opacity)
                .onAppear { AccessibilityNotification.Announcement(notice).post() }
                .onTapGesture { model.notice = nil }
        }
    }
}

/// The turned-down corner of a bookmarked page: the app's own mark.
struct FoldedCorner: View {
    static let marigold = Color(red: 0.961, green: 0.722, blue: 0.239)

    var body: some View {
        Path { path in
            path.move(to: .zero)
            path.addLine(to: CGPoint(x: 34, y: 34))
            path.addLine(to: CGPoint(x: 0, y: 34))
            path.closeSubpath()
        }
        .fill(LinearGradient(colors: [Self.marigold, Self.marigold.opacity(0.8)], startPoint: .bottomLeading, endPoint: .topTrailing))
        .shadow(color: .black.opacity(0.25), radius: 3, x: -1, y: 2)
        .frame(width: 34, height: 34)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}
