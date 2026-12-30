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

// The app's own words are in Figtree, whatever they are for. These stand in
// for the system's styles of the same names, sizes and growth.
extension Font {
    static func plain(_ size: CGFloat, _ cut: String = "Regular", relativeTo style: Font.TextStyle = .body) -> Font {
        TitleFont.register()
        return .custom("Figtree-\(cut)", size: size, relativeTo: style)
    }
    static var largeTitle: Font { plain(34, relativeTo: .largeTitle) }
    static var title: Font { plain(28, relativeTo: .title) }
    static var title2: Font { plain(22, relativeTo: .title2) }
    static var title3: Font { plain(20, relativeTo: .title3) }
    static var headline: Font { plain(17, "SemiBold", relativeTo: .headline) }
    static var body: Font { plain(17) }
    static var callout: Font { plain(16, relativeTo: .callout) }
    static var subheadline: Font { plain(15, relativeTo: .subheadline) }
    static var footnote: Font { plain(13, relativeTo: .footnote) }
    static var caption: Font { plain(12, relativeTo: .caption) }
    static var caption2: Font { plain(11, relativeTo: .caption2) }
}

/// The name of a book or a screen, set close and a little open between its words.
struct BigName: View {
    let name: String
    let size: CGFloat
    init(_ name: String, size: CGFloat) {
        self.name = name
        self.size = size
    }

    var body: some View {
        var set = AttributedString(name)
        set.kern = -size * 0.018
        var at = set.startIndex
        while at < set.endIndex {
            let next = set.index(afterCharacter: at)
            if set.characters[at] == " " { set[at..<next].kern = size * 0.072 }
            at = next
        }
        return Text(set).font(.big(size, relativeTo: .largeTitle)).lineHeight(.multiple(factor: 0.9))
            // Lines this close end above the tails of their letters, and what comes next would touch them.
            .padding(.bottom, size * 0.13)
            .accessibilityAddTraits(.isHeader)
    }
}

/// How far along, as a thin line.
struct ThinBar: View {
    let part: Double
    var height: CGFloat = 4
    var body: some View {
        Capsule().fill(.primary.opacity(0.19))
            .overlay(alignment: .leading) {
                GeometryReader { room in
                    Rectangle().fill(Color.accentColor).frame(width: room.size.width * min(1, max(0, part)))
                }
            }
            .clipShape(Capsule())
            .frame(height: height)
            .accessibilityHidden(true)
    }
}

@MainActor
enum TitleFont {
    nonisolated static let family = "Earmark Title"
    nonisolated static let name = "EarmarkTitle-Regular"
    nonisolated static var url: URL? { Bundle.module.url(forResource: "EarmarkTitle", withExtension: "ttf", subdirectory: "Fonts") }
    /// Once, and before anything is drawn with it.
    nonisolated private static let registered: Void = {
        let files = ["EarmarkTitle", "Figtree-Regular", "Figtree-Medium", "Figtree-SemiBold", "Figtree-Bold"]
        for file in files {
            if let url = Bundle.module.url(forResource: file, withExtension: "ttf", subdirectory: "Fonts") {
                CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
            }
        }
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

    /// How light a cover is as a whole, 0 to 1.
    static func light(of image: PlatformImage) -> Double {
        guard let dots = dots(of: image) else { return 0.5 }
        var light = 0.0
        for at in stride(from: 0, to: dots.count, by: 4) { light += 0.3 * Double(dots[at]) + 0.59 * Double(dots[at + 1]) + 0.11 * Double(dots[at + 2]) }
        return light / 255 / Double(dots.count / 4)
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
    /// With nothing begun it is the newest arrival, which the first screen then puts forward.
    var bookInHand: Work? { player.book?.work ?? continuing.first?.work ?? recentlyAdded.first }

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
    /// How much of a screen is under what stands at the foot of the app.
    @Entry var footRoom: CGFloat = 0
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

/// The other things to do: see-through, so that the colours of the book come through.
struct QuietButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.controlSize) private var size

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .fontWeight(.semibold)
            .lineLimit(1).minimumScaleFactor(0.75)
            .padding(.horizontal, size == .large ? 18 : 14)
            .padding(.vertical, size == .large ? 12 : 8)
            .frame(minHeight: 34)
            .background(.primary.opacity(0.14), in: Capsule())
            .contentShape(Capsule())
            .opacity(!isEnabled ? 0.5 : configuration.isPressed ? 0.75 : 1)
            .hoverEffectIfThere()
    }
}

extension ButtonStyle where Self == QuietButtonStyle {
    static var quiet: QuietButtonStyle { QuietButtonStyle() }
}

/// What belongs together on a screen in the colours of a book.
private struct BookCard: ViewModifier {
    @AppStorage(LookSetting.key) private var fromTheBook = true
    let radius: CGFloat
    func body(content: Content) -> some View {
        if fromTheBook {
            content.background(.white.opacity(0.09), in: .rect(cornerRadius: radius, style: .continuous))
        } else {
            content.glassEffect(.regular, in: .rect(cornerRadius: radius, style: .continuous))
        }
    }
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
    /// `shell` is one of the app's places: the cover stands behind all of them at once, and does not move with any.
    enum Behind { case cover, faint, plain, shell }
    @Environment(AppModel.self) private var model
    @AppStorage(LookSetting.key) private var fromTheBook = true
    @Environment(\.footRoom) private var footRoom
    let work: Work?
    let behind: Behind

    func body(content: Content) -> some View {
        let colours = model.colours(of: work)
        // A stack of screens does not heed what stands at the foot of the app: each screen ends above it itself.
        let content = content.safeAreaInset(edge: .bottom, spacing: 0) { Color.clear.frame(height: behind == .plain ? 0 : footRoom) }
        if fromTheBook {
            content
                .scrollContentBackground(.hidden)
                .background {
                    if behind == .plain {
                        Color(hex: colours.ground).ignoresSafeArea()
                    } else if behind != .shell {
                        BookBackdrop(work: work, colours: colours, faint: behind == .faint ? 1 : 0)
                    }
                }
                .modifier(BookTone(work: work))
                #if os(iOS)
                .toolbarColorScheme(.dark, for: .navigationBar, .tabBar)
                #endif
                .task(id: work.map(CoverPalette.key)) { if let work { await model.learnColours(of: work) } }
                #if os(iOS)
                .background { TabsTone(dark: true, clear: behind == .shell) }
                .modifier(SeeThrough(on: behind == .shell))
                #endif
        } else {
            content
                #if os(iOS)
                .scrollContentBackground(behind == .shell ? .hidden : .automatic)
                .background { TabsTone(dark: false, clear: behind == .shell) }
                .modifier(SeeThrough(on: behind == .shell))
                #endif
        }
    }
}

#if os(iOS)
/// Tells the pages a screen is in that they are dark, for the parts the system
/// draws. What opens over them, like a book, still goes by the device.
private struct TabsTone: UIViewControllerRepresentable {
    let dark: Bool
    let clear: Bool

    final class Teller: UIViewController {
        var dark = false { didSet { tell() } }
        override func viewWillAppear(_ animated: Bool) {
            super.viewWillAppear(animated)
            tell()
        }
        var clear = false
        private func tell() {
            navigationController?.overrideUserInterfaceStyle = dark ? .dark : .unspecified
            if clear { navigationController?.view.backgroundColor = .clear }
        }
    }

    func makeUIViewController(context: Context) -> Teller {
        let teller = Teller()
        teller.view.isUserInteractionEnabled = false
        teller.view.backgroundColor = .clear
        return teller
    }
    func updateUIViewController(_ teller: Teller, context: Context) {
        teller.clear = clear
        teller.dark = dark
    }
}
#endif

#if os(iOS)
private struct SeeThrough: ViewModifier {
    let on: Bool
    func body(content: Content) -> some View {
        if on { content.containerBackground(.clear, for: .navigation) } else { content }
    }
}

/// What is behind the app's places: brighter on Home than on the others, and it goes over from the one into the other.
struct ShellBackdrop: View {
    @Environment(AppModel.self) private var model
    @Environment(AppModel.WindowState.self) private var window
    @Environment(Slide.self) private var slide
    @AppStorage(LookSetting.key) private var fromTheBook = true

    var body: some View {
        let home = slide.share(of: .home, here: window.tab)
        if fromTheBook {
            BookBackdrop(work: model.bookInHand, colours: model.colours(of: model.bookInHand), faint: 1 - home)
        } else {
            // Rows stand on another ground than covers do.
            let bare = home + slide.share(of: .library, here: window.tab)
            ZStack {
                Color(.systemBackground)
                Color(.systemGroupedBackground).opacity(1 - bare)
            }
            .ignoresSafeArea()
        }
    }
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
                .foregroundStyle(Color(hex: "#F7EFDC"))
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

/// What stands over a page for a while: the voice, a message, a way back. As dark as the bar at the foot.
private struct BookFloat: ViewModifier {
    @Environment(AppModel.self) private var model
    @AppStorage(LookSetting.key) private var fromTheBook = true
    let radius: CGFloat
    func body(content: Content) -> some View {
        let work = model.reading?.work ?? model.bookInHand
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        content
            .background(fromTheBook ? Color(hex: model.colours(of: work).ground).opacity(0.93) : .clear, in: shape)
            .background(.background.opacity(fromTheBook ? 0 : 0.7), in: shape)
            .glassEffect(.regular, in: shape)
            .bookTone(work)
    }
}

extension View {
    func bookFloat(_ radius: CGFloat = 26) -> some View { modifier(BookFloat(radius: radius)) }
    func bookCard(_ radius: CGFloat = 20) -> some View { modifier(BookCard(radius: radius)) }
    func bookTone(_ work: Work?) -> some View { modifier(BookTone(work: work)) }
    func bookSheet(_ work: Work?) -> some View { modifier(BookSheet(work: work)) }
    /// In the colours of this book, on its cover.
    func bookLook(_ work: Work?, faint: Bool = false) -> some View { modifier(BookLook(work: work, behind: faint ? .faint : .cover)) }
    /// The same for one of the app's places, which has the cover behind it already.
    func placeLook(_ work: Work?) -> some View {
        #if os(iOS)
        modifier(BookLook(work: work, behind: .shell))
        #else
        bookLook(work, faint: true)
        #endif
    }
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
        // It stands outside the screen that has the colours.
        .bookTone(work)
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
    /// From 0, the cover in full, to 1, with only its colours left.
    let faint: Double
    @State private var image: PlatformImage?
    @State private var dim = 1.0

    var body: some View {
        let ground = Color(hex: colours.ground)
        // The same, darker still: over the cover, under what stands on it.
        let shade = ground.mix(with: .black, by: 0.22)
        GeometryReader { proxy in
            ZStack {
                ground
                if let image {
                    Image(platformImage: image)
                        .resizable()
                        .aspectRatio(contentMode: .fill)
                        .frame(width: proxy.size.width + 120, height: proxy.size.height + 120)
                        .clipped()
                        .blur(radius: 46 * max(1, min(proxy.size.width, proxy.size.height) / 664), opaque: true)
                        .saturation(1.15)
                        // A cover that is mostly white would leave nothing to read the words on.
                        .colorMultiply(Color(white: dim))
                        .opacity(0.62 - 0.27 * faint)
                        .frame(width: proxy.size.width, height: proxy.size.height)
                }
                shade.opacity(0.6 * faint)
                Group {
                    LinearGradient(stops: [.init(color: shade, location: 0.04), .init(color: shade.opacity(0), location: 0.52)], startPoint: .bottom, endPoint: .top)
                    LinearGradient(stops: [.init(color: shade.opacity(0.8), location: 0), .init(color: shade.opacity(0.33), location: 0.6), .init(color: shade.opacity(0.13), location: 1)],
                                   startPoint: .leading, endPoint: .trailing)
                }
                .opacity(1 - faint)
            }
        }
        .ignoresSafeArea()
        .task(id: work.map(CoverPalette.key)) {
            guard let work, let covers = model.covers else { return image = nil }
            image = covers.cached(workID: work.id, thumb: true)
            if image == nil, work.coverEditionID != nil || work.coverVersion != nil {
                let found = await covers.image(workID: work.id, thumb: true)
                guard !Task.isCancelled else { return }
                image = found
            }
            if let image { dim = min(1, 0.5 / max(0.05, CoverPalette.light(of: image))) }
        }
        .accessibilityHidden(true)
    }
}

/// A chapter's name for saying in passing, or nil when it is too long for that:
/// "CHAPTER II." is Chapter II. The web says it the same way (reader/left.ts).
func chapterInPassing(_ name: String?) -> String? {
    guard var said = name?.split(whereSeparator: \.isWhitespace).joined(separator: " "), !said.isEmpty else { return nil }
    if said.hasSuffix(".") || said.hasSuffix(":") { said.removeLast() }
    if said == said.uppercased() {
        said = said.split(separator: " ", omittingEmptySubsequences: false)
            .map { $0.allSatisfy { "IVXLC".contains($0) } ? String($0) : $0.prefix(1) + $0.dropFirst().lowercased() }.joined(separator: " ")
    }
    return !said.isEmpty && said.count <= 34 ? said : nil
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
