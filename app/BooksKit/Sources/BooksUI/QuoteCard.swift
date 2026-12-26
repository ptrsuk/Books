#if os(iOS)
import BooksCore
import SwiftUI
import UIKit

/// A highlight as a picture to share. It is drawn on this device, and goes
/// nowhere until it is shared.
struct QuoteCard: View {
    struct Quote: Identifiable, Equatable {
        var text: String
        var title: String
        var author: String
        var id: String { text + title }

        init(text: String, title: String, author: String) {
            self.text = QuoteText.tidy(text)
            self.title = title
            self.author = author
        }
    }

    enum Look: String, CaseIterable, Identifiable {
        case cream, night, sage, ember
        var id: String { rawValue }
        var label: String { rawValue.capitalized }
        /// The same colours as the web reader's cards (web/src/notes/cardPicture.ts).
        var paper: [Color] {
            switch self {
            case .cream: [Color(hex: 0xFBF4E4), Color(hex: 0xF1E3C6)]
            case .night: [Color(hex: 0x1C2333), Color(hex: 0x0E1320)]
            case .sage: [Color(hex: 0xDFE9DF), Color(hex: 0xBCD0BE)]
            case .ember: [Color(hex: 0xF6A05C), Color(hex: 0xD9583F)]
            }
        }
        var ink: Color {
            switch self {
            case .cream: Color(hex: 0x3A2F1F)
            case .night: Color(hex: 0xF1EEE6)
            case .sage: Color(hex: 0x22352A)
            case .ember: Color(hex: 0xFFF8EF)
            }
        }
        var quiet: Color {
            switch self {
            case .cream: Color(hex: 0x8A7753)
            case .night: Color(hex: 0x9AA3B8)
            case .sage: Color(hex: 0x5F7A68)
            case .ember: Color(hex: 0xFFE0C4)
            }
        }
    }

    static let size = CGSize(width: 360, height: 450)
    let quote: Quote
    let look: Look

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("“").font(.system(size: 78, weight: .bold, design: .serif)).foregroundStyle(look.quiet)
                .frame(height: 62, alignment: .top)
            Text(quote.text)
                .font(.system(size: 24, weight: .medium, design: .serif))
                .lineSpacing(6)
                .minimumScaleFactor(0.42)
                .foregroundStyle(look.ink)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
            Rectangle().fill(look.quiet).frame(width: 24, height: 1.5).padding(.top, 14).padding(.bottom, 12)
            Text(quote.title).font(.system(size: 13, weight: .semibold, design: .serif)).foregroundStyle(look.ink).lineLimit(1)
            if !quote.author.isEmpty {
                Text(quote.author).font(.system(size: 11, design: .serif)).foregroundStyle(look.quiet).lineLimit(1).padding(.top, 3)
            }
        }
        .padding(EdgeInsets(top: 34, leading: 36, bottom: 36, trailing: 36))
        .frame(width: Self.size.width, height: Self.size.height)
        .background(LinearGradient(colors: look.paper, startPoint: .topLeading, endPoint: .bottom))
        // The card is the same whatever text size this device is set to.
        .dynamicTypeSize(.large)
    }

    @MainActor static func picture(of quote: Quote, look: Look) -> UIImage? {
        let renderer = ImageRenderer(content: QuoteCard(quote: quote, look: look))
        renderer.scale = 3
        return renderer.uiImage
    }
}

#if DEBUG
/// Every look of one card side by side, for the self-test's pictures.
public enum QuoteCardDebug {
    @MainActor public static func pictures(_ text: String, title: String, author: String) -> [(String, UIImage)] {
        QuoteCard.Look.allCases.compactMap { look in
            QuoteCard.picture(of: .init(text: text, title: title, author: author), look: look).map { (look.rawValue, $0) }
        }
    }
}
#endif

/// Choose how the card looks, then share it.
struct QuoteCardSheet: View {
    let quote: QuoteCard.Quote
    @Environment(\.dismiss) private var dismiss
    @AppStorage("quoteCard.look") private var look: QuoteCard.Look = .cream

    var body: some View {
        NavigationStack {
            VStack(spacing: 20) {
                GeometryReader { space in
                    let scale = min(space.size.width / QuoteCard.size.width, space.size.height / QuoteCard.size.height, 1.5)
                    QuoteCard(quote: quote, look: look)
                        .clipShape(.rect(cornerRadius: 14))
                        .shadow(color: .black.opacity(0.2), radius: 12, y: 5)
                        .scaleEffect(scale)
                        .frame(width: space.size.width, height: space.size.height)
                        .accessibilityElement(children: .combine)
                }
                Picker("Look", selection: $look) {
                    ForEach(QuoteCard.Look.allCases) { Text($0.label).tag($0) }
                }
                .pickerStyle(.segmented)
                if let picture = QuoteCard.picture(of: quote, look: look) {
                    let image = Image(uiImage: picture)
                    ShareLink(item: image, preview: SharePreview(quote.title, image: image)) {
                        Label("Share", systemImage: "square.and.arrow.up").frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.glassProminent)
                    .controlSize(.large)
                }
            }
            .padding(20)
            .navigationTitle("Quote card")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "xmark") { dismiss() } } }
        }
    }
}

private extension Color {
    init(hex: UInt32) {
        self.init(red: Double(hex >> 16 & 0xFF) / 255, green: Double(hex >> 8 & 0xFF) / 255, blue: Double(hex & 0xFF) / 255)
    }
}
#endif
