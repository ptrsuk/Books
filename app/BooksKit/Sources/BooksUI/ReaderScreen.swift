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
    /// The page under the finger while the slider is moved.
    @State private var slidingTo: Double?
    /// How this book and its audiobook line up, once known.
    @State private var pair: ReadListenPair?
    /// Set when the reader came with "What did I miss?".
    @State private var missed: AppModel.Missed?
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.verticalSizeClass) private var verticalSizeClass

    var body: some View {
        GeometryReader { screen in
            page(safeTop: screen.safeAreaInsets.top)
        }
    }

    /// How far the page moves down to bring its first line out from under the buttons.
    private func drop(_ reader: ReaderModel, safeTop: CGFloat) -> CGFloat {
        guard reader.showControls, !reader.isPDF else { return 0 }
        return max(0, safeTop + 44 + 12 - ReaderModel.textTop(compact: verticalSizeClass == .compact))
    }

    private func page(safeTop: CGFloat) -> some View {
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
                            // Pages that were opened anew take the place of the old.
                            .id(ObjectIdentifier(host))
                            // Moved before it is let out of the safe area: the other way round,
                            // a page that has moved no longer reaches the top, and drops by that too.
                            .offset(y: drop(reader, safeTop: safeTop))
                            .animation(.easeInOut(duration: 0.2), value: reader.showControls)
                            .ignoresSafeArea()
                            .overlay(alignment: .topTrailing) {
                                if reader.bookmarkHere != nil {
                                    FoldedCorner().ignoresSafeArea().transition(.scale(scale: 0.2, anchor: .topTrailing).combined(with: .opacity))
                                }
                            }
                            .animation(.snappy(duration: 0.25), value: reader.bookmarkHere != nil)
                    }
                    controls(reader)
                }
            }
        }
        .overlay(alignment: .bottom) {
            VStack(spacing: 10) {
                NoticeBar()
                if let reader { UndoRemovedBar(reader: reader) }
                if let missed, let reader {
                    MissedBar(missed: missed) {
                        reader.saveNow()
                        model.focus(window)
                        model.keepListening(missed, from: reading)
                    } dismiss: {
                        self.missed = nil
                        reader.missed = []
                    }
                } else if let pair, pair.isExact, let reader, reader.state == .ready {
                    VoiceBar(reader: reader, pair: pair)
                } else if let reader, reader.state == .ready, let aloud = reader.aloud, aloud.status != .off {
                    ReadAloudBar(reader: reader, aloud: aloud)
                }
            }
            .padding(.bottom, reader?.showControls == true ? 205 : 70)
            .animation(.easeInOut(duration: 0.2), value: model.notice)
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
            created.map = pair?.map
            reader = created
            if let asked = model.startMissed.removeValue(forKey: editionID) {
                missed = asked
                created.missed = asked.passages
            }
            await created.open(savedProgress: model.progress(reading.edition), at: model.takeStartPlace(editionID: editionID))
            if let mark = model.takePendingMark(editionID: editionID) { created.go(to: mark) }
        }
        .onChange(of: colorScheme) { _, scheme in reader?.systemIsDark = scheme == .dark }
        .task {
            pair = await model.pair(for: reading.edition)
            reader?.map = pair?.map
        }
        .task {
            guard reading.edition.kind == .pdf else { return }
            let scan = await model.scanText(for: reading.edition)
            // The book may still be opening.
            while reader == nil, !Task.isCancelled { try? await Task.sleep(for: .milliseconds(100)) }
            reader?.scan = scan
        }
        .onChange(of: scenePhase) { _, phase in if phase != .active { reader?.putDown() } }
        .onAppear { window.readerIsUp = true }
        .onDisappear {
            reader?.saveNow()
            reader?.close()
            model.flush() // closes the reading session and sends it
        }
        .sheet(isPresented: $showContents) {
            if let reader { ContentsList(reader: reader, edition: reading.edition).environment(model) }
        }
        .sheet(isPresented: $showSearch) {
            if let reader { SearchList(reader: reader) }
        }
        .sheet(item: editingBinding) { row in
            if let reader {
                AnnotationEditor(reader: reader, row: row, work: reading.work)
                    .presentationDetents([.medium, .large])
            }
        }
        .sheet(item: footnoteBinding) { note in
            FootnoteView(note: note) { reader?.goToFootnote() }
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

    private var footnoteBinding: Binding<ReaderModel.Footnote?> {
        Binding(get: { reader?.footnote }, set: { reader?.footnote = $0 })
    }

    private var editingBinding: Binding<AnnotationRow?> {
        Binding(get: { reader?.editing }, set: { reader?.editing = $0 })
    }

    private func close() {
        reader?.saveNow()
        window.reading = nil
    }

    /// To the audiobook, at the first sentence of this page.
    private func listen(_ reader: ReaderModel) {
        guard model.counterpart(of: reading.edition) != nil else { return }
        let place = reader.place
        guard place != nil || reader.isPDF else { return }
        let until = reader.placeUntil
        let percent = reader.percent
        reader.saveNow()
        model.focus(window)
        model.switchToListening(from: reading, href: place?.href, progression: place?.progression ?? 0, until: until, percent: percent)
    }

    /// The audiobook over the open book, from this page; the pages turn with the voice.
    private func readAlong(_ reader: ReaderModel) {
        if model.isReadingAlong { return model.player.pause() }
        guard let place = reader.place else { return }
        missed = nil
        reader.missed = []
        model.focus(window)
        model.readAlong(from: reading, href: place.href, progression: place.progression, until: reader.placeUntil)
        reader.userTouchedControls = true
        reader.showControls = false
    }

    /// Where in the book this is, a slider over its pages, and the way to the audiobook.
    private func bottomPanel(_ reader: ReaderModel) -> some View {
        let count = Double(reader.pageCount ?? 100)
        let here = slidingTo ?? (reader.pageCount == nil ? reader.percent * 100 : Double(reader.page ?? 1))
        return VStack(spacing: 8) {
            VStack(spacing: 2) {
                Text(reader.chapterNow ?? reading.work.title).font(.subheadline.weight(.semibold)).lineLimit(1)
                if let left = reader.timeLeftInChapter {
                    Text(left).font(.caption).monospacedDigit().foregroundStyle(.secondary).lineLimit(1)
                }
            }
            Slider(value: Binding(get: { min(max(here, 1), max(count, 2)) }, set: { slidingTo = $0 }), in: 1...max(count, 2)) { editing in
                reader.userTouchedControls = true
                guard !editing, let target = slidingTo else { return }
                if reader.pageCount == nil { reader.goToFraction(target / 100) } else { reader.goToPage(Int(target.rounded())) }
                slidingTo = nil
            }
            .accessibilityLabel("Place in the book")
            .accessibilityValue(placeLine(reader, page: Int(here.rounded())))
            HStack {
                Text(placeLine(reader, page: Int(here.rounded())))
                Spacer()
                if let slidingTo {
                    Text("\(Int((slidingTo / count * 100).rounded()))%")
                } else if let left = reader.timeLeftInBook {
                    Text(left)
                } else if let left = reader.pagesLeftInChapter {
                    Text(left == 0 ? "Last page of chapter" : left == 1 ? "1 page left in chapter" : "\(left) pages left in chapter")
                } else {
                    Text("\(Int((reader.percent * 100).rounded()))%")
                }
            }
            .font(.caption).monospacedDigit().foregroundStyle(.secondary).lineLimit(1).minimumScaleFactor(0.8)
            if canBeReadOut(reader) {
                Button {
                    // One voice at a time.
                    model.player.close()
                    reader.readAloud(title: reading.work.title, language: reading.work.language)
                } label: {
                    let isOn = reader.aloud.map { $0.status != .off } ?? false
                    Label(isOn ? "Stop reading aloud" : "Read aloud", systemImage: isOn ? "speaker.wave.2.fill" : "speaker.wave.2")
                }
                .buttonStyle(.glass)
            }
            if model.counterpart(of: reading.edition) != nil {
                HStack(spacing: 10) {
                    ModeSwitch(mode: .read, isBusy: model.isSwitching) { listen(reader) }
                    if pair?.isExact == true {
                        Button { readAlong(reader) } label: {
                            Image(systemName: model.isReadingAlong ? "speaker.wave.2.fill" : "speaker.wave.2").frame(width: 24, height: 24)
                        }
                        .buttonStyle(.glass)
                        .buttonBorderShape(.circle)
                        .disabled(model.isSwitching)
                        .accessibilityLabel(model.isReadingAlong ? "Stop reading aloud" : "Read aloud from this page")
                    }
                }
            }
        }
        .padding(.horizontal, 20)
        .padding(.vertical, 14)
        .frame(maxWidth: 560)
        // A page of text shows through plain glass and tangles with the small print here.
        .background(Color(.systemBackground).opacity(0.85), in: .rect(cornerRadius: 28, style: .continuous))
        .glassEffect(.regular, in: .rect(cornerRadius: 28, style: .continuous))
        .padding(.horizontal, 12)
        .padding(.bottom, 4)
    }

    /// By the device's own voice, where there is no audiobook that tells the same book.
    private func canBeReadOut(_ reader: ReaderModel) -> Bool {
        (model.counterpart(of: reading.edition) == nil || model.isDifferentVersion(reading.edition)) && reader.canSpeak
    }

    private func placeLine(_ reader: ReaderModel, page: Int) -> String {
        reader.pageCount.map { "Page \(page) of \($0)" } ?? "\(page)%"
    }

    @ViewBuilder
    private func controls(_ reader: ReaderModel) -> some View {
        VStack {
            if reader.showControls {
                // A PDF has the most buttons, more than fit across a phone at the usual distance.
                let tight = reader.isPDF && horizontalSizeClass == .compact
                HStack(spacing: tight ? 2 : 12) {
                    Button(action: close) { Image(systemName: "chevron.down").frame(width: 28, height: 28) }
                        .accessibilityLabel("Close book")
                    Spacer(minLength: 0)
                    // Makes room for the eraser.
                    if !(tight && reader.isDrawing) {
                        Button { showSearch = true } label: { Image(systemName: "magnifyingglass").frame(width: 28, height: 28) }
                            .accessibilityLabel("Search in this book")
                    }
                    Button { reader.toggleBookmark() } label: {
                        Image(systemName: reader.bookmarkHere == nil ? "bookmark" : "bookmark.fill").frame(width: 28, height: 28)
                    }
                    .accessibilityLabel(reader.bookmarkHere == nil ? "Bookmark this page" : "Remove bookmark")
                    Button { showContents = true } label: { Image(systemName: "list.bullet").frame(width: 28, height: 28) }
                        .accessibilityLabel("Contents, bookmarks and highlights")
                    if reader.isPDF {
                        PDFLayoutMenu(reader: reader)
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
                .padding(.horizontal, tight ? 10 : 16)
                .transition(.move(edge: .top).combined(with: .opacity))
            }
            Spacer()
            if reader.showControls {
                bottomPanel(reader)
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
                Button("Listen from here") { listen(reader) }.keyboardShortcut("l", modifiers: .command)
                Button("Read aloud") { if pair?.isExact == true { readAlong(reader) } }.keyboardShortcut("l", modifiers: [.command, .shift])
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

/// The audiobook playing over the open book: its controls, and the way back to the page it is on.
private struct VoiceBar: View {
    @Environment(AppModel.self) private var model
    let reader: ReaderModel
    let pair: ReadListenPair
    /// Up once it has played over this book, until it is put away.
    @State private var isUp = false

    var body: some View {
        let player = model.player
        let mine = player.book?.edition.id == pair.audioID
        Group {
            if isUp, mine {
                HStack(spacing: 14) {
                    Button { player.skip(seconds: -AudioPlayer.skipBackSeconds) } label: { Image(systemName: "gobackward.15") }
                        .accessibilityLabel("Back 15 seconds")
                    Button { player.togglePlay() } label: {
                        Image(systemName: player.isPlaying || player.isWaiting ? "pause.fill" : "play.fill").frame(width: 24, height: 24)
                    }
                    .accessibilityLabel(player.isPlaying ? "Pause the audiobook" : "Play the audiobook")
                    if player.isPlaying, !reader.following {
                        Button("Back to the voice") { reader.returnToVoice() }.font(.subheadline.weight(.semibold))
                    } else {
                        Text(player.positionMs.clockText).font(.subheadline).monospacedDigit().foregroundStyle(.secondary)
                    }
                    Button {
                        player.pause()
                        isUp = false
                        reader.follow(nil, at: 0, playing: false)
                    } label: { Image(systemName: "xmark").font(.subheadline.weight(.semibold)) }
                        .accessibilityLabel("Stop reading aloud")
                }
                .font(.title3)
                .buttonStyle(.plain)
                .padding(.horizontal, 20).padding(.vertical, 12)
                .background(Color(.systemBackground).opacity(0.7), in: .capsule)
                .glassEffect(.regular, in: .capsule)
                .accessibilityElement(children: .contain)
                .accessibilityLabel("Audiobook")
            }
        }
        .onChange(of: mine && player.isPlaying, initial: true) { _, playing in if playing { isUp = true } }
        .onChange(of: player.positionMs, initial: true) { _, ms in tell(ms, mine) }
        .onChange(of: isUp) { _, _ in tell(player.positionMs, mine) }
        .task(id: [isUp, mine, player.isPlaying, reader.settings.marksWords]) { await markWords(mine) }
    }

    /// A word lasts a fraction of a second, so it is looked for more often than the place moves.
    private func markWords(_ mine: Bool) async {
        guard isUp, mine, reader.settings.marksWords, !reader.isPDF, let map = pair.map, map.words != nil else { return reader.mark(nil) }
        var last: SpokenWord?
        repeat {
            let word = map.word(at: model.player.exactPositionMs)
            if word != last {
                last = word
                reader.mark(word)
            }
            try? await Task.sleep(for: .milliseconds(80))
        } while !Task.isCancelled && model.player.isPlaying
    }

    private func tell(_ ms: Int64, _ mine: Bool) {
        reader.follow(isUp && mine ? pair.map?.sentence(at: ms) : nil, at: ms, playing: isUp && mine)
    }
}

/// "What did I miss?": says what is marked, and leads back to listening.
private struct MissedBar: View {
    let missed: AppModel.Missed
    let goOn: () -> Void
    let dismiss: () -> Void

    var body: some View {
        HStack(spacing: 12) {
            Text(missed.minutes == 1 ? "The last minute is marked" : "The last \(missed.minutes) minutes are marked")
                .font(.subheadline).lineLimit(2).minimumScaleFactor(0.85)
            Button("Keep listening", action: goOn).buttonStyle(.glassProminent).font(.subheadline.weight(.semibold)).lineLimit(1).fixedSize()
            Button(action: dismiss) { Image(systemName: "xmark").font(.subheadline.weight(.semibold)) }
                .buttonStyle(.plain)
                .accessibilityLabel("Put the marking away")
        }
        .padding(.leading, 20).padding(.trailing, 16).padding(.vertical, 8)
        .background(Color(.systemBackground).opacity(0.7), in: .capsule)
        .glassEffect(.regular, in: .capsule)
        .padding(.horizontal, 12)
    }
}

extension AnnotationRow: Identifiable {}

/// How a PDF is laid out: a page at a time or one long strip, one page wide or two.
private struct PDFLayoutMenu: View {
    @Bindable var reader: ReaderModel

    var body: some View {
        Menu {
            Picker("Turn pages", selection: $reader.movement) {
                Label("Swipe sideways", systemImage: PageMovement.sideways.symbol).tag(PageMovement.sideways)
                Label("Swipe down", systemImage: PageMovement.down.symbol).tag(PageMovement.down)
                Label("Scroll", systemImage: PageMovement.scroll.symbol).tag(PageMovement.scroll)
            }
            Toggle("Two pages side by side", systemImage: "rectangle.split.2x1", isOn: $reader.pdfSpread)
            if reader.pdfPaged { Toggle("Slide between pages", isOn: $reader.settings.animatePageTurns) }
            Toggle("Trim empty edges", systemImage: "crop", isOn: $reader.settings.trimsPDF)
            Picker("Warm pages", systemImage: "sun.horizon", selection: $reader.settings.warmth) {
                ForEach(PageWarmth.allCases, id: \.self) { Text($0.label).tag($0) }
            }
            .pickerStyle(.menu)
            if UIDevice.current.userInterfaceIdiom != .mac {
                Toggle("Swipe left edge for brightness", systemImage: "sun.max", isOn: $reader.settings.edgeBrightness)
            }
        } label: {
            Image(systemName: reader.pdfPaged ? "book.pages" : "scroll").frame(width: 28, height: 28)
        }
        .accessibilityLabel("Page layout")
    }
}

/// Contents, bookmarks and highlights: the three ways to find a place.
private struct ContentsList: View {
    enum Pane: String, CaseIterable { case pages = "Pages", contents = "Contents", bookmarks = "Bookmarks", highlights = "Highlights" }
    /// Page thumbnails are for PDFs only.
    private var panes: [Pane] { Pane.allCases.filter { $0 != .pages || reader.isPDF } }

    let reader: ReaderModel
    let edition: Edition
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var pane: Pane
    @State private var heard: [AppModel.TwinMark] = []
    @State private var naming: AnnotationRow?
    @State private var newName = ""

    init(reader: ReaderModel, edition: Edition) {
        self.reader = reader
        self.edition = edition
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
            ContentUnavailableView("No contents", systemImage: "list.bullet", description: Text("This book has no table of contents, and no headings to make one from."))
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
        Group {
            if reader.bookmarks.isEmpty, heard.isEmpty {
                ContentUnavailableView("No bookmarks", systemImage: "bookmark",
                                       description: Text("Tap the bookmark button on a page to keep its place."))
            } else {
                List {
                    ForEach(reader.bookmarks) { row in
                        Button {
                            reader.go(to: row)
                            dismiss()
                        } label: {
                            BookmarkRow(row: row, place: reader.pageNumber(of: row).map { "Page \($0)" } ?? percentText(row))
                        }
                        .buttonStyle(.plain)
                        .swipeActions {
                            Button("Remove", role: .destructive) { reader.remove(row) }
                            Button("Name") { name(row) }
                        }
                        .contextMenu {
                            Button("Name", systemImage: "pencil") { name(row) }
                            Button("Remove", systemImage: "trash", role: .destructive) { reader.remove(row) }
                        }
                    }
                    if !heard.isEmpty {
                        Section("Kept while listening") {
                            ForEach(heard) { mark in
                                Button {
                                    if let place = mark.place, let href = place.href { reader.land(href: href, offset: place.offset ?? 0) }
                                    dismiss()
                                } label: {
                                    BookmarkRow(row: mark.row, place: mark.row.audioMs?.clockText ?? "", icon: "headphones")
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }
                }
            }
        }
        .task { heard = await model.twinMarks(for: edition) }
        .alert("Name this bookmark", isPresented: Binding(get: { naming != nil }, set: { if !$0 { naming = nil } })) {
            TextField("Name", text: $newName)
            Button("Save") { if let naming { reader.rename(naming, to: newName) } }
            Button("Cancel", role: .cancel) {}
        }
    }

    private func name(_ row: AnnotationRow) {
        newName = row.noteText ?? ""
        naming = row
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

/// A bookmark in a list: its name or first words, its chapter, and where it is.
struct BookmarkRow: View {
    let row: AnnotationRow
    let place: String
    var icon = "bookmark.fill"

    var body: some View {
        // The words on the page say more than the chapter does; a name says more than either.
        let lines = [row.noteText, row.quote, row.chapterTitle].compactMap { $0 }.filter { !$0.isEmpty }
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Image(systemName: icon).foregroundStyle(FoldedCorner.marigold)
            VStack(alignment: .leading, spacing: 3) {
                Text(lines.first ?? (place.isEmpty ? "Bookmark" : place)).font(.callout.weight(.medium)).lineLimit(2)
                if lines.count > 1 { Text(lines.dropFirst().joined(separator: " · ")).font(.caption).foregroundStyle(.secondary).lineLimit(2) }
            }
            Spacer(minLength: 8)
            if !lines.isEmpty { Text(place).font(.caption).foregroundStyle(.secondary).monospacedDigit() }
        }
        .contentShape(Rectangle())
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
    let work: Work
    @Environment(\.dismiss) private var dismiss
    @State private var color: HighlightColor
    @State private var note: String
    @State private var card: QuoteCard.Quote?

    init(reader: ReaderModel, row: AnnotationRow, work: Work) {
        self.work = work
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
                if let quote = row.quote {
                    Section {
                        Button("Make a quote card", systemImage: "quote.opening") {
                            card = .init(text: quote, title: work.title, author: work.authorLine)
                        }
                    }
                }
                Section {
                    Button("Remove highlight", role: .destructive) {
                        reader.remove(row)
                        dismiss()
                    }
                }
            }
            .navigationTitle("Highlight")
            .sheet(item: $card) { QuoteCardSheet(quote: $0) }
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
                    Picker("Turn pages", selection: $reader.movement) {
                        ForEach(PageMovement.allCases, id: \.self) { Text($0.label).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    if !reader.settings.scroll {
                        Picker("Columns", selection: $reader.settings.columns) {
                            ForEach(ReaderSettings.Columns.allCases, id: \.self) { Text($0.label).tag($0) }
                        }
                        Toggle("Slide between pages", isOn: $reader.settings.animatePageTurns)
                    }
                    slider("Boldness", "bold", \.fontWeight, ReaderSettings.fontWeightRange)
                }
                PageLightSection(reader: reader)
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
