#if os(iOS)
import BooksCore
import SwiftUI
import UIKit

/// Hosts Readium's page view controller.
private struct NavigatorHost: UIViewControllerRepresentable {
    let controller: UIViewController

    func makeUIViewController(context: Context) -> UIViewController { controller }
    func updateUIViewController(_ controller: UIViewController, context: Context) {}
}

/// The reader: the book full screen, with controls that appear on a tap.
struct ReaderScreen: View {
    @Environment(AppModel.self) private var model
    @Environment(AppModel.WindowState.self) private var window
    @Environment(\.colorScheme) private var colorScheme
    let reading: AppModel.Reading

    @State private var reader: ReaderModel?
    @State private var showContents = false
    @State private var showSettings = false
    @State private var showSearch = false

    var body: some View {
        ZStack {
            if let reader {
                SwiftUI.Color(reader.pageBackground).ignoresSafeArea()
                switch reader.state {
                case .opening:
                    ProgressView()
                case .failed(let message):
                    ContentUnavailableView {
                        Label("Can't open this book", systemImage: "exclamationmark.triangle")
                    } description: {
                        Text(message)
                    } actions: {
                        Button("Close") { close() }.buttonStyle(.glassProminent)
                    }
                case .ready:
                    if let host = reader.host {
                        NavigatorHost(controller: host)
                            .ignoresSafeArea()
                    }
                    controls(reader)
                }
            }
        }
        .overlay(alignment: .bottom) {
            if let reader { UndoRemovedBar(reader: reader).padding(.bottom, 70) }
        }
        .statusBarHidden(reader?.showControls == false)
        .persistentSystemOverlays(reader?.showControls == false ? .hidden : .automatic)
        .preferredColorScheme(reader.map { $0.settings.theme == .auto || $0.isPDF ? nil : ($0.pageIsDark ? .dark : .light) } ?? nil)
        .task {
            guard reader == nil else { return }
            let editionID = reading.edition.id
            let created = ReaderModel(editionID: editionID, file: reading.file, db: model.db, save: { [weak model] locator, percent, finished in
                model?.saveProgress(editionID: editionID, locator: locator, percent: percent, finished: finished)
            }, saveAnnotation: { [weak model] row in
                model?.saveAnnotation(row)
            }, saveInk: { [weak model] page, drawing, preview in
                model?.saveInk(editionID: editionID, page: page, drawing: drawing, preview: preview)
            })
            created.systemIsDark = colorScheme == .dark
            reader = created
            await created.open(savedProgress: model.progress(reading.edition))
            if let mark = model.takePendingMark(editionID: editionID) { created.go(to: mark) }
        }
        .onChange(of: colorScheme) { _, scheme in reader?.systemIsDark = scheme == .dark }
        .onDisappear {
            reader?.saveNow()
            model.flush() // closes the reading session and sends it
        }
        .sheet(isPresented: $showContents) {
            if let reader { ContentsList(reader: reader) }
        }
        .sheet(isPresented: $showSearch) {
            if let reader { SearchList(reader: reader) }
        }
        .sheet(item: editingBinding) { row in
            if let reader {
                AnnotationEditor(reader: reader, row: row)
                    .presentationDetents([.medium, .large])
            }
        }
        .sheet(isPresented: $showSettings) {
            if let reader {
                ReaderSettingsView(reader: reader)
                    .presentationDetents([.medium, .large])
                    .presentationBackgroundInteraction(.enabled(upThrough: .medium))
            }
        }
        .alert("Jump to the other device's place?", isPresented: jumpBinding) {
            Button("Jump") {
                if let row = model.incomingProgress { reader?.jump(to: row) }
                model.clearIncomingProgress()
            }
            Button("Stay here", role: .cancel) { model.declineIncomingProgress() }
        } message: {
            if let row = model.incomingProgress {
                Text("\(JumpOfferGate.detail(ahead: row.percent > (reader?.percent ?? 0), listening: false)) It is \(Int((row.percent * 100).rounded()))% through this book.")
            }
        }
    }

    private var jumpBinding: Binding<Bool> {
        Binding(
            get: {
                guard let row = model.incomingProgress, row.editionID == reading.edition.id, let reader else { return false }
                // The same page, give or take, is not worth interrupting for.
                return abs(row.percent - reader.percent) > 0.01
            },
            set: { if !$0 { model.clearIncomingProgress() } }
        )
    }

    private var editingBinding: Binding<AnnotationRow?> {
        Binding(get: { reader?.editing }, set: { reader?.editing = $0 })
    }

    private func close() {
        reader?.saveNow()
        window.reading = nil
    }

    @ViewBuilder
    private func controls(_ reader: ReaderModel) -> some View {
        VStack {
            if reader.showControls {
                HStack(spacing: 12) {
                    Button(action: close) { Image(systemName: "chevron.down").frame(width: 28, height: 28) }
                        .accessibilityLabel("Close book")
                    Spacer()
                    Button { showSearch = true } label: { Image(systemName: "magnifyingglass").frame(width: 28, height: 28) }
                        .accessibilityLabel("Search in this book")
                    Button { reader.toggleBookmark() } label: {
                        Image(systemName: reader.bookmarkHere == nil ? "bookmark" : "bookmark.fill").frame(width: 28, height: 28)
                    }
                    .accessibilityLabel(reader.bookmarkHere == nil ? "Bookmark this page" : "Remove bookmark")
                    Button { showContents = true } label: { Image(systemName: "list.bullet").frame(width: 28, height: 28) }
                        .accessibilityLabel("Contents, bookmarks and highlights")
                    if !reader.isPDF, model.counterpart(of: reading.edition) != nil {
                        Button {
                            guard let place = reader.place else { return }
                            reader.saveNow()
                            model.focus(window)
                            model.switchToListening(from: reading, href: place.href, progression: place.progression)
                        } label: {
                            Image(systemName: "headphones").frame(width: 28, height: 28)
                        }
                        .disabled(model.isSwitching)
                        .accessibilityLabel("Listen from here")
                    }
                    if reader.isPDF {
                        Button { reader.pdfSpread.toggle() } label: {
                            Image(systemName: reader.pdfSpread ? "rectangle.split.2x1.fill" : "rectangle.split.2x1")
                                .frame(width: 28, height: 28)
                        }
                        .accessibilityLabel("Two pages side by side")
                        .accessibilityAddTraits(reader.pdfSpread ? .isSelected : [])
                        Button { reader.isDrawing.toggle() } label: {
                            Image(systemName: reader.isDrawing ? "pencil.tip.crop.circle.fill" : "pencil.tip.crop.circle")
                                .frame(width: 28, height: 28)
                        }
                        .accessibilityLabel(reader.isDrawing ? "Stop drawing" : "Draw on the page")
                        if reader.isDrawing {
                            Button(role: .destructive) { reader.ink?.eraseCurrentPage() } label: {
                                Image(systemName: "eraser").frame(width: 28, height: 28)
                            }
                            .accessibilityLabel("Erase this page's drawing")
                        }
                    }
                    if !reader.isPDF {
                        Button { showSettings = true } label: { Image(systemName: "textformat.size").frame(width: 28, height: 28) }
                            .accessibilityLabel("Text settings")
                    }
                }
                .buttonStyle(.glass)
                .buttonBorderShape(.circle)
                .padding(.horizontal)
                .transition(.move(edge: .top).combined(with: .opacity))
            }
            Spacer()
            if reader.showControls {
                VStack(spacing: 2) {
                    Text(reader.chapterTitle ?? reading.work.title).font(.caption.weight(.semibold)).lineLimit(1)
                    Text("\(Int((reader.percent * 100).rounded()))% read").font(.caption2).foregroundStyle(.secondary).monospacedDigit()
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 8)
                .glassEffect()
                .padding(.bottom, 4)
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .animation(.easeInOut(duration: 0.2), value: reader.showControls)
        .background {
            // Keyboard shortcuts for a Mac or an iPad with a keyboard.
            Group {
                Button("Close book") { close() }.keyboardShortcut(.escape, modifiers: [])
                Button("Search in book") { showSearch = true }.keyboardShortcut("f", modifiers: .command)
                Button("Bookmark page") { reader.toggleBookmark() }.keyboardShortcut("d", modifiers: .command)
                Button("Contents") { showContents = true }.keyboardShortcut("t", modifiers: .command)
                Button("Larger text") { reader.settings.fontSize = min(reader.settings.fontSize + 0.1, ReaderSettings.fontSizeRange.upperBound) }
                    .keyboardShortcut("+", modifiers: .command)
                Button("Smaller text") { reader.settings.fontSize = max(reader.settings.fontSize - 0.1, ReaderSettings.fontSizeRange.lowerBound) }
                    .keyboardShortcut("-", modifiers: .command)
            }
            .opacity(0)
            .accessibilityHidden(true)
        }
    }
}

extension AnnotationRow: Identifiable {}

/// Contents, bookmarks and highlights: the three ways to find a place.
private struct ContentsList: View {
    enum Pane: String, CaseIterable { case pages = "Pages", contents = "Contents", bookmarks = "Bookmarks", highlights = "Highlights" }
    /// Page thumbnails are for PDFs only.
    private var panes: [Pane] { Pane.allCases.filter { $0 != .pages || reader.isPDF } }

    let reader: ReaderModel
    @Environment(\.dismiss) private var dismiss
    @State private var pane: Pane

    init(reader: ReaderModel) {
        self.reader = reader
        _pane = State(initialValue: !reader.contents.isEmpty ? .contents : reader.isPDF ? .pages : .bookmarks)
    }

    var body: some View {
        NavigationStack {
            Group {
                switch pane {
                case .pages: pages
                case .contents: contents
                case .bookmarks: bookmarks
                case .highlights: highlights
                }
            }
            .navigationBarTitleDisplayMode(.inline)
            .safeAreaInset(edge: .bottom) { UndoRemovedBar(reader: reader).padding(.bottom, 8) }
            .safeAreaInset(edge: .top) {
                Picker("Show", selection: $pane) {
                    ForEach(panes, id: \.self) { Text($0.rawValue).tag($0) }
                }
                .pickerStyle(.segmented)
                .frame(maxWidth: 480)
                .padding(.horizontal)
                .padding(.vertical, 8)
                .frame(maxWidth: .infinity)
                .background(.bar)
            }
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
        }
    }

    private var pages: some View {
        let current = reader.pdfPageIndex
        return ScrollViewReader { proxy in
            ScrollView {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 96, maximum: 140), spacing: 14)], spacing: 16) {
                    ForEach(0..<reader.pdfPageCount, id: \.self) { index in
                        Button {
                            reader.goToPDFPage(index)
                            dismiss()
                        } label: {
                            VStack(spacing: 6) {
                                PageThumbnail(reader: reader, index: index)
                                    .overlay {
                                        RoundedRectangle(cornerRadius: 4)
                                            .strokeBorder(index == current ? AnyShapeStyle(.tint) : AnyShapeStyle(.quaternary), lineWidth: index == current ? 3 : 1)
                                    }
                                Text("\(index + 1)").font(.caption).monospacedDigit().foregroundStyle(.secondary)
                            }
                        }
                        .buttonStyle(.plain)
                        .id(index)
                        .accessibilityLabel("Page \(index + 1)")
                        .accessibilityAddTraits(index == current ? .isSelected : [])
                    }
                }
                .padding()
            }
            .onAppear { if let current { proxy.scrollTo(current, anchor: .center) } }
        }
    }

    @ViewBuilder private var contents: some View {
        if reader.contents.isEmpty {
            ContentUnavailableView("No contents", systemImage: "list.bullet", description: Text("This book has no table of contents."))
        } else {
            List(reader.contents) { entry in
                Button {
                    reader.go(to: entry)
                    dismiss()
                } label: {
                    Text(entry.title)
                        .font(entry.level == 0 ? .body : .callout)
                        .padding(.leading, CGFloat(entry.level) * 16)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
    }

    @ViewBuilder private var bookmarks: some View {
        if reader.bookmarks.isEmpty {
            ContentUnavailableView("No bookmarks", systemImage: "bookmark",
                                   description: Text("Tap the bookmark button on a page to keep its place."))
        } else {
            List {
                ForEach(reader.bookmarks) { row in
                    Button {
                        reader.go(to: row)
                        dismiss()
                    } label: {
                        HStack {
                            Image(systemName: "bookmark.fill").foregroundStyle(.tint)
                            Text(row.chapterTitle ?? row.locator["locations"]?["position"]?.intValue.map { "Page \($0)" } ?? "Bookmark")
                            Spacer()
                            Text(percentText(row)).foregroundStyle(.secondary).monospacedDigit()
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .swipeActions { Button("Remove", role: .destructive) { reader.remove(row) } }
                }
            }
        }
    }

    @ViewBuilder private var highlights: some View {
        if reader.highlights.isEmpty {
            ContentUnavailableView("No highlights", systemImage: "highlighter",
                                   description: Text("Select some text, then choose Highlight or Add note."))
        } else {
            List {
                ForEach(reader.highlights) { row in
                    Button {
                        reader.go(to: row)
                        dismiss()
                    } label: {
                        HStack(alignment: .top, spacing: 12) {
                            RoundedRectangle(cornerRadius: 2)
                                .fill(SwiftUI.Color(HighlightColor.named(row.color).uiColor))
                                .frame(width: 4)
                            VStack(alignment: .leading, spacing: 4) {
                                Text(row.quote ?? "Highlight").font(.callout).lineLimit(4)
                                if let note = row.text, !note.isEmpty {
                                    Label(note, systemImage: "note.text").font(.footnote).foregroundStyle(.secondary).lineLimit(3)
                                }
                                Text([row.chapterTitle, percentText(row)].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · "))
                                    .font(.caption).foregroundStyle(.tertiary)
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .swipeActions {
                        Button("Remove", role: .destructive) { reader.remove(row) }
                        Button("Edit") { dismiss(); reader.editing = row }
                    }
                }
            }
        }
    }

    private func percentText(_ row: AnnotationRow) -> String {
        row.bookFraction.map { "\(Int(($0 * 100).rounded()))%" } ?? ""
    }
}

/// One PDF page, drawn small when it comes into view.
private struct PageThumbnail: View {
    let reader: ReaderModel
    let index: Int
    @State private var image: UIImage?

    var body: some View {
        Group {
            if let image {
                Image(uiImage: image).resizable().aspectRatio(contentMode: .fit)
            } else {
                Rectangle().fill(.quaternary).aspectRatio(0.71, contentMode: .fit)
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: 4))
        .task { if image == nil { image = reader.pdfThumbnail(page: index, width: 280) } }
        .accessibilityHidden(true)
    }
}

/// "Highlight removed. Undo", shown for a few seconds after a removal.
private struct UndoRemovedBar: View {
    let reader: ReaderModel

    var body: some View {
        if let row = reader.justRemoved {
            HStack(spacing: 14) {
                Text(row.kind == AnnotationRow.note ? "Note removed" : "Highlight removed")
                Button("Undo") { reader.undoRemove() }.fontWeight(.semibold)
            }
            .font(.callout)
            .padding(.horizontal, 18).padding(.vertical, 12)
            .glassEffect(.regular.interactive(), in: .capsule)
            .transition(.opacity)
            .accessibilityElement(children: .contain)
            .onAppear { AccessibilityNotification.Announcement("Removed. Undo is available.").post() }
        }
    }
}

/// A highlight: its colour, its note, and a way to remove it.
private struct AnnotationEditor: View {
    let reader: ReaderModel
    let row: AnnotationRow
    @Environment(\.dismiss) private var dismiss
    @State private var color: HighlightColor
    @State private var note: String

    init(reader: ReaderModel, row: AnnotationRow) {
        self.reader = reader
        self.row = row
        _color = State(initialValue: HighlightColor.named(row.color))
        _note = State(initialValue: row.text ?? "")
    }

    var body: some View {
        NavigationStack {
            Form {
                if let quote = row.quote {
                    Section {
                        Text(quote).font(.callout).lineLimit(6)
                            .padding(.leading, 10)
                            .overlay(alignment: .leading) {
                                RoundedRectangle(cornerRadius: 2).fill(SwiftUI.Color(color.uiColor)).frame(width: 4)
                            }
                    }
                }
                Section("Colour") {
                    HStack(spacing: 18) {
                        ForEach(HighlightColor.allCases) { option in
                            Button { color = option } label: {
                                Circle().fill(SwiftUI.Color(option.uiColor))
                                    .frame(width: 34, height: 34)
                                    .overlay { if option == color { Image(systemName: "checkmark").font(.footnote.bold()).foregroundStyle(.black) } }
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("\(option.rawValue.capitalized) highlight")
                            .accessibilityAddTraits(option == color ? .isSelected : [])
                        }
                    }
                    .padding(.vertical, 4)
                }
                Section("Note") {
                    TextField("Add a note", text: $note, axis: .vertical).lineLimit(3...10)
                }
                Section {
                    Button("Remove highlight", role: .destructive) {
                        reader.remove(row)
                        dismiss()
                    }
                }
            }
            .navigationTitle("Highlight")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") {
                        reader.update(row, color: color, note: note)
                        dismiss()
                    }
                }
            }
        }
    }
}

/// Search inside the book.
private struct SearchList: View {
    let reader: ReaderModel
    @Environment(\.dismiss) private var dismiss
    @State private var query: String

    init(reader: ReaderModel) {
        self.reader = reader
        _query = State(initialValue: reader.searchedFor)
    }

    var body: some View {
        NavigationStack {
            List(reader.searchHits) { hit in
                Button {
                    reader.go(to: hit)
                    dismiss()
                } label: {
                    VStack(alignment: .leading, spacing: 3) {
                        (Text(hit.before.suffix(60).trimmingPrefix(while: \.isNewline)).foregroundStyle(.secondary)
                            + Text(hit.match).bold()
                            + Text(hit.after.prefix(80)).foregroundStyle(.secondary))
                            .font(.callout).lineLimit(3)
                        if let chapter = hit.chapter { Text(chapter).font(.caption).foregroundStyle(.tertiary) }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
            .overlay {
                if reader.searchHits.isEmpty {
                    if reader.isSearching {
                        ProgressView()
                    } else if reader.searchedFor.isEmpty {
                        ContentUnavailableView("Search this book", systemImage: "magnifyingglass")
                    } else {
                        ContentUnavailableView.search(text: reader.searchedFor)
                    }
                }
            }
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Words or a phrase")
            .onSubmit(of: .search) { reader.search(query) }
            .onChange(of: query) { _, text in if text.isEmpty { reader.clearSearch() } }
            .navigationTitle(reader.searchHits.isEmpty ? "Search" : "\(reader.searchHits.count)\(reader.searchHits.count >= 500 ? "+" : "") results")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
    }
}

/// Typography: typeface, size, spacing, margins, theme.
private struct ReaderSettingsView: View {
    @Bindable var reader: ReaderModel
    @State private var custom = ReaderSettings.loadCustom()

    private var presets: [ReaderSettings.Preset] { ReaderSettings.presets + (custom.map { [$0] } ?? []) }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            ForEach(presets) { preset in
                                let selected = reader.settings.matches(preset)
                                Button {
                                    reader.settings = reader.settings.applying(preset)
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
                    HStack(spacing: 0) {
                        ForEach(ReaderSettings.Theme.allCases, id: \.self) { theme in
                            let selected = reader.settings.theme == theme
                            Button { reader.settings.theme = theme } label: {
                                VStack(spacing: 5) {
                                    ZStack {
                                        Circle().fill(swatch(theme))
                                        Text("Aa").font(.system(.footnote, design: .serif).weight(.semibold))
                                            .foregroundStyle(ink(theme))
                                    }
                                    .frame(width: 40, height: 40)
                                    .overlay { Circle().strokeBorder(selected ? Color.accentColor : Color.secondary.opacity(0.35), lineWidth: selected ? 3 : 1) }
                                    Text(theme.label).font(.caption2)
                                        .foregroundStyle(selected ? .primary : .secondary)
                                }
                                .frame(maxWidth: .infinity)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("\(theme.label) page")
                            .accessibilityAddTraits(selected ? .isSelected : [])
                        }
                    }
                    .padding(.vertical, 4)
                    .listRowSeparator(.hidden)

                    HStack {
                        Button { step(\.fontSize, by: -0.1, in: ReaderSettings.fontSizeRange) } label: {
                            Image(systemName: "textformat.size.smaller").frame(maxWidth: .infinity)
                        }
                        .accessibilityLabel("Smaller text")
                        Text("\(Int((reader.settings.fontSize * 100).rounded()))%").monospacedDigit().frame(width: 64)
                        Button { step(\.fontSize, by: 0.1, in: ReaderSettings.fontSizeRange) } label: {
                            Image(systemName: "textformat.size.larger").frame(maxWidth: .infinity)
                        }
                        .accessibilityLabel("Larger text")
                    }
                    .buttonStyle(.glass)
                    .controlSize(.large)

                    Picker("Typeface", selection: $reader.settings.fontFamily) {
                        Text("Book's own").tag(String?.none)
                        ForEach(ReaderSettings.fontFamilies, id: \.self) { name in
                            Text(name).font(.custom(name, size: 17)).tag(String?.some(name))
                        }
                    }
                }
                Section {
                    slider("Margins", "rectangle.portrait.inset.filled", \.pageMargins, ReaderSettings.pageMarginsRange)
                    Toggle("Scroll instead of pages", isOn: $reader.settings.scroll)
                    if !reader.settings.scroll {
                        Picker("Columns", selection: $reader.settings.columns) {
                            ForEach(ReaderSettings.Columns.allCases, id: \.self) { Text($0.label).tag($0) }
                        }
                        Toggle("Slide between pages", isOn: $reader.settings.animatePageTurns)
                    }
                    slider("Boldness", "bold", \.fontWeight, ReaderSettings.fontWeightRange)
                }
                Section {
                    Toggle("Use the book's own layout", isOn: $reader.settings.publisherStyles)
                    if !reader.settings.publisherStyles {
                        slider("Line spacing", "text.line.spacing", \.lineHeight, ReaderSettings.lineHeightRange)
                        slider("Paragraph gaps", "text.append", \.paragraphSpacing, ReaderSettings.paragraphSpacingRange)
                        slider("Word spacing", "arrow.left.and.right.text.vertical", \.wordSpacing, ReaderSettings.wordSpacingRange, step: 0.05)
                        slider("Letter spacing", "character.textbox", \.letterSpacing, ReaderSettings.letterSpacingRange, step: 0.02)
                        Toggle("Justify text", isOn: $reader.settings.justify)
                        Toggle("Hyphenate", isOn: $reader.settings.hyphenate)
                    }
                } footer: {
                    Text("Turn this off to set spacing, alignment and hyphenation yourself.")
                }
                Section {
                    Button("Save these as my preset") {
                        reader.settings.saveAsCustom()
                        custom = ReaderSettings.loadCustom()
                    }
                    .disabled(presets.contains { reader.settings.matches($0) })
                    Button("Reset to defaults") { reader.settings = ReaderSettings() }
                }
            }
            .navigationTitle("Text")
            .navigationBarTitleDisplayMode(.inline)
        }
    }

    private func step(_ key: WritableKeyPath<ReaderSettings, Double>, by amount: Double, in range: ClosedRange<Double>) {
        let next = ((reader.settings[keyPath: key] + amount) * 10).rounded() / 10
        reader.settings[keyPath: key] = min(max(next, range.lowerBound), range.upperBound)
    }

    private func swatch(_ theme: ReaderSettings.Theme) -> AnyShapeStyle {
        guard let hex = theme.colors?.page else {
            return AnyShapeStyle(LinearGradient(colors: [.white, .white, .black, .black], startPoint: .topLeading, endPoint: .bottomTrailing))
        }
        return AnyShapeStyle(Color(hex: hex))
    }

    private func ink(_ theme: ReaderSettings.Theme) -> Color {
        theme.colors.map { Color(hex: $0.ink) } ?? .gray
    }

    private func slider(_ title: String, _ icon: String, _ key: WritableKeyPath<ReaderSettings, Double>,
                        _ range: ClosedRange<Double>, step: Double = 0.1) -> some View {
        LabeledContent {
            Slider(value: Binding(get: { reader.settings[keyPath: key] },
                                  set: { reader.settings[keyPath: key] = ($0 * 100).rounded() / 100 }),
                   in: range, step: step)
                .frame(maxWidth: 220)
        } label: {
            Label(title, systemImage: icon)
        }
    }
}
private extension Color {
    /// A colour from "#RRGGBB".
    init(hex: String) {
        let value = UInt32(hex.dropFirst(), radix: 16) ?? 0
        self.init(red: Double((value >> 16) & 0xFF) / 255, green: Double((value >> 8) & 0xFF) / 255, blue: Double(value & 0xFF) / 255)
    }
}
#endif
