#if os(iOS)
import AVFoundation
import BooksCore
import MediaPlayer
import SwiftUI

/// Reads a book out with the voices the device has, for books that have no
/// audiobook. A sentence at a time, so that the page can mark it and go along.
@MainActor @Observable
final class ReadAloud: NSObject {
    enum Status { case off, playing, paused }
    struct Saying: Equatable {
        var href: String
        var phrase: SpeechPhrase
    }

    private(set) var status = Status.off
    private(set) var saying: Saying?
    /// Where the word being said is, once the voice has told.
    private(set) var word: Int?

    /// How fast: 1 is the voice's usual speed.
    var rate: Double = UserDefaults.standard.object(forKey: "aloud.rate") as? Double ?? 1 {
        didSet {
            UserDefaults.standard.set(rate, forKey: "aloud.rate")
            retune()
        }
    }
    /// The voice chosen for this book's language; empty for the usual one.
    var voice: String {
        didSet {
            UserDefaults.standard.set(voice, forKey: voiceKey)
            retune()
        }
    }

    static let rates: [Double] = [0.75, 1, 1.25, 1.5, 1.75, 2]
    let language: String
    private let title: String
    private let hrefs: [String]
    private let text: @MainActor (String) async -> String
    @ObservationIgnored private let synthesizer = AVSpeechSynthesizer()
    @ObservationIgnored private var phrases: [SpeechPhrase] = []
    @ObservationIgnored private var index = 0
    /// How much of the sentence was left out, on going on in the middle of it.
    @ObservationIgnored private var skipped = 0
    @ObservationIgnored private var current: AVSpeechUtterance?
    @ObservationIgnored private var loading: Task<Void, Never>?
    @ObservationIgnored private var remote: [(MPRemoteCommand, Any)] = []
    @ObservationIgnored private var observer: NSObjectProtocol?

    private var voiceKey: String { "aloud.voice." + Self.base(language) }
    private static func base(_ language: String) -> String { String(language.lowercased().prefix { $0 != "-" && $0 != "_" }) }

    /// - Parameters:
    ///   - hrefs: the chapters, or a PDF's pages, in reading order.
    ///   - text: the text of one of them, for `SpeechText.phrases`.
    init(title: String, language: String?, hrefs: [String], text: @escaping @MainActor (String) async -> String) {
        self.title = title
        self.language = language ?? Locale.current.identifier(.bcp47)
        self.hrefs = hrefs
        self.text = text
        voice = UserDefaults.standard.string(forKey: "aloud.voice." + Self.base(language ?? Locale.current.identifier(.bcp47))) ?? ""
        super.init()
        synthesizer.delegate = self
    }

    /// The voices for this book's language, the best first.
    var voices: [AVSpeechSynthesisVoice] {
        AVSpeechSynthesisVoice.speechVoices()
            .filter { Self.base($0.language) == Self.base(language) && !$0.voiceTraits.contains(.isNoveltyVoice) }
            .sorted { ($0.quality.rawValue, $1.name) > ($1.quality.rawValue, $0.name) }
    }

    /// Starts with the sentence at a place.
    func start(href: String, offset: Int) {
        let session = AVAudioSession.sharedInstance()
        try? session.setCategory(.playback, mode: .spokenAudio)
        try? session.setActive(true)
        takeRemote()
        status = .playing
        load(href: href, offset: offset)
    }

    private func load(href: String, offset: Int, last: Bool = false) {
        hush()
        loading = Task { [weak self] in
            guard let self, var at = self.hrefs.firstIndex(where: { $0 == href || ChapterFile.same($0, href) }) else { return }
            var from = offset
            while at < self.hrefs.count {
                let text = await self.text(self.hrefs[at])
                let language = self.language
                let phrases = await Task.detached(priority: .userInitiated) { SpeechText.phrases(in: text, language: language) }.value
                guard !Task.isCancelled else { return }
                if let first = last ? phrases.indices.last : phrases.firstIndex(where: { $0.to > from }) {
                    self.phrases = phrases
                    self.index = first
                    self.say(in: self.hrefs[at])
                    return
                }
                at += 1
                from = 0
            }
            // The end of the book.
            self.stop()
        }
    }

    func toggle() { status == .playing ? pause() : resume() }

    /// A pause ends the sentence; going on begins again at the word it was at.
    func pause() {
        guard status == .playing else { return }
        hush()
        status = .paused
        tellSystem()
    }

    func resume() {
        guard status == .paused, let saying else { return }
        try? AVAudioSession.sharedInstance().setActive(true)
        status = .playing
        say(in: saying.href, from: word)
    }

    /// To the sentence before or after.
    func step(_ way: Int) {
        guard status != .off, let href = saying?.href else { return }
        status = .playing
        if phrases.indices.contains(index + way) {
            hush()
            index += way
            say(in: href)
        } else if let at = hrefs.firstIndex(of: href), hrefs.indices.contains(at + way) {
            load(href: hrefs[at + way], offset: 0, last: way < 0)
        }
    }

    func stop() {
        guard status != .off else { return }
        hush()
        status = .off
        saying = nil
        word = nil
        for (command, target) in remote { command.removeTarget(target) }
        remote = []
        if let observer { NotificationCenter.default.removeObserver(observer) }
        observer = nil
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    /// The speed or the voice was changed: say the rest of the sentence that way.
    private func retune() {
        guard status == .playing, let saying else { return }
        hush()
        say(in: saying.href, from: word)
    }

    private func hush() {
        loading?.cancel()
        // Forgotten first, so that its ending is not taken for the sentence's.
        current = nil
        synthesizer.stopSpeaking(at: .immediate)
    }

    private func say(in href: String, from place: Int? = nil) {
        guard phrases.indices.contains(index) else { return stop() }
        let phrase = phrases[index]
        skipped = place.flatMap { place in phrase.at.firstIndex { $0 >= place } } ?? 0
        saying = Saying(href: href, phrase: phrase)
        word = skipped > 0 ? place : nil
        let words = String(decoding: Array(phrase.say.utf16)[skipped...], as: UTF16.self)
        let utterance = AVSpeechUtterance(string: words)
        utterance.voice = (voice.isEmpty ? nil : AVSpeechSynthesisVoice(identifier: voice)) ?? AVSpeechSynthesisVoice(language: language)
        // Apple's scale runs from 0 to 1 with the usual speed in the middle, and quickens steeply above it.
        let usual = AVSpeechUtteranceDefaultSpeechRate
        utterance.rate = min(AVSpeechUtteranceMaximumSpeechRate, rate <= 1 ? usual * Float(rate) : usual + 0.13 * Float(rate - 1))
        current = utterance
        synthesizer.speak(utterance)
        tellSystem()
    }

    private func ended(_ utterance: ObjectIdentifier) {
        guard let current, ObjectIdentifier(current) == utterance, status == .playing, let href = saying?.href else { return }
        if index + 1 < phrases.count {
            index += 1
            say(in: href)
        } else if let at = hrefs.firstIndex(of: href), at + 1 < hrefs.count {
            load(href: hrefs[at + 1], offset: 0)
        } else {
            stop()
        }
    }

    private func reached(_ character: Int, _ utterance: ObjectIdentifier) {
        guard let current, ObjectIdentifier(current) == utterance, let at = saying?.phrase.at, at.indices.contains(skipped + character) else { return }
        word = at[skipped + character]
    }

    // MARK: The lock screen, headphones and calls

    private func takeRemote() {
        guard remote.isEmpty else { return }
        let center = MPRemoteCommandCenter.shared()
        func on(_ command: MPRemoteCommand, _ action: @escaping @MainActor () -> Void) {
            command.isEnabled = true
            remote.append((command, command.addTarget { _ in
                Task { @MainActor in action() }
                return .success
            }))
        }
        on(center.playCommand) { [weak self] in self?.resume() }
        on(center.pauseCommand) { [weak self] in self?.pause() }
        on(center.togglePlayPauseCommand) { [weak self] in self?.toggle() }
        observer = NotificationCenter.default.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] note in
            let began = (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt) == AVAudioSession.InterruptionType.began.rawValue
            if began { MainActor.assumeIsolated { self?.pause() } }
        }
    }

    private func tellSystem() {
        MPNowPlayingInfoCenter.default().nowPlayingInfo = [
            MPMediaItemPropertyTitle: title,
            MPMediaItemPropertyArtist: "Read aloud",
            MPNowPlayingInfoPropertyPlaybackRate: status == .playing ? 1.0 : 0.0,
        ]
        MPNowPlayingInfoCenter.default().playbackState = status == .playing ? .playing : .paused
    }
}

extension ReadAloud: AVSpeechSynthesizerDelegate {
    nonisolated func speechSynthesizer(_: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        let id = ObjectIdentifier(utterance)
        Task { @MainActor [weak self] in self?.ended(id) }
    }

    nonisolated func speechSynthesizer(_: AVSpeechSynthesizer, willSpeakRangeOfSpeechString range: NSRange, utterance: AVSpeechUtterance) {
        let id = ObjectIdentifier(utterance)
        let at = range.location
        Task { @MainActor [weak self] in self?.reached(at, id) }
    }
}

/// The device's voice reading the open book out: its controls, and the way back to its page.
struct ReadAloudBar: View {
    let reader: ReaderModel
    @Bindable var aloud: ReadAloud

    var body: some View {
        HStack(spacing: 14) {
            Button { aloud.step(-1) } label: { Image(systemName: "backward.end.fill") }.accessibilityLabel("Sentence before")
            Button { aloud.toggle() } label: {
                Image(systemName: aloud.status == .playing ? "pause.fill" : "play.fill").frame(width: 24, height: 24)
            }
            .accessibilityLabel(aloud.status == .playing ? "Pause reading aloud" : "Go on reading aloud")
            Button { aloud.step(1) } label: { Image(systemName: "forward.end.fill") }.accessibilityLabel("Next sentence")
            if aloud.status == .playing, !reader.following {
                Button("Back to the voice") { reader.returnToVoice() }.font(.subheadline.weight(.semibold))
            } else {
                Menu {
                    Picker("Speed", selection: $aloud.rate) {
                        ForEach(ReadAloud.rates, id: \.self) { Text("\($0.formatted())×").tag($0) }
                    }
                    Section("More voices: Settings, Accessibility, Read & Speak") {
                        Picker("Voice", selection: $aloud.voice) {
                            Text("Usual voice").tag("")
                            ForEach(aloud.voices, id: \.identifier) { Text($0.name).tag($0.identifier) }
                        }
                        .pickerStyle(.menu)
                    }
                } label: {
                    Text("\(aloud.rate.formatted())×").font(.subheadline.weight(.semibold)).monospacedDigit()
                }
                .accessibilityLabel("Speed and voice")
            }
            Button { aloud.stop() } label: { Image(systemName: "xmark").font(.subheadline.weight(.semibold)) }
                .accessibilityLabel("Stop reading aloud")
        }
        .font(.title3)
        .buttonStyle(.plain)
        .padding(.horizontal, 20).padding(.vertical, 12)
        .background(Color(.systemBackground).opacity(0.7), in: .capsule)
        .glassEffect(.regular, in: .capsule)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Reading aloud")
        .onChange(of: aloud.saying, initial: true) { _, _ in tell() }
        .onChange(of: aloud.word) { _, _ in tell() }
        .onDisappear {
            reader.follow(nil, at: 0, playing: false)
            reader.mark(nil)
        }
    }

    private func tell() {
        guard let saying = aloud.saying else { return reader.follow(nil, at: 0, playing: false) }
        let phrase = saying.phrase
        let through = aloud.word.map { Double($0 - phrase.from) / Double(max(1, phrase.to - phrase.from)) } ?? 0
        reader.follow(SpokenSentence(text: Passage(href: saying.href, from: phrase.from, to: phrase.to), startMs: 0, endMs: 1000),
                      at: Int64(through * 1000), playing: true)
        if reader.settings.marksWords { reader.mark(aloud.word.map { SpokenWord(href: saying.href, at: $0) }) }
    }
}

extension ReaderModel {
    /// Pages that are laid out like a poster have no text to follow.
    var canSpeak: Bool { isPDF || (publication != nil && publication?.metadata.layout != .fixed) }

    /// Starts reading out from the top of the page, or stops.
    func readAloud(title: String, language: String?) {
        if let aloud, aloud.status != .off { return aloud.stop() }
        stopHandsFree()
        if aloud == nil { aloud = makeAloud(title: title, language: language) }
        guard let aloud, let place else { return }
        let offset = isPDF ? 0 : shownOffset ?? Int(place.progression * Double(pagesInChapter(place.href)))
        aloud.start(href: place.href, offset: offset)
        showControls = false
    }

    private func makeAloud(title: String, language: String?) -> ReadAloud? {
        spokenText().map { ReadAloud(title: title, language: language, hrefs: $0.hrefs, text: $0.text) }
    }

    /// The chapters, or a PDF's pages, and how to get the words of one.
    func spokenText() -> (hrefs: [String], text: @MainActor (String) async -> String)? {
        if isPDF {
            return ((1...max(1, pdfPageCount)).map(PageHref.of), { [weak self] href in self?.spokenPage(href) ?? "" })
        }
        guard let publication, publication.metadata.layout != .fixed else { return nil }
        let links = publication.readingOrder
        return (links.map { $0.url().string }, { href in
            guard let link = links.first(where: { $0.url().string == href }), let data = try? await publication.get(link)?.read().get() else { return "" }
            return await Task.detached(priority: .userInitiated) { ChapterText.spoken(html: data) }.value
        })
    }
}
#endif
