import BooksCore
import CoreText
import SwiftUI

// The look of the app: the cover of the book in hand fills the screen behind
// everything, out of focus, and the colours come from it. The web reader does
// the same (web/src/look.ts and spotlight.css).

extension Font {
    /// Names of books, chapters and screens: tall and bold. Grows with the reader's text size.
    static func big(_ size: CGFloat, relativeTo style: Font.TextStyle = .title) -> Font {
        TitleFont.register()
        return .custom(TitleFont.name, size: size, relativeTo: style)
    }

    /// The same at one size, as on a sample page.
    static func earmarkTitle(_ size: CGFloat) -> Font {
        TitleFont.register()
        return .custom(TitleFont.name, fixedSize: size)
    }
}

@MainActor
enum TitleFont {
    nonisolated static let family = "Earmark Title"
    nonisolated static let name = "EarmarkTitle-Regular"
    nonisolated static var url: URL? { Bundle.module.url(forResource: "EarmarkTitle", withExtension: "ttf", subdirectory: "Fonts") }
    /// Once, and before anything is drawn with it.
    nonisolated private static let registered: Void = {
        if let url { CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil) }
    }()
    nonisolated static func register() { _ = registered }
}

extension Color {
    init(hex: String) {
        let parts = PageColors.parts(hex) ?? (0, 0, 0)
        self.init(red: parts.red, green: parts.green, blue: parts.blue)
    }
}

/// What the covers looked at so far are coloured like, kept with them.
@MainActor @Observable
final class CoverPalette {
    private(set) var known: [String: CoverColours] = [:]
    @ObservationIgnored private let file: URL

    init(file: URL) {
        self.file = file
        if let data = try? Data(contentsOf: file), let kept = try? JSONDecoder().decode([String: CoverColours].self, from: data) { known = kept }
    }

    static func key(_ work: Work) -> String { "\(work.id)|\(work.coverEditionID ?? "")|\(work.coverVersion ?? 0)" }

    func learn(_ work: Work, from image: PlatformImage) {
        guard known[Self.key(work)] == nil, let dots = Self.dots(of: image) else { return }
        known[Self.key(work)] = CoverColours(dots: dots)
        if let data = try? JSONEncoder().encode(known) { try? data.write(to: file, options: .atomic) }
    }

    func forget() {
        known = [:]
        try? FileManager.default.removeItem(at: file)
    }

    /// A small drawing of the picture: 32 by 48 dots.
    private static func dots(of image: PlatformImage) -> [UInt8]? {
        #if canImport(UIKit)
        let picture = image.cgImage
        #else
        let picture = image.cgImage(forProposedRect: nil, context: nil, hints: nil)
        #endif
        guard let picture, let space = CGColorSpace(name: CGColorSpace.sRGB) else { return nil }
        let width = 32, height = 48
        var dots = [UInt8](repeating: 0, count: width * height * 4)
        let drawn = dots.withUnsafeMutableBytes { room -> Bool in
            guard let context = CGContext(data: room.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                                          space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
            context.interpolationQuality = .medium
            context.draw(picture, in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }
        return drawn ? dots : nil
    }
}

extension AppModel {
    /// The book the app is about just now: the one playing, else the one in hand.
    var bookInHand: Work? { player.book?.work ?? continuing.first?.work }

    /// The colours of a book's cover, or while they are not known those it is bound in.
    func colours(of work: Work?) -> CoverColours {
        guard let work else { return CoverColours(dots: []) }
        return covers?.palette.known[CoverPalette.key(work)] ?? CoverColours(binding: work.hue)
    }

    /// Looks at the cover, if that was not done before.
    func learnColours(of work: Work) async {
        guard let covers, covers.palette.known[CoverPalette.key(work)] == nil, work.coverEditionID != nil || work.coverVersion != nil,
              let image = await covers.image(workID: work.id, thumb: true) else { return }
        covers.palette.learn(work, from: image)
    }
}

/// Whether the app takes its colours from the book, or is plain light and dark like the device.
enum LookSetting {
    static let key = "look.fromTheBook"
}

extension EnvironmentValues {
    /// Words on the accent colour, for a button filled with it.
    @Entry var onAccent: Color?
    /// Whether the device itself is dark, whatever the colours of the screen.
    @Entry var deviceIsDark = false
}

/// For words and signs on the accent colour.
struct OnAccent: ViewModifier {
    @Environment(\.onAccent) private var onAccent
    @Environment(\.colorScheme) private var colorScheme
    func body(content: Content) -> some View {
        let colour = onAccent ?? (colorScheme == .dark ? .black : .white)
        content.foregroundStyle(colour).tint(colour)
    }
}

/// A button filled with the accent colour: the one thing to do here.
struct AccentButtonStyle: ButtonStyle {
    var large = false
    @Environment(\.onAccent) private var onAccent
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.controlSize) private var size

    func makeBody(configuration: Configuration) -> some View {
        let roomy = large || size == .large
        configuration.label
            .fontWeight(.semibold)
            .foregroundStyle(onAccent ?? (colorScheme == .dark ? .black : .white))
            .padding(.horizontal, large ? 24 : roomy ? 18 : 14)
            .padding(.vertical, large ? 14 : roomy ? 12 : 8)
            .frame(minHeight: 34)
            .background(Color.accentColor, in: Capsule())
            .contentShape(Capsule())
            .opacity(!isEnabled ? 0.5 : configuration.isPressed ? 0.75 : 1)
            .hoverEffectIfThere()
    }
}

extension ButtonStyle where Self == AccentButtonStyle {
    static var accent: AccentButtonStyle { AccentButtonStyle() }
    static var bigAccent: AccentButtonStyle { AccentButtonStyle(large: true) }
}

private extension View {
    @ViewBuilder func hoverEffectIfThere() -> some View {
        #if os(iOS)
        self.hoverEffect(.highlight)
        #else
        self
        #endif
    }
}

/// Puts a screen in the colours of a book.
private struct BookLook: ViewModifier {
    enum Behind { case cover, faint, plain }
    @Environment(AppModel.self) private var model
    @AppStorage(LookSetting.key) private var fromTheBook = true
    let work: Work?
    let behind: Behind

    func body(content: Content) -> some View {
        let colours = model.colours(of: work)
        if fromTheBook {
            content
                .scrollContentBackground(.hidden)
                .background {
                    if behind == .plain { Color(hex: colours.ground).ignoresSafeArea() } else {
                        BookBackdrop(work: work, colours: colours, faint: behind == .faint)
                    }
                }
                .modifier(BookTone(work: work))
                #if os(iOS)
                .toolbarColorScheme(.dark, for: .navigationBar, .tabBar)
                #endif
                .task(id: work.map(CoverPalette.key)) { if let work { await model.learnColours(of: work) } }
                #if os(iOS)
                .background { TabsTone(dark: true) }
                #endif
        } else {
            content
                #if os(iOS)
                .background { TabsTone(dark: false) }
                #endif
        }
    }
}

#if os(iOS)
/// Tells the tabs a screen is in that they are dark, for the parts the system
/// draws. What opens over them, like a book, still goes by the device.
private struct TabsTone: UIViewControllerRepresentable {
    let dark: Bool

    final class Teller: UIViewController {
        var dark = false { didSet { tell() } }
        override func viewWillAppear(_ animated: Bool) {
            super.viewWillAppear(animated)
            tell()
        }
        private func tell() { tabBarController?.overrideUserInterfaceStyle = dark ? .dark : .unspecified }
    }

    func makeUIViewController(context: Context) -> Teller {
        let teller = Teller()
        teller.view.isUserInteractionEnabled = false
        teller.view.backgroundColor = .clear
        return teller
    }
    func updateUIViewController(_ teller: Teller, context: Context) { teller.dark = dark }
}
#endif

/// The accent and the light words alone, for what stands on something else.
private struct BookTone: ViewModifier {
    @Environment(AppModel.self) private var model
    @AppStorage(LookSetting.key) private var fromTheBook = true
    let work: Work?

    func body(content: Content) -> some View {
        if fromTheBook {
            let colours = model.colours(of: work)
            content
                .tint(Color(hex: colours.accent))
                .accentColor(Color(hex: colours.accent))
                .environment(\.onAccent, Color(hex: colours.onAccent))
                .environment(\.colorScheme, .dark)
        } else {
            content
        }
    }
}

/// A sheet is a screen of its own to the system: it is told to be dark as well.
private struct BookSheet: ViewModifier {
    @AppStorage(LookSetting.key) private var fromTheBook = true
    @Environment(AppModel.self) private var model
    let work: Work?
    func body(content: Content) -> some View {
        content.modifier(BookTone(work: work)).preferredColorScheme(fromTheBook ? .dark : nil)
            .task(id: work.map(CoverPalette.key)) { if let work { await model.learnColours(of: work) } }
    }
}

extension View {
    /// The large name over a screen, in the lettering of the books.
    @ViewBuilder func bigTitle(_ title: String) -> some View {
        #if os(iOS)
        navigationTitle(title).toolbar {
            ToolbarItem(placement: .largeTitle) {
                Text(title).font(.big(46, relativeTo: .largeTitle)).kerning(-0.5)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityAddTraits(.isHeader)
            }
        }
        #else
        navigationTitle(title)
        #endif
    }
    func bookTone(_ work: Work?) -> some View { modifier(BookTone(work: work)) }
    func bookSheet(_ work: Work?) -> some View { modifier(BookSheet(work: work)) }
    /// In the colours of this book, on its cover.
    func bookLook(_ work: Work?, faint: Bool = false) -> some View { modifier(BookLook(work: work, behind: faint ? .faint : .cover)) }
    /// In the colours of this book, on one even colour: a panel or a bar.
    func bookPanel(_ work: Work?) -> some View { modifier(BookLook(work: work, behind: .plain)) }
}

/// The parts of a panel, as chips over it.
struct PanelTabs<Tab: Hashable & RawRepresentable>: View where Tab.RawValue == String {
    @Environment(AppModel.self) private var model
    @AppStorage(LookSetting.key) private var fromTheBook = true
    let tabs: [Tab]
    @Binding var chosen: Tab
    let work: Work

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 6) {
                ForEach(tabs, id: \.self) { tab in
                    Button { chosen = tab } label: { Text(tab.rawValue).modifier(ChipLook(selected: tab == chosen, small: true)) }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(tab == chosen ? .isSelected : [])
                }
            }
            .padding(.horizontal, 16)
        }
        .scrollIndicators(.hidden)
        .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
        .padding(.vertical, 8)
        .background { if fromTheBook { Color(hex: model.colours(of: work).ground) } else { Rectangle().fill(.bar) } }
    }
}

/// A form whose rows let some of the book behind it through.
struct BookForm<Rows: View>: View {
    @ViewBuilder let rows: Rows
    var body: some View { Form { rows.modifier(BookRows()) } }
}

/// A list like that.
struct BookList<Rows: View>: View {
    @ViewBuilder let rows: Rows
    var body: some View { List { rows.modifier(BookRows()) } }
}

private struct BookRows: ViewModifier {
    @AppStorage(LookSetting.key) private var fromTheBook = true
    func body(content: Content) -> some View {
        if fromTheBook { content.listRowBackground(Color.white.opacity(0.09)) } else { content }
    }
}

/// The cover, out of focus, over its own darkest colour.
private struct BookBackdrop: View {
    @Environment(AppModel.self) private var model
    let work: Work?
    let colours: CoverColours
    let faint: Bool
    @State private var image: PlatformImage?

    var body: some View {
        let ground = Color(hex: colours.ground)
        GeometryReader { proxy in
            ZStack {
                ground
                if let image {
                    Image(platformImage: image)
                        .resizable()
                        .aspectRatio(contentMode: .fill)
                        .frame(width: proxy.size.width, height: proxy.size.height)
                        .clipped()
                        .blur(radius: 46, opaque: true)
                        .saturation(1.3)
                        // However pale the cover, white words are read on it.
                        .colorMultiply(Color(white: 0.68))
                        .opacity(faint ? 0.35 : 0.85)
                }
                LinearGradient(colors: [ground.opacity(0.72), ground.opacity(0.22)], startPoint: .leading, endPoint: .trailing)
                LinearGradient(stops: [.init(color: ground, location: 0.06), .init(color: ground.opacity(0), location: 0.62)], startPoint: .bottom, endPoint: .top)
            }
        }
        .ignoresSafeArea()
        .task(id: work.map(CoverPalette.key)) {
            guard let work, let covers = model.covers else { return image = nil }
            image = covers.cached(workID: work.id, thumb: true)
            if image == nil, work.coverEditionID != nil || work.coverVersion != nil { image = await covers.image(workID: work.id, thumb: true) }
        }
        .accessibilityHidden(true)
    }
}

/// How much reading was left in a book when it was last open here, for Home to say.
@MainActor
enum LeftInBook {
    private static let key = "reader.left"
    static func keep(_ ms: Int64, of editionID: String) {
        var all = UserDefaults.standard.dictionary(forKey: key) as? [String: Double] ?? [:]
        all[editionID] = Double(ms)
        UserDefaults.standard.set(all, forKey: key)
    }

    static func ms(_ item: AppModel.ContinueItem) -> Int64? {
        if item.isAudio { return item.edition.durationMs.map { Int64(Double($0) * (1 - item.progress.percent)) } }
        return (UserDefaults.standard.dictionary(forKey: key) as? [String: Double])?[item.edition.id].map { Int64($0) }
    }

    /// "about 4 hours left", or nothing for a book almost done.
    static func words(_ item: AppModel.ContinueItem) -> String? {
        guard let ms = ms(item), ms >= 60_000 else { return nil }
        let minutes = Int((Double(ms) / 60_000).rounded())
        if minutes < 90 {
            let near = minutes < 10 ? minutes : Int((Double(minutes) / 5).rounded()) * 5
            return "about \(near) \(near == 1 ? "minute" : "minutes") left"
        }
        return "about \(Int((Double(minutes) / 60).rounded())) hours left"
    }
}
