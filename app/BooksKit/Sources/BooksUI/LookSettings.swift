#if os(iOS)
import BooksCore
import SwiftUI
import UIKit

/// How books look, in the sheet over an open book.
struct ReaderSettingsView: View {
    @Bindable var reader: ReaderModel

    var body: some View {
        NavigationStack {
            Form {
                LookSections(settings: $reader.settings, pdf: reader.isPDF ? reader : nil)
                AidsSection(reader: reader)
                Section {
                    Toggle("Only for this book", isOn: Binding(get: { reader.onlyThisBook }, set: { reader.keepForThisBook($0) }))
                } footer: {
                    Text(reader.onlyThisBook ? "Changes here are kept for this book. Your other books stay as they are."
                        : "Turn this on to give this book a look of its own.")
                }
            }
            .navigationTitle("Appearance")
            .navigationBarTitleDisplayMode(.inline)
        }
    }
}

/// The same in the app's settings, with a few lines of a book to try it on.
struct ReadingSettingsView: View {
    @State private var settings = ReaderSettings.load()
    @Environment(AppModel.self) private var model
    @Environment(\.deviceIsDark) private var deviceIsDark

    var body: some View {
        VStack(spacing: 0) {
            SamplePage(settings: settings, systemDark: deviceIsDark)
                .frame(height: 190)
                .clipShape(.rect(cornerRadius: 18, style: .continuous))
                .overlay { RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(.separator, lineWidth: 0.5) }
                .padding(.horizontal, 20).padding(.vertical, 12)
                .frame(maxWidth: 720)
            BookForm { LookSections(settings: $settings) }
        }
        .bookLook(model.bookInHand, faint: true)
        .navigationTitle("Reading")
        .navigationBarTitleDisplayMode(.inline)
        .onChange(of: settings) { _, now in
            guard now != ReaderSettings.load() else { return }
            now.save()
            NotificationCenter.default.post(name: ReaderModel.settingsChanged, object: nil)
        }
        .onReceive(NotificationCenter.default.publisher(for: ReaderModel.settingsChanged)) { _ in
            let now = ReaderSettings.load()
            if now != settings { settings = now }
        }
    }
}

/// What a page looks like with these settings, near enough.
private struct SamplePage: View {
    let settings: ReaderSettings
    let systemDark: Bool
    private static let text = "The wind came round the corner of the house as if it had been waiting there all evening. She turned up her collar, looked once at the lit window behind her, and went down the steps to the road."

    var body: some View {
        let look = settings.colors(systemDark: systemDark)
        let size = 18 * settings.fontSize
        let own = !settings.publisherStyles
        VStack(alignment: .leading, spacing: 10) {
            if settings.earmarkTitles {
                Text("Chapter One").font(.earmarkTitle(size * 1.9)).foregroundStyle(Color(uiColor: UIColor(hex: look.isDark ? "#e5c56c" : "#184762")))
            } else {
                Text("Chapter One").font(font(size * 1.25)).fontWeight(.semibold)
            }
            Text(Self.text)
                .font(font(size)).fontWeight(settings.fontWeight > 1.35 ? .bold : settings.fontWeight > 1.1 ? .semibold : settings.fontWeight < 0.85 ? .light : .regular)
                .kerning(own ? settings.letterSpacing * size : 0)
                .lineSpacing(own ? max(0, (settings.lineHeight - 1.2) * size) : size * 0.2)
        }
        .foregroundStyle(Color(uiColor: UIColor(hex: look.ink)))
        .padding(.horizontal, 26 * settings.pageMargins).padding(.top, 18)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background { SampleTexture(texture: settings.texture, page: UIColor(hex: look.page), dark: look.isDark) }
        .clipped()
        .accessibilityElement()
        .accessibilityLabel("A sample page")
    }

    private func font(_ size: Double) -> Font {
        settings.fontFamily.map { .custom($0, fixedSize: size) } ?? .system(size: size, design: .serif)
    }
}

/// A piece of page colour with its texture on it.
struct SampleTexture: UIViewRepresentable {
    let texture: PageTexture
    let page: UIColor
    let dark: Bool

    func makeUIView(context: Context) -> UIView {
        let view = UIView()
        let over = TextureView()
        over.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(over)
        view.isUserInteractionEnabled = false
        return view
    }

    func updateUIView(_ view: UIView, context: Context) {
        view.backgroundColor = page
        (view.subviews.first as? TextureView)?.show(texture, dark: dark)
    }
}

/// Presets, colours, typeface, size, spacing, and how pages turn.
struct LookSections: View {
    @Binding var settings: ReaderSettings
    /// The open book when it is a PDF, whose pages are pictures: the same page of settings, without what is only for text.
    var pdf: ReaderModel?
    @State private var custom = ReaderSettings.loadCustom()
    @Environment(\.colorScheme) private var scheme

    private var presets: [ReaderSettings.Preset] { ReaderSettings.presets + (custom.map { [$0] } ?? []) }

    var body: some View {
        if let pdf {
            // First what is chosen most, in sight on a phone without scrolling.
            pages(of: pdf)
            page
            PageLightSection(settings: $settings)
        } else {
            text
        }
    }

    private func pages(of pdf: ReaderModel) -> some View {
        let pdf = Bindable(pdf)
        return Group {
            Section("Turning pages") {
                Picker("Turn pages", selection: pdf.movement) {
                    ForEach(PageMovement.allCases, id: \.self) { Text($0.label).tag($0) }
                }
                .pickerStyle(.segmented)
                if pdf.wrappedValue.pdfPaged {
                    Picker("Page turn", selection: $settings.turnStyle) {
                        ForEach(TurnStyle.allCases, id: \.self) { Text($0.label).tag($0) }
                    }
                }
            }
            Section {
                Toggle("Two pages side by side", isOn: pdf.pdfSpread)
                Toggle("Trim empty edges", isOn: $settings.trimsPDF)
            } header: {
                Text("Layout")
            } footer: {
                Text("The pages of a PDF are fixed, so the size and typeface of its text cannot be changed.")
            }
        }
    }

    @ViewBuilder private var text: some View {
        Section {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(presets) { preset in
                        let selected = settings.matches(preset)
                        Button {
                            settings = settings.applying(preset)
                        } label: {
                            Label(preset.name, systemImage: preset.symbol)
                                .font(.subheadline)
                                .padding(.horizontal, 12)
                                .padding(.vertical, 8)
                                .background(selected ? Color.accentColor.opacity(0.25) : Color.secondary.opacity(0.14), in: Capsule())
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(selected ? .isSelected : [])
                    }
                }
            }
            .listRowInsets(EdgeInsets(top: 8, leading: 12, bottom: 8, trailing: 12))
        } header: {
            Text("Presets")
        }
        Section {
            HStack {
                Button { step(\.fontSize, by: -0.1, in: ReaderSettings.fontSizeRange) } label: {
                    Image(systemName: "textformat.size.smaller").frame(maxWidth: .infinity)
                }
                .accessibilityLabel("Smaller text")
                Text("\(Int((settings.fontSize * 100).rounded()))%").monospacedDigit().frame(width: 64)
                Button { step(\.fontSize, by: 0.1, in: ReaderSettings.fontSizeRange) } label: {
                    Image(systemName: "textformat.size.larger").frame(maxWidth: .infinity)
                }
                .accessibilityLabel("Larger text")
            }
            .buttonStyle(.glass)
            .controlSize(.large)

            Picker("Typeface", selection: $settings.fontFamily) {
                Text("Book's own").tag(String?.none)
                ForEach(ReaderSettings.fontFamilies, id: \.self) { name in
                    Text(name).font(.custom(name, size: 17)).tag(String?.some(name))
                }
                ForEach(FontShelf.shared.families, id: \.self) { name in
                    Text(name).font(.custom(name, size: 17)).tag(String?.some(name))
                }
            }
            OwnFontRows(family: $settings.fontFamily)
            Toggle("Big chapter names", isOn: $settings.earmarkTitles)
        }
        page
        Section {
            slider("Margins", "rectangle.portrait.inset.filled", \.pageMargins, ReaderSettings.pageMarginsRange)
            slider("Boldness", "bold", \.fontWeight, ReaderSettings.fontWeightRange)
            Toggle("Use the book's own layout", isOn: $settings.publisherStyles)
            if !settings.publisherStyles {
                slider("Line spacing", "text.line.spacing", \.lineHeight, ReaderSettings.lineHeightRange)
                slider("Paragraph gaps", "text.append", \.paragraphSpacing, ReaderSettings.paragraphSpacingRange)
                slider("Word spacing", "arrow.left.and.right.text.vertical", \.wordSpacing, ReaderSettings.wordSpacingRange, step: 0.05)
                slider("Letter spacing", "character.textbox", \.letterSpacing, ReaderSettings.letterSpacingRange, step: 0.02)
                Toggle("Justify text", isOn: $settings.justify)
                Toggle("Hyphenate", isOn: $settings.hyphenate)
            }
        } header: {
            Text("Layout")
        } footer: {
            Text("Turn the book's own layout off to set spacing, alignment and hyphenation yourself.")
        }
        Section("Turning pages") {
            Picker("Turn pages", selection: $settings.movement) {
                ForEach(PageMovement.allCases, id: \.self) { Text($0.label).tag($0) }
            }
            .pickerStyle(.segmented)
            if !settings.scroll {
                Picker("Page turn", selection: $settings.turnStyle) {
                    ForEach(TurnStyle.allCases, id: \.self) { Text($0.label).tag($0) }
                }
                Picker("Columns", selection: $settings.columns) {
                    ForEach(ReaderSettings.Columns.allCases, id: \.self) { Text($0.label).tag($0) }
                }
            }
        }
        if !settings.scroll {
            Section {
                line("Top", $settings.topLine)
                line("Bottom left", $settings.leftLine)
                line("Bottom right", $settings.rightLine)
            } header: {
                Text("Around the page")
            } footer: {
                Text("Shown in small print while the buttons are away.")
            }
        }
        PageLightSection(settings: $settings)
        Section {
            Button("Save these as my preset") {
                settings.saveAsCustom()
                custom = ReaderSettings.loadCustom()
            }
            .disabled(presets.contains { settings.matches($0) })
            Button("Reset to Burrow's style") { settings = ReaderSettings() }
        }
    }

    // MARK: The page itself

    private var page: some View {
        Section(pdf == nil ? "Page" : "Around the page") {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 58, maximum: 84), spacing: 6)], spacing: 12) {
                ForEach(ReaderSettings.Theme.allCases, id: \.self) { theme in
                    let selected = settings.theme == theme
                    Button { settings.theme = theme } label: {
                        VStack(spacing: 5) {
                            swatch(theme)
                                .frame(width: 42, height: 42)
                                .overlay { Circle().strokeBorder(selected ? Color.accentColor : Color.secondary.opacity(0.35), lineWidth: selected ? 3 : 1) }
                            Text(theme.label).font(.caption2).lineLimit(1).minimumScaleFactor(0.8)
                                .foregroundStyle(selected ? .primary : .secondary)
                        }
                        .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("\(theme.label) page")
                    .accessibilityAddTraits(selected ? .isSelected : [])
                }
            }
            .padding(.vertical, 6)
            if settings.theme == .auto {
                Picker("In light mode", selection: $settings.lightTheme) {
                    ForEach(ReaderSettings.Theme.lights, id: \.self) { Text($0.label).tag($0) }
                }
                Picker("In dark mode", selection: $settings.darkTheme) {
                    ForEach(ReaderSettings.Theme.darks, id: \.self) { Text($0.label).tag($0) }
                }
            }
            if settings.theme == .custom {
                ColorPicker("Page colour", selection: color(\.page), supportsOpacity: false)
                ColorPicker("Text colour", selection: color(\.ink), supportsOpacity: false)
                if settings.ownColors.contrast < 4.5 {
                    Label("These two colours are close together, which is tiring to read.", systemImage: "exclamationmark.triangle")
                        .font(.footnote).foregroundStyle(.secondary)
                }
            }
            if pdf == nil {
                Picker("Paper", selection: $settings.texture) {
                    ForEach(PageTexture.allCases, id: \.self) { Text($0.label).tag($0) }
                }
            }
        }
    }

    @ViewBuilder private func swatch(_ theme: ReaderSettings.Theme) -> some View {
        let look = theme == .custom ? settings.ownColors : theme.colors
        ZStack {
            if let look {
                Circle().fill(Color(uiColor: UIColor(hex: look.page)))
                Text("Aa").font(.system(.footnote, design: .serif).weight(.semibold)).foregroundStyle(Color(uiColor: UIColor(hex: look.ink)))
            } else {
                let day = settings.lightTheme.colors?.page ?? "#FFFFFF", night = settings.darkTheme.colors?.page ?? "#000000"
                Circle().fill(LinearGradient(stops: [.init(color: Color(uiColor: UIColor(hex: day)), location: 0.5), .init(color: Color(uiColor: UIColor(hex: night)), location: 0.5)],
                                             startPoint: .topLeading, endPoint: .bottomTrailing))
            }
        }
    }

    private func color(_ key: WritableKeyPath<PageColors, String>) -> Binding<Color> {
        Binding(get: { Color(uiColor: UIColor(hex: settings.ownColors[keyPath: key])) }, set: { chosen in
            var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0
            UIColor(chosen).getRed(&r, green: &g, blue: &b, alpha: nil)
            settings.ownColors[keyPath: key] = PageColors.hex(red: Double(r), green: Double(g), blue: Double(b))
        })
    }

    private func line(_ title: String, _ value: Binding<PageLine>) -> some View {
        Picker(title, selection: value) {
            ForEach(PageLine.allCases, id: \.self) { Text($0.label).tag($0) }
        }
    }

    private func step(_ key: WritableKeyPath<ReaderSettings, Double>, by amount: Double, in range: ClosedRange<Double>) {
        let next = ((settings[keyPath: key] + amount) * 10).rounded() / 10
        settings[keyPath: key] = min(max(next, range.lowerBound), range.upperBound)
    }

    private func slider(_ title: String, _ icon: String, _ key: WritableKeyPath<ReaderSettings, Double>,
                        _ range: ClosedRange<Double>, step: Double = 0.1) -> some View {
        LabeledContent {
            Slider(value: Binding(get: { settings[keyPath: key] },
                                  set: { settings[keyPath: key] = ($0 * 100).rounded() / 100 }),
                   in: range, step: step)
                .frame(maxWidth: 220)
        } label: {
            Label(title, systemImage: icon)
        }
    }
}

/// The small print above and below the text, while the buttons are away.
struct PageLinesView: View {
    let reader: ReaderModel
    let title: String
    let compact: Bool

    var body: some View {
        let settings = reader.settings
        // The minute hand and the battery move while nobody touches the page.
        TimelineView(.everyMinute) { time in
            VStack(spacing: 0) {
                text(settings.topLine, at: time.date)
                    .frame(maxWidth: 420)
                    .padding(.horizontal, 70)
                    .frame(maxWidth: .infinity)
                    .frame(height: max(14, ReaderModel.textTop(compact: compact) - (compact ? 10 : 8)), alignment: .bottom)
                Spacer(minLength: 0)
                HStack {
                    text(settings.leftLine, at: time.date)
                    Spacer(minLength: 16)
                    text(settings.rightLine, at: time.date)
                }
                .padding(.horizontal, compact ? 40 : 30)
                .padding(.bottom, compact ? 10 : 26)
            }
            .font(.system(size: 12, design: settings.fontFamily == nil ? .serif : .default))
            .monospacedDigit()
            .lineLimit(1)
            .foregroundStyle(Color(uiColor: reader.pageInk).opacity(0.55))
        }
        .ignoresSafeArea()
        .allowsHitTesting(false)
        .accessibilityHidden(true)
        .onAppear { UIDevice.current.isBatteryMonitoringEnabled = true }
    }

    @ViewBuilder private func text(_ line: PageLine, at now: Date) -> some View {
        switch line {
        case .none: EmptyView()
        case .title: Text(title)
        case .chapter: Text(reader.chapterNow ?? title)
        case .page: if let page = reader.page { Text(reader.pageCount.map { "\(page) of \($0)" } ?? "\(page)") }
        case .percent: Text("\(Int((reader.percent * 100).rounded()))%")
        case .pagesLeft:
            if let left = reader.pagesLeftInChapter {
                Text(left == 0 ? "Last page of chapter" : left == 1 ? "1 page left in chapter" : "\(left) pages left in chapter")
            }
        case .chapterTime: if let left = reader.timeLeftInChapter { Text(left) }
        case .bookTime: if let left = reader.timeLeftInBook { Text(left) }
        case .clock: Text(now, format: .dateTime.hour().minute())
        case .battery:
            let level = UIDevice.current.batteryLevel
            if level >= 0 { Text("\(Image(systemName: UIDevice.current.batteryState == .charging ? "battery.100percent.bolt" : "battery.75percent")) \(Int((level * 100).rounded()))%") }
        }
    }
}

#if DEBUG
/// For the app's self-test: the settings page by itself, to take a picture of.
@MainActor
public enum LookDebug {
    public static func settingsPage(_ model: AppModel) -> UIViewController { UIHostingController(rootView: NavigationStack { ReadingSettingsView() }.environment(model)) }
}
#endif

/// "Back to page 47", after a jump.
struct WayBackButton: View {
    @Environment(AppModel.self) private var model
    @AppStorage(LookSetting.key) private var fromTheBook = true
    let reader: ReaderModel
    let work: Work

    var body: some View {
        if let back = reader.wayBack {
            HStack(spacing: 0) {
                Button { reader.goBack() } label: {
                    Label { Text(back.page.map { "Back to page \($0)" } ?? "Back to where you were").font(.big(20, relativeTo: .headline)) } icon: {
                        Image(systemName: "arrow.uturn.backward").font(.subheadline.weight(.bold)).foregroundStyle(.tint)
                    }
                        .lineLimit(1)
                        .padding(.leading, 18).padding(.trailing, 10).padding(.vertical, 12)
                        .contentShape(.rect)
                }
                Button { reader.forgetWayBack() } label: {
                    Image(systemName: "xmark").font(.footnote.weight(.semibold)).foregroundStyle(.secondary)
                        .padding(.leading, 6).padding(.trailing, 16).padding(.vertical, 12)
                        .contentShape(.rect)
                }
                .accessibilityLabel("Stay here")
            }
            .buttonStyle(.plain)
            .background(fromTheBook ? Color(hex: model.colours(of: work).ground).opacity(0.93) : Color(.systemBackground).opacity(0.7), in: .capsule)
            .glassEffect(.regular.interactive(), in: .capsule)
            .bookTone(work)
            .transition(.opacity.combined(with: .move(edge: .bottom)))
        }
    }
}
#endif
