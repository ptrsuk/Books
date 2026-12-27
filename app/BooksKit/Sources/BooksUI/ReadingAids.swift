#if os(iOS)
import BooksCore
import SwiftUI
import UIKit

/// How the reading aids are set, the same for every book. The same ones as the web reader's.
@MainActor @Observable
final class ReadingAids {
    static let shared = ReadingAids()

    /// A clear band over the page, with the rest dimmed.
    var ruler: Bool { didSet { store.set(ruler, forKey: "aids.ruler") } }
    var rulerHeight: Double { didSet { store.set(rulerHeight, forKey: "aids.rulerHeight") } }
    var rulerDim: Double { didSet { store.set(rulerDim, forKey: "aids.rulerDim") } }
    /// Words a minute, for pages that turn by themselves.
    var pace: Int { didSet { store.set(pace, forKey: "aids.pace") } }
    /// Words a minute, one at a time.
    var speed: Int { didSet { store.set(speed, forKey: "aids.speed") } }

    /// A dotted line under the names of people the book's notes know.
    var names: Bool { didSet { store.set(names, forKey: "aids.names") } }

    @ObservationIgnored private let store = UserDefaults.standard

    private init() {
        let store = UserDefaults.standard
        ruler = store.bool(forKey: "aids.ruler")
        rulerHeight = store.object(forKey: "aids.rulerHeight") as? Double ?? 96
        rulerDim = store.object(forKey: "aids.rulerDim") as? Double ?? 0.45
        names = store.object(forKey: "aids.names") as? Bool ?? true
        pace = store.object(forKey: "aids.pace") as? Int ?? 220
        speed = store.object(forKey: "aids.speed") as? Int ?? 300
    }

    func changePace(_ way: Int) { pace = min(max(pace + way * 20, AidPace.pages.lowerBound), AidPace.pages.upperBound) }
    func changeSpeed(_ way: Int) { speed = min(max(speed + way * 25, AidPace.words.lowerBound), AidPace.words.upperBound) }
}

/// The aids in the sheet of text settings.
struct AidsSection: View {
    let reader: ReaderModel
    @Bindable private var aids = ReadingAids.shared
    @Environment(\.dismiss) private var dismiss

    init(reader: ReaderModel) { self.reader = reader }

    var body: some View {
        if reader.hasNames {
            Section {
                Toggle("Underline people", isOn: $aids.names)
            } footer: {
                Text("Tap a name with a dotted line to see who it is.")
            }
        }
        Section {
            Toggle("Reading ruler", isOn: $aids.ruler)
            if aids.ruler {
                LabeledContent("Height") { Slider(value: $aids.rulerHeight, in: 40...240, step: 4).frame(maxWidth: 220) }
                LabeledContent("Shade") { Slider(value: $aids.rulerDim, in: 0.15...0.85, step: 0.05).frame(maxWidth: 220) }
            }
            Button(reader.movement == .scroll ? "Scroll by itself" : "Turn pages by itself", systemImage: "hand.raised.slash") {
                reader.startHandsFree()
                dismiss()
            }
            if reader.canSpeak {
                Button("Speed reading", systemImage: "bolt") {
                    // A cover cannot come up while this sheet is still there.
                    reader.speedWaits = true
                    dismiss()
                }
            }
        } header: {
            Text("Reading aids")
        } footer: {
            Text("The ruler dims all but a few lines; drag its handle to move it. Speed reading shows one word at a time.")
        }
    }
}

// MARK: The ruler

struct RulerView: View {
    let reader: ReaderModel
    let compact: Bool
    private let aids = ReadingAids.shared
    @State private var top: CGFloat = 0
    @State private var height: CGFloat = 0
    @State private var draggedFrom: CGFloat?
    /// Turned back a page with the keys: the band is wanted at the foot.
    @State private var fromBelow = false

    init(reader: ReaderModel, compact: Bool) {
        self.reader = reader
        self.compact = compact
    }

    private var band: CGFloat { aids.rulerHeight }
    private var least: CGFloat { reader.isPDF ? 0 : max(0, ReaderModel.textTop(compact: compact) - 14) }
    private var most: CGFloat { max(least, height - band - 30) }

    var body: some View {
        GeometryReader { box in
            let at = min(max(top, least), most)
            ZStack(alignment: .topLeading) {
                VStack(spacing: 0) {
                    Color.black.opacity(aids.rulerDim).frame(height: at)
                    Color.clear.frame(height: band)
                    Color.black.opacity(aids.rulerDim)
                }
                .allowsHitTesting(false)
                handle.position(x: box.size.width - 24, y: at + band / 2)
            }
            .onChange(of: box.size.height, initial: true) { _, now in height = now }
        }
        .ignoresSafeArea()
        .onChange(of: reader.pageKey) { _, _ in
            top = fromBelow ? most : least
            fromBelow = false
        }
        .onAppear {
            top = 0
            reader.moveRuler = { step($0) }
        }
        .onDisappear { reader.moveRuler = nil }
    }

    private var handle: some View {
        Image(systemName: "arrow.up.and.down")
            .font(.footnote.weight(.bold))
            .frame(width: 30, height: 38)
            .background(.regularMaterial, in: .capsule)
            .frame(width: 48, height: 56)
            .contentShape(.rect)
            .gesture(
                DragGesture(minimumDistance: 0, coordinateSpace: .global)
                    .onChanged { drag in
                        let from = draggedFrom ?? min(max(top, least), most)
                        draggedFrom = from
                        top = min(max(from + drag.translation.height, least), most)
                    }
                    .onEnded { _ in draggedFrom = nil }
            )
            .accessibilityElement()
            .accessibilityLabel("Reading ruler")
            .accessibilityValue("\(Int(((min(max(top, least), most) - least) / max(1, most - least) * 100).rounded()))%")
            .accessibilityAdjustableAction { direction in step(direction == .increment ? 1 : -1) }
    }

    private func step(_ way: Int) {
        let now = min(max(top, least), most) + CGFloat(way) * band * 0.8
        if now > most + band * 0.3 || now < least - band * 0.3 {
            fromBelow = way < 0
            // A long strip moves on under it, and says of no new page.
            if reader.movement == .scroll {
                top = way > 0 ? least : most
                fromBelow = false
            }
            return reader.turnByKey(way)
        }
        withAnimation(.easeOut(duration: 0.15)) { top = min(max(now, least), most) }
    }
}

// MARK: Hands-free

/// Turns the pages by itself, or scrolls slowly, at a pace the reader sets.
@MainActor @Observable
final class HandsFree {
    private(set) var playing = false
    /// How far through the page's time.
    private(set) var through = 0.0
    /// Something is open over the page.
    @ObservationIgnored var waiting = false

    @ObservationIgnored private weak var reader: ReaderModel?
    @ObservationIgnored private var ticker: Ticker?
    @ObservationIgnored private var part = 0.0
    @ObservationIgnored private var owed = 0.0
    @ObservationIgnored private var rest = 0.0
    @ObservationIgnored private var key = ""
    @ObservationIgnored private var chars: Int?
    /// The page those were counted on, and how long ago.
    @ObservationIgnored private var counted: (page: Int?, ago: Double) = (nil, 0)
    /// How often it was told to turn this page.
    @ObservationIgnored private var turned = 0
    /// The strip of which chapter is scrolled, and how long the next one may still take.
    @ObservationIgnored private var chapter: String?
    @ObservationIgnored private var coming = 0.0

    init(reader: ReaderModel) { self.reader = reader }

    func play() {
        guard !playing else { return }
        playing = true
        turned = 0
        coming = 0
        UIApplication.shared.isIdleTimerDisabled = true
        ticker = Ticker { [weak self] in self?.tick($0) }
    }

    func pause() {
        guard playing else { return }
        playing = false
        UIApplication.shared.isIdleTimerDisabled = false
        ticker?.stop()
        ticker = nil
    }

    private func tick(_ passed: Double) {
        guard let reader else { return pause() }
        guard !waiting, !reader.isLanding, UIApplication.shared.applicationState == .active else { return }
        if key != reader.pageKey {
            key = reader.pageKey
            chars = nil
            part = 0
            turned = 0
        }
        counted.ago += passed
        // Counting a PDF's page takes a moment, so not with every frame; but the words of a scan may come late.
        if chars == nil || !reader.isPDF || counted.page != reader.currentPosition || (chars == ReaderModel.picture && counted.ago > 1) {
            chars = reader.charsOnPage
            counted = (reader.currentPosition, 0)
        }
        guard let chars else { return }
        let whole = AidPace.seconds(for: chars, at: ReadingAids.shared.pace)
        if reader.movement == .scroll { return scroll(reader, passed, whole) }
        part += passed / whole
        if part >= 1 {
            part = 0
            // Still the same page after it was turned twice: there is no other.
            if turned >= 2 || !reader.goOn() { pause() }
            turned += 1
        }
        // Told a few times a second, not with every frame.
        let now = (part * 200).rounded() / 200
        if now != through { through = now }
    }

    private func scroll(_ reader: ReaderModel, _ passed: Double, _ whole: Double) {
        guard let strip = reader.strip, !strip.isTracking, !strip.isDecelerating else { return }
        if chapter != reader.currentHref {
            chapter = reader.currentHref
            (rest, owed, coming) = (0, 0, 0)
        }
        if coming > 0 {
            coming -= passed
            if coming <= 0 { pause() }
            return
        }
        if rest > 0 {
            rest -= passed
            guard rest <= 0 else { return }
            if reader.goOn() { coming = 15 } else { pause() }
            return
        }
        owed += Double(strip.bounds.height) * passed / whole
        let grain = 1 / Double(max(1, strip.traitCollection.displayScale))
        let points = (owed / grain).rounded(.down) * grain
        guard points > 0 else { return }
        owed -= points
        reader.movedByItself()
        let end = strip.contentSize.height + strip.adjustedContentInset.bottom - strip.bounds.height
        if strip.contentOffset.y + points >= end {
            strip.contentOffset.y = max(strip.contentOffset.y, end)
            // At the foot of a chapter there is still a screenful to read.
            rest = whole * 0.8
        } else {
            strip.contentOffset.y += points
        }
    }
}

/// Tells how much time has passed, with every frame.
private final class Ticker: NSObject {
    private var link: CADisplayLink?
    private var last: CFTimeInterval?
    private let tell: @MainActor (Double) -> Void

    @MainActor init(_ tell: @escaping @MainActor (Double) -> Void) {
        self.tell = tell
        super.init()
        let link = CADisplayLink(target: self, selector: #selector(fired))
        link.add(to: .main, forMode: .common)
        self.link = link
    }

    @MainActor @objc private func fired(_ link: CADisplayLink) {
        defer { last = link.timestamp }
        // Held up, or out of sight: that time does not count.
        if let last { tell(min(0.1, max(0, link.timestamp - last))) }
    }

    /// The link keeps its target alive until this is called.
    func stop() {
        link?.invalidate()
        link = nil
    }
}

struct HandsFreeBar: View {
    @Environment(AppModel.self) private var model
    let reader: ReaderModel
    let hands: HandsFree
    let waiting: Bool
    private let aids = ReadingAids.shared
    /// It covers the last lines of the page, so it steps aside once it has been seen,
    /// and is back with the other controls when the page is tapped.
    @State private var aside = false
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
    private var hidden: Bool { aside && hands.playing && !reader.showControls && !voiceOver }

    init(reader: ReaderModel, hands: HandsFree, waiting: Bool) {
        self.reader = reader
        self.hands = hands
        self.waiting = waiting
    }

    var body: some View {
        HStack(spacing: 14) {
            Button { hands.playing ? hands.pause() : hands.play() } label: {
                Image(systemName: hands.playing ? "pause.fill" : "play.fill").frame(width: 24, height: 24)
            }
            .accessibilityLabel(hands.playing ? "Pause" : "Go on")
            Button { aids.changePace(-1) } label: { Image(systemName: "minus").frame(width: 24, height: 24) }
                .disabled(aids.pace <= AidPace.pages.lowerBound)
                .accessibilityLabel("Slower")
            Text("\(aids.pace) \(Text("words/min").font(.caption).foregroundStyle(.secondary))")
                .font(.subheadline.weight(.semibold)).monospacedDigit().lineLimit(1).fixedSize()
            Button { aids.changePace(1) } label: { Image(systemName: "plus").frame(width: 24, height: 24) }
                .disabled(aids.pace >= AidPace.pages.upperBound)
                .accessibilityLabel("Faster")
            Button { reader.stopHandsFree() } label: { Image(systemName: "xmark").font(.subheadline.weight(.semibold)) }
                .accessibilityLabel("Stop hands-free reading")
        }
        .font(.title3)
        .buttonStyle(.plain)
        .padding(.horizontal, 20).padding(.vertical, 12)
        .overlay(alignment: .bottomLeading) {
            if reader.movement != .scroll {
                GeometryReader { box in
                    Capsule().fill(.tint).frame(width: box.size.width * hands.through, height: 3).frame(maxHeight: .infinity, alignment: .bottom)
                }
                .padding(.horizontal, 24)
                .accessibilityHidden(true)
            }
        }
        .background(Color(.systemBackground).opacity(0.7), in: .capsule)
        .glassEffect(.regular, in: .capsule)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Hands-free reading")
        .opacity(hidden ? 0 : 1)
        .allowsHitTesting(!hidden)
        .animation(.easeInOut(duration: 0.3), value: hidden)
        .task(id: "\(aids.pace) \(hands.playing) \(waiting) \(reader.showControls)") {
            aside = false
            try? await Task.sleep(for: .seconds(4))
            if !Task.isCancelled { aside = true }
        }
        .onChange(of: waiting, initial: true) { _, now in hands.waiting = now }
        // One thing at a time turns the pages.
        .onAppear { if model.isReadingAlong { model.player.pause() } }
        .onChange(of: model.isReadingAlong) { _, reading in if reading { reader.stopHandsFree() } }
    }
}

extension ReaderModel {
    func startHandsFree() {
        guard handsFree == nil else { return }
        aloud?.stop()
        userTouchedControls = true
        showControls = false
        let hands = HandsFree(reader: self)
        handsFree = hands
        hands.play()
    }

    func stopHandsFree() {
        handsFree?.pause()
        handsFree = nil
    }

    func toggleHandsFree() { handsFree == nil ? startHandsFree() : stopHandsFree() }
}

// MARK: Speed reading

/// The book one word at a time, each in the same place.
@MainActor @Observable
final class SpeedReading {
    private(set) var href: String
    private(set) var words: [SpeedWord] = []
    private(set) var index = 0
    private(set) var playing = false
    private(set) var done = false
    @ObservationIgnored private let hrefs: [String]
    @ObservationIgnored private let text: @MainActor (String) async -> String
    @ObservationIgnored private var run: Task<Void, Never>?
    @ObservationIgnored private var began = 0
    /// Told now and then while the words go by: this is reading too.
    @ObservationIgnored var busy: () -> Void = {}

    init(hrefs: [String], text: @escaping @MainActor (String) async -> String, href: String) {
        self.hrefs = hrefs
        self.text = text
        self.href = hrefs.first { $0 == href || ChapterFile.same($0, href) } ?? href
    }

    var word: SpeedWord? { words.indices.contains(index) ? words[index] : nil }
    var through: Double { words.count > 1 ? Double(index) / Double(words.count - 1) : 0 }

    func start(offset: Int) {
        began = offset
        run?.cancel()
        run = Task { [weak self] in
            guard let self else { return }
            guard await self.load(self.href, at: offset) else {
                if !Task.isCancelled { self.done = true }
                return
            }
            // A breath before the first word goes by.
            try? await Task.sleep(for: .milliseconds(700))
            if !Task.isCancelled { self.play() }
        }
    }

    /// Opens a chapter at a place, or at its end; one with no words in it is passed over.
    private func load(_ from: String, at offset: Int?) async -> Bool {
        guard let first = hrefs.firstIndex(of: from) else { return false }
        var number = first
        while hrefs.indices.contains(number) {
            let text = await text(hrefs[number])
            let found = await Task.detached(priority: .userInitiated) { SpeedText.words(in: text) }.value
            if Task.isCancelled { return false }
            let at = offset.map { number == first ? SpeedText.index(in: found, at: $0) : 0 } ?? found.count - 1
            if found.indices.contains(at) {
                href = hrefs[number]
                words = found
                index = at
                return true
            }
            number += offset == nil ? -1 : 1
        }
        return false
    }

    func toggle() { playing ? pause() : play() }

    func pause() {
        run?.cancel()
        playing = false
        UIApplication.shared.isIdleTimerDisabled = false
    }

    func play() {
        guard !done, !playing else { return }
        // Held up before the first chapter was there.
        guard word != nil else { return start(offset: began) }
        run?.cancel()
        playing = true
        UIApplication.shared.isIdleTimerDisabled = true
        run = Task { [weak self] in
            let clock = ContinuousClock()
            var due = clock.now
            var told = clock.now
            while let word = self?.word {
                due += .seconds(60 / Double(ReadingAids.shared.speed) * word.weight)
                // Held up, it goes on from now and does not race to catch up.
                if due < clock.now { due = clock.now }
                try? await Task.sleep(until: due, clock: clock)
                guard !Task.isCancelled, let self else { return }
                if clock.now - told > .seconds(10) {
                    told = clock.now
                    self.busy()
                }
                if self.index + 1 < self.words.count {
                    self.index += 1
                    continue
                }
                guard let at = self.hrefs.firstIndex(of: self.href), at + 1 < self.hrefs.count,
                      await self.load(self.hrefs[at + 1], at: 0) else {
                    if Task.isCancelled { return }
                    self.done = true
                    return self.pause()
                }
                // A new chapter begins after a pause.
                try? await Task.sleep(for: .milliseconds(900))
                if Task.isCancelled { return }
                due = clock.now
            }
        }
    }

    /// To the beginning of a sentence, before this one or after it.
    func step(_ way: Int) {
        guard !words.isEmpty else { return }
        let went = playing
        pause()
        done = false
        let next = way < 0 ? SpeedText.sentenceBack(in: words, from: index) : SpeedText.sentenceOn(in: words, from: index)
        if way < 0 ? index > 0 : next < words.count {
            index = next
            if went { play() }
        } else if let at = hrefs.firstIndex(of: href), hrefs.indices.contains(at + way) {
            let to = hrefs[at + way]
            run = Task { [weak self] in
                if await self?.load(to, at: way < 0 ? nil : 0) == true, went { self?.play() }
            }
        }
    }
}

struct SpeedReaderView: View {
    let reader: ReaderModel
    let speed: SpeedReading
    let close: () -> Void
    private let aids = ReadingAids.shared
    @Environment(\.horizontalSizeClass) private var width
    @Environment(\.scenePhase) private var scenePhase

    init(reader: ReaderModel, speed: SpeedReading, close: @escaping () -> Void) {
        self.reader = reader
        self.speed = speed
        self.close = close
    }

    private var size: Double { width == .compact ? 34 : 54 }
    private var font: Font { reader.settings.fontFamily.map { .custom($0, fixedSize: size) } ?? .system(size: size, design: .serif) }

    var body: some View {
        let ink = Color(uiColor: reader.pageInk)
        VStack(spacing: 0) {
            HStack {
                Text(reader.isPDF ? PageHref.number(speed.href).map { "Page \($0)" } ?? "" : reader.chapterNow ?? reader.title ?? "")
                    .font(.subheadline).lineLimit(1).opacity(0.7)
                Spacer()
                Button(action: close) { Image(systemName: "xmark").frame(width: 28, height: 28) }
                    .buttonStyle(.glass).buttonBorderShape(.circle)
                    .keyboardShortcut(.escape, modifiers: [])
                    .accessibilityLabel("Back to the page")
            }
            .padding(.horizontal, 20).padding(.top, 12)
            Spacer()
            Button { speed.toggle() } label: { line(ink).frame(maxWidth: .infinity).contentShape(.rect) }
                .buttonStyle(.plain)
                .accessibilityLabel(speed.playing ? "Pause" : "Go on")
            Text(around).font(.callout).multilineTextAlignment(.center).opacity(0.75)
                .frame(maxWidth: 560).frame(height: 130, alignment: .top)
                .padding(.horizontal, 28).padding(.top, 34)
            Spacer()
            controls
        }
        .foregroundStyle(ink)
        .background { Color(uiColor: reader.pageBackground).ignoresSafeArea() }
        .preferredColorScheme(reader.isPDF ? nil : reader.pageIsDark ? .dark : .light)
        .onChange(of: scenePhase) { _, phase in
            if phase != .active {
                speed.pause()
                // The device may end the app while it is away.
                reader.saveSpeedPlace()
            } else if speed.word == nil {
                speed.play()
            }
        }
        .onDisappear { speed.pause() }
    }

    @ViewBuilder private func line(_ ink: Color) -> some View {
        if speed.done {
            Text("The end").font(font)
        } else if let word = speed.word {
            let letters = Array(word.text), pivot = SpeedText.pivot(of: word.text)
            VStack(spacing: 12) {
                mark(ink)
                PivotLine {
                    Text(String(letters[..<pivot]))
                    Text(String(letters[pivot])).foregroundStyle(FoldedCorner.marigold)
                    Text(String(letters[(pivot + 1)...]))
                }
                .font(font).lineLimit(1)
                mark(ink)
            }
        } else {
            ProgressView()
        }
    }

    /// Where to look: over and under the letter that stands still.
    private func mark(_ ink: Color) -> some View {
        PivotLine {
            Color.clear.frame(width: 0, height: 0)
            Rectangle().fill(ink.opacity(0.3)).frame(width: 1.5, height: 14)
            Color.clear.frame(width: 0, height: 0)
        }
        .accessibilityHidden(true)
    }

    /// Paused, the words around this one.
    private var around: AttributedString {
        guard !speed.playing, !speed.done, let word = speed.word else { return AttributedString() }
        let at = speed.index
        let before = speed.words[max(0, at - 14)..<at].map(\.text).joined(separator: " ")
        let after = speed.words[(at + 1)..<min(speed.words.count, at + 15)].map(\.text).joined(separator: " ")
        var middle = AttributedString(word.text)
        middle.font = .callout.bold()
        return AttributedString(before + " ") + middle + AttributedString(" " + after)
    }

    private var controls: some View {
        VStack(spacing: 18) {
            ProgressView(value: speed.through).tint(FoldedCorner.marigold).accessibilityLabel("Through this chapter")
            HStack(spacing: 22) {
                Button { speed.step(-1) } label: { Image(systemName: "backward.end.fill") }
                    .keyboardShortcut(.leftArrow, modifiers: []).accessibilityLabel("Sentence before")
                Button { speed.toggle() } label: { Image(systemName: speed.playing ? "pause.fill" : "play.fill").font(.title).frame(width: 44, height: 44) }
                    .keyboardShortcut(.space, modifiers: []).accessibilityLabel(speed.playing ? "Pause" : "Go on")
                Button { speed.step(1) } label: { Image(systemName: "forward.end.fill") }
                    .keyboardShortcut(.rightArrow, modifiers: []).accessibilityLabel("Next sentence")
                Spacer(minLength: 0)
                Button { aids.changeSpeed(-1) } label: { Image(systemName: "minus").frame(width: 28, height: 28) }
                    .keyboardShortcut(.downArrow, modifiers: []).disabled(aids.speed <= AidPace.words.lowerBound).accessibilityLabel("Slower")
                VStack(spacing: 0) {
                    Text("\(aids.speed)").font(.headline).monospacedDigit()
                    Text("words/min").font(.caption2).opacity(0.7)
                }
                .fixedSize()
                Button { aids.changeSpeed(1) } label: { Image(systemName: "plus").frame(width: 28, height: 28) }
                    .keyboardShortcut(.upArrow, modifiers: []).disabled(aids.speed >= AidPace.words.upperBound).accessibilityLabel("Faster")
            }
            .font(.title3)
            .buttonStyle(.plain)
        }
        .frame(maxWidth: 520)
        .padding(.horizontal, 28).padding(.bottom, 24)
    }
}

/// Three pieces in a line, the middle one always in the same place: a third of the way across.
private struct PivotLine: Layout {
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        CGSize(width: proposal.width ?? 300, height: subviews.map { $0.sizeThatFits(.unspecified).height }.max() ?? 0)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        guard subviews.count == 3 else { return }
        let middle = bounds.minX + bounds.width * 0.38
        let half = subviews[1].sizeThatFits(.unspecified).width / 2
        subviews[0].place(at: CGPoint(x: middle - half, y: bounds.midY), anchor: .trailing, proposal: .unspecified)
        subviews[1].place(at: CGPoint(x: middle, y: bounds.midY), anchor: .center, proposal: .unspecified)
        subviews[2].place(at: CGPoint(x: middle + half, y: bounds.midY), anchor: .leading, proposal: .unspecified)
    }
}

extension ReaderModel {
    func startSpeedReading(busy: @escaping () -> Void) {
        guard speedReading == nil, canSpeak, let place, let source = spokenText() else { return }
        aloud?.stop()
        stopHandsFree()
        putDown()
        let offset = isPDF ? 0 : shownOffset ?? Int(place.progression * Double(pagesInChapter(place.href)))
        let speed = SpeedReading(hrefs: source.hrefs, text: source.text, href: place.href)
        speed.busy = { [weak self] in
            busy()
            self?.saveSpeedPlace()
        }
        speedReading = speed
        speedBegan = (speed.href, offset)
        speed.start(offset: offset)
    }

    /// Back to the page, at the word it had got to.
    func endSpeedReading() {
        guard let speed = speedReading else { return }
        speed.pause()
        speedReading = nil
        userTouchedControls = true
        showControls = false
        guard let word = speed.word, speedBegan.map({ $0.href != speed.href || word.at > $0.offset }) ?? true else { return }
        land(href: speed.href, offset: word.at)
    }
}
#endif
