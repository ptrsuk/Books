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
    @AppStorage(LookSetting.key) private var fromTheBook = true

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
    /// Who is who, and what happened so far.
    @State private var companion: Companion?
    @State private var about: CompanionView?
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.verticalSizeClass) private var verticalSizeClass

    /// The contents stay open beside the page, where there is room for both.
    @AppStorage("reader.contentsBeside") private var contentsBeside = false
    /// So do the people and the story, on its other side.
    @AppStorage("reader.aboutBeside") private var aboutBeside = false
    /// What that side was last asked to show, and how often it was asked.
    @State private var side = CompanionView.book()
    @State private var sideRound = 0
    /// There is room beside the page, and for a panel on either side.
    @State private var hasRoom = false
    @State private var hasRoomForBoth = false
    private var aboutShown: Bool { hasRoom && aboutBeside && (hasRoomForBoth || !contentsBeside) && companion?.isUseful == true && reader?.state == .ready }
    private static let besideWidth: CGFloat = 320

    var body: some View {
        GeometryReader { screen in
            let room = screen.size.width >= 900
            let beside = room && contentsBeside
            let about = room && aboutShown
            HStack(spacing: 0) {
                if beside, let reader, reader.state == .ready {
                    ContentsList(reader: reader, edition: reading.edition, work: reading.work) { contentsBeside = false }
                        .environment(model)
                        .frame(width: Self.besideWidth)
                    Divider().ignoresSafeArea()
                }
                page(safeTop: screen.safeAreaInsets.top) {
                    guard room else { return showContents = true }
                    contentsBeside.toggle()
                    if contentsBeside, !hasRoomForBoth { aboutBeside = false }
                }
                if about, let reader, let companion {
                    Divider().ignoresSafeArea()
                    aboutPanel(reader, companion).frame(width: Self.besideWidth)
                }
            }
            .onChange(of: screen.size.width, initial: true) { _, width in
                hasRoom = width >= 900
                hasRoomForBoth = width >= 1240
            }
            .task(id: beside || about ? [Double(screen.size.width), beside ? 1 : 0, about ? 1 : 0] : []) {
                // The page has a new width once this has been laid out.
                defer { wasBeside = beside || about }
                guard beside || about || wasBeside else { return }
                try? await Task.sleep(for: .milliseconds(350))
                if !Task.isCancelled { reader?.resized() }
            }
        }
    }
    @State private var wasBeside = false

    /// Who and what the page tells of, going along with it as the pages turn.
    @ViewBuilder private func aboutPanel(_ reader: ReaderModel, _ companion: Companion) -> some View {
        if let here = reader.soFar ?? lastSoFar {
            if case .book(let tab, let person, let ask) = side {
                CompanionSheet(companion: companion, here: here, links: placeLinks, tab: tab, person: person, ask: ask) { aboutBeside = false }
                    .environment(model)
                    .id(sideRound)
                    .onChange(of: reader.soFar, initial: true) { _, now in if let now { lastSoFar = now } }
            }
        } else {
            SwiftUI.Color.clear
        }
    }
    /// Between two chapters the page is not known for a moment; the panel does not blink then.
    @State private var lastSoFar: ReadSoFar?

    private func openAbout(_ view: CompanionView) {
        guard hasRoom, companion?.isUseful == true else { return about = view }
        side = view
        sideRound += 1
        aboutBeside = true
        if !hasRoomForBoth { contentsBeside = false }
    }

    /// How far the page moves down to bring its first line out from under the buttons.
    private func drop(_ reader: ReaderModel, safeTop: CGFloat) -> CGFloat {
        guard reader.showControls, !reader.isPDF else { return 0 }
        return max(0, safeTop + 44 + 12 - ReaderModel.textTop(compact: verticalSizeClass == .compact))
    }

    /// The page with all that can come up over it.
    private func page(safeTop: CGFloat, openContents: @escaping () -> Void) -> some View {
        withCompanion(bookPage(safeTop: safeTop, openContents: openContents))
        .sheet(isPresented: $showContents) {
            if let reader { ContentsList(reader: reader, edition: reading.edition, work: reading.work, close: nil).bookSheet(reading.work).environment(model) }
        }
        .sheet(isPresented: $showSearch) {
            if let reader { SearchList(reader: reader).environment(model) }
        }
        .sheet(item: editingBinding) { row in
            if let reader {
                AnnotationEditor(reader: reader, row: row, work: reading.work)
                    .environment(model)
                    .presentationDetents([.medium, .large])
            }
        }
        .sheet(item: footnoteBinding) { note in
            FootnoteView(note: note) { reader?.goToFootnote() }.environment(model)
        }
        .fullScreenCover(isPresented: Binding(get: { reader?.speedReading != nil }, set: { if !$0 { reader?.endSpeedReading() } })) {
            if let reader, let speed = reader.speedReading { SpeedReaderView(reader: reader, speed: speed) { reader.endSpeedReading() }.environment(model) }
        }
        .onChange(of: reader?.speedAsked) { _, asked in
            guard asked == true else { return }
            reader?.speedAsked = false
            speedRead()
        }
        .sheet(isPresented: $showSettings, onDismiss: {
            guard reader?.speedWaits == true else { return }
            reader?.speedWaits = false
            speedRead()
        }) {
            if let reader {
                ReaderSettingsView(reader: reader)
                    .environment(model)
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

    private func withCompanion(_ page: some View) -> some View {
        page
        .task(id: [companion != nil, model.ai.on]) {
            await companion?.follow()
        }
        .onChange(of: companion?.isUseful, initial: true) { _, useful in reader?.canAskNames = useful == true }
        .onChange(of: companion?.notes, initial: true) { _, notes in reader?.notes = notes }
        .onChange(of: ReadingAids.shared.names) { reader?.paintNamesSoon() }
        .onChange(of: reader?.askedAbout) { _, asked in
            guard let asked else { return }
            reader?.askedAbout = nil
            // With the panel beside the page, that is where it is told.
            if aboutShown, case .who(_, let person?) = asked { openAbout(.book(person: person)) } else { about = asked }
        }
        .companionSheet($about, companion: companion, here: { reader?.soFar }, links: placeLinks)
    }

    private func bookPage(safeTop: CGFloat, openContents: @escaping () -> Void) -> some View {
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
                    if ReadingAids.shared.ruler { RulerView(reader: reader, compact: verticalSizeClass == .compact) }
                    if !reader.showControls, !reader.isPDF, reader.movement != .scroll {
                        PageLinesView(reader: reader, title: reading.work.title, compact: verticalSizeClass == .compact)
                            .transition(.opacity)
                    }
                    controls(reader, openContents: openContents)
                }
            }
        }
        .overlay(alignment: .bottom) {
            VStack(spacing: 10) {
                NoticeBar()
                if let reader { UndoRemovedBar(reader: reader) }
                if let reader, reader.state == .ready { WayBackButton(reader: reader, work: reading.work) }
                // First of all: while pages turn by themselves there must be a way to stop them.
                if let reader, let hands = reader.handsFree {
                    HandsFreeBar(reader: reader, hands: hands, waiting: isCovered)
                } else if let missed, let reader {
                    MissedBar(missed: missed) {
                        reader.saveNow()
                        model.focus(window)
                        model.keepListening(missed, from: reading)
                    } dismiss: {
                        self.missed = nil
                        reader.missed = []
                    }
                } else if let companion, let days = companion.away, companion.canAsk, let reader, reader.soFar != nil {
                    RecapBar(title: reading.work.title, days: days) {
                        companion.away = nil
                        openAbout(.book(tab: .story, ask: .recap))
                    } dismiss: {
                        companion.away = nil
                    }
                } else if let pair, pair.isExact, let reader, reader.state == .ready {
                    VoiceBar(reader: reader, pair: pair)
                } else if let reader, reader.state == .ready, let aloud = reader.aloud, aloud.status != .off {
                    ReadAloudBar(reader: reader, aloud: aloud)
                }
            }
            .padding(.bottom, reader?.showControls == true ? 205 : 70)
            .animation(.easeInOut(duration: 0.2), value: model.notice)
            .animation(.easeInOut(duration: 0.25), value: reader?.wayBack)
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
            created.pageRead = { [weak model] chars, ms in model?.pageRead(chars: chars, ms: ms) }
            await colours(for: created)
            companion = Companion(edition: reading.edition, work: reading.work, model: model)
            created.map = pair?.map
            reader = created
            if let asked = model.startMissed.removeValue(forKey: editionID) {
                missed = asked
                created.missed = asked.passages
            }
            await created.open(savedProgress: model.progress(reading.edition), at: model.takeStartPlace(editionID: editionID))
            if let mark = model.takePendingMark(editionID: editionID) { created.go(to: mark) }
            if let found = model.takePendingFind(editionID: editionID) {
                await created.show(found, wasRead: model.progress(reading.edition) != nil)
            }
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

    private var placeLinks: PlaceLinks {
        PlaceLinks { spot in
            reader?.pageNumber(of: spot).map { "Page \($0)" }
        } go: { spot in
            reader?.visit(spot)
            reader?.userTouchedControls = true
            reader?.showControls = false
        }
    }

    /// Something stands over the page.
    private var isCovered: Bool {
        showContents || showSettings || showSearch || about != nil || reader?.editing != nil || reader?.footnote != nil || reader?.speedReading != nil
    }

    private func speedRead() {
        if model.isReadingAlong { model.player.pause() }
        let edition = reading.edition.id
        reader?.startSpeedReading { [weak model] in model?.noteActivity(editionID: edition, kind: "read") }
    }

    /// The names of the chapters take a colour from the cover, which has mostly been
    /// looked at before. If it still has to be fetched, the book does not wait long for it.
    private func colours(for reader: ReaderModel) async {
        let work = reading.work
        // Looked at from outside: a cover on its way from the server is waited for to the end,
        // cancelled or not, and the book would stay shut for as long as the server is out of reach.
        final class Looking { var isOver = false }
        let looking = Looking()
        Task {
            await model.learnColours(of: work)
            looking.isOver = true
        }
        for _ in 0..<35 where !looking.isOver { try? await Task.sleep(for: .milliseconds(20)) }
        reader.cover = model.colours(of: work)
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
        reader.stopHandsFree()
        model.focus(window)
        model.readAlong(from: reading, href: place.href, progression: place.progression, until: reader.placeUntil)
        reader.userTouchedControls = true
        reader.showControls = false
    }

    /// Where in the book this is, a slider over its pages, and the way to the audiobook.
    private func bottomPanel(_ reader: ReaderModel) -> some View {
        let count = Double(reader.pageCount ?? 100)
        let here = slidingTo ?? (reader.pageCount == nil ? reader.percent * 100 : Double(reader.page ?? 1))
        let listens = model.counterpart(of: reading.edition) != nil && !canBeReadOut(reader)
        return VStack(spacing: 6) {
            HStack(spacing: 14) {
                if listens || canBeReadOut(reader) {
                    listenButton(reader, listens: listens)
                }
                if listens, pair?.isExact == true {
                    Button { readAlong(reader) } label: {
                        Image(systemName: model.isReadingAlong ? "speaker.wave.2.fill" : "speaker.wave.2").font(.system(size: 18, weight: .medium))
                            .frame(width: 40, height: 44).contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .disabled(model.isSwitching)
                    .accessibilityLabel(model.isReadingAlong ? "Stop reading aloud" : "Read aloud from this page")
                }
                Spacer(minLength: 8)
                // One thing and no more: how long is left. While the slider moves, where it is.
                Text(slidingTo != nil ? placeLine(reader, page: Int(here.rounded())) : whatIsLeft(reader))
                    .font(.subheadline).monospacedDigit().opacity(0.88).lineLimit(1).minimumScaleFactor(0.8)
                    .layoutPriority(1)
            }
            .frame(minHeight: 44)
            Slider(value: Binding(get: { min(max(here, 1), max(count, 2)) }, set: { slidingTo = $0 }), in: 1...max(count, 2)) { editing in
                reader.userTouchedControls = true
                guard !editing, let target = slidingTo else { return }
                if reader.pageCount == nil { reader.goToFraction(target / 100) } else { reader.goToPage(Int(target.rounded())) }
                slidingTo = nil
            }
            .controlSize(.mini)
            .accessibilityLabel("Place in the book")
            .accessibilityValue(placeLine(reader, page: Int(here.rounded())))
        }
        .padding(.horizontal, 16)
        .padding(.top, 12).padding(.bottom, 8)
        .frame(maxWidth: 640)
        // A page of text shows through plain glass and tangles with the small print here.
        .background(barColour, in: .rect(cornerRadius: 20, style: .continuous))
        .glassEffect(.regular, in: .rect(cornerRadius: 20, style: .continuous))
        .bookTone(reading.work)
        .padding(.horizontal, 12)
        .padding(.bottom, 4)
    }

    /// The one round button: the audiobook from this page, or a voice where there is none.
    private func listenButton(_ reader: ReaderModel, listens: Bool) -> some View {
        let isOn = !listens && (reader.aloud.map { $0.status != .off } ?? false)
        return Button {
            if listens { return listen(reader) }
            // One voice at a time.
            model.player.close()
            reader.readAloud(title: reading.work.title, language: reading.work.language)
        } label: {
            HStack(spacing: 14) {
                Group {
                    if model.isSwitching { ProgressView().controlSize(.small) } else { Image(systemName: isOn ? "stop.fill" : "play.fill").font(.system(size: 17)) }
                }
                .frame(width: 44, height: 44)
                .modifier(OnAccent())
                .background(Color.accentColor, in: Circle())
                // On a phone there may be no room for all of it.
                ViewThatFits(in: .horizontal) {
                    Text(isOn ? "Stop listening" : "Listen from this page")
                    Text(isOn ? "Stop" : "Listen")
                }
                .font(.plain(16, "SemiBold", relativeTo: .callout)).lineLimit(1)
            }
            .contentShape(.rect)
        }
        .accessibilityLabel(isOn ? "Stop listening" : "Listen from this page")
        .buttonStyle(.plain)
        .disabled(model.isSwitching)
    }

    private func whatIsLeft(_ reader: ReaderModel) -> String {
        if let left = reader.timeLeftInChapter ?? reader.timeLeftInBook { return left }
        if let left = reader.pagesLeftInChapter { return left == 0 ? "Last page of chapter" : left == 1 ? "1 page left in chapter" : "\(left) pages left in chapter" }
        return "\(Int((reader.percent * 100).rounded()))%"
    }

    private var barColour: Color { fromTheBook ? Color(hex: model.colours(of: reading.work).ground).opacity(0.93) : Color(.systemBackground).opacity(0.85) }

    /// By the device's own voice, where there is no audiobook that tells the same book.
    private func canBeReadOut(_ reader: ReaderModel) -> Bool {
        (model.counterpart(of: reading.edition) == nil || model.isDifferentVersion(reading.edition)) && reader.canSpeak
    }

    private func placeLine(_ reader: ReaderModel, page: Int) -> String {
        reader.pageCount.map { "Page \(page) of \($0)" } ?? "\(page)%"
    }

    @ViewBuilder
    private func controls(_ reader: ReaderModel, openContents: @escaping () -> Void) -> some View {
        VStack {
            if reader.showControls {
                // A PDF has the most buttons, more than fit across a phone at the usual distance.
                let tight = (reader.isPDF || companion?.isUseful == true) && horizontalSizeClass == .compact
                HStack(spacing: tight ? 2 : 12) {
                    Button(action: close) { Image(systemName: "chevron.left").frame(width: 40, height: 44).contentShape(.rect) }
                        .accessibilityLabel("Close book")
                    // On the page itself, as in a printed book: the name in the middle, the signs beside it.
                    Text(horizontalSizeClass == .compact ? "" : reading.work.title)
                        .font(.plain(16, "SemiBold", relativeTo: .callout)).lineLimit(1)
                        .frame(maxWidth: .infinity)
                        .accessibilityHidden(horizontalSizeClass == .compact)
                    // Makes room for the eraser.
                    if !(tight && reader.isDrawing) {
                        Button { showSearch = true } label: { Image(systemName: "magnifyingglass").frame(width: tight ? 36 : 40, height: 44).contentShape(.rect) }
                            .accessibilityLabel("Search in this book")
                    }
                    if companion?.isUseful == true, !(tight && reader.isDrawing) {
                        Button { if aboutShown { aboutBeside = false } else { openAbout(.book()) } } label: { Image(systemName: "person.2").frame(width: tight ? 36 : 40, height: 44).contentShape(.rect) }
                            .accessibilityLabel("People, story and questions")
                    }
                    Button { reader.toggleBookmark() } label: {
                        Image(systemName: reader.bookmarkHere == nil ? "bookmark" : "bookmark.fill").frame(width: tight ? 36 : 40, height: 44).contentShape(.rect)
                    }
                    .accessibilityLabel(reader.bookmarkHere == nil ? "Bookmark this page" : "Remove bookmark")
                    Button(action: openContents) { Image(systemName: "list.bullet").frame(width: tight ? 36 : 40, height: 44).contentShape(.rect) }
                        .accessibilityLabel("Contents, bookmarks and highlights")
                    if reader.isPDF {
                        PDFLayoutMenu(reader: reader)
                        Button { reader.isDrawing.toggle() } label: {
                            Image(systemName: reader.isDrawing ? "pencil.tip.crop.circle.fill" : "pencil.tip.crop.circle")
                                .frame(width: tight ? 36 : 40, height: 44).contentShape(.rect)
                        }
                        .accessibilityLabel(reader.isDrawing ? "Stop drawing" : "Draw on the page")
                        if reader.isDrawing {
                            Button(role: .destructive) { reader.ink?.eraseCurrentPage() } label: {
                                Image(systemName: "eraser").frame(width: tight ? 36 : 40, height: 44).contentShape(.rect)
                            }
                            .accessibilityLabel("Erase this page's drawing")
                        }
                    }
                    if !reader.isPDF {
                        Button { showSettings = true } label: { Image(systemName: "textformat.size").frame(width: tight ? 36 : 40, height: 44).contentShape(.rect) }
                            .accessibilityLabel("Text settings")
                    }
                }
                .font(.system(size: 19, weight: .medium))
                .buttonStyle(.plain)
                .foregroundStyle(SwiftUI.Color(reader.pageInk))
                .tint(SwiftUI.Color(reader.pageInk))
                .padding(.horizontal, tight ? 8 : 20)
                .frame(minHeight: 52)
                .background { SwiftUI.Color(reader.pageBackground).opacity(0.97).ignoresSafeArea(edges: .top) }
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
                Button("Contents", action: openContents).keyboardShortcut("t", modifiers: .command)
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
                .bookFloat()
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
            Button("Keep listening", action: goOn).buttonStyle(.accent).font(.subheadline.weight(.semibold)).lineLimit(1).fixedSize()
            Button(action: dismiss) { Image(systemName: "xmark").font(.subheadline.weight(.semibold)) }
                .buttonStyle(.plain)
                .accessibilityLabel("Put the marking away")
        }
        .padding(.leading, 20).padding(.trailing, 16).padding(.vertical, 8)
        .bookFloat()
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
            if reader.pdfPaged {
                Picker("Page turn", systemImage: "book.pages", selection: $reader.settings.turnStyle) {
                    ForEach(TurnStyle.allCases, id: \.self) { Text($0.label).tag($0) }
                }
                .pickerStyle(.menu)
            }
            Toggle("Trim empty edges", systemImage: "crop", isOn: $reader.settings.trimsPDF)
            Picker("Warm pages", systemImage: "sun.horizon", selection: $reader.settings.warmth) {
                ForEach(PageWarmth.allCases, id: \.self) { Text($0.label).tag($0) }
            }
            .pickerStyle(.menu)
            if UIDevice.current.userInterfaceIdiom != .mac {
                Toggle("Swipe left edge for brightness", systemImage: "sun.max", isOn: $reader.settings.edgeBrightness)
            }
            Section("Reading aids") {
                Toggle("Reading ruler", systemImage: "ruler", isOn: Bindable(ReadingAids.shared).ruler)
                Button(reader.movement == .scroll ? "Scroll by itself" : "Turn pages by itself", systemImage: "hand.raised.slash") { reader.startHandsFree() }
                Button("Speed reading", systemImage: "bolt") { reader.speedAsked = true }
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
    let work: Work
    /// Set where it stands beside the page: puts it away. It stays when a place is gone to.
    let close: (() -> Void)?
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismissSheet
    private func dismiss() { if close == nil { dismissSheet() } }
    @State private var pane: Pane
    @State private var heard: [AppModel.TwinMark] = []
    @State private var naming: AnnotationRow?
    @State private var newName = ""

    init(reader: ReaderModel, edition: Edition, work: Work, close: (() -> Void)?) {
        self.work = work
        self.close = close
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
            .bookPanel(work)
            .navigationBarTitleDisplayMode(.inline)
            .safeAreaInset(edge: .bottom) { UndoRemovedBar(reader: reader).padding(.bottom, 8) }
            .safeAreaInset(edge: .top) {
                PanelTabs(tabs: panes, chosen: $pane, work: work)
            }
            .toolbar {
                if let close {
                    ToolbarItem(placement: .topBarTrailing) { Button("Hide contents", systemImage: "sidebar.left", action: close) }
                } else {
                    ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
                }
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
                            reader.visitPDFPage(index)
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
            let current = reader.currentEntry?.id
            ScrollViewReader { list in
                BookList { ForEach(reader.contents) { entry in
                    let isHere = entry.id == current
                    Button {
                        reader.go(to: entry)
                        dismiss()
                    } label: {
                        HStack(alignment: .firstTextBaseline, spacing: 10) {
                            Text(entry.title)
                                .font(entry.level == 0 ? .body : .callout)
                                .fontWeight(isHere ? .semibold : nil)
                                .foregroundStyle(isHere ? AnyShapeStyle(.tint) : AnyShapeStyle(.primary))
                                .padding(.leading, CGFloat(entry.level) * 16)
                                .frame(maxWidth: .infinity, alignment: .leading)
                            if let page = reader.pageNumber(of: entry) {
                                Text("\(page)").font(.footnote).monospacedDigit().foregroundStyle(.secondary)
                            }
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .id(entry.id)
                    .accessibilityAddTraits(isHere ? .isSelected : [])
                } }
                .onAppear { if let current { list.scrollTo(current, anchor: .center) } }
                .onChange(of: current) { _, now in
                    if close != nil, let now { withAnimation { list.scrollTo(now, anchor: .center) } }
                }
            }
        }
    }

    @ViewBuilder private var bookmarks: some View {
        Group {
            if reader.bookmarks.isEmpty, heard.isEmpty {
                ContentUnavailableView("No bookmarks", systemImage: "bookmark",
                                       description: Text("Tap the bookmark button on a page to keep its place."))
            } else {
                BookList {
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
            BookList {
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
            .bookFloat()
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

#endif
