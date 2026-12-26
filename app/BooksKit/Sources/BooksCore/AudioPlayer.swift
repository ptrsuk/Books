import AVFoundation
import Foundation
import MediaPlayer
import Observation
#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
import AppKit
#endif

/// Plays one audiobook: a list of tracks treated as one long timeline.
/// Positions are milliseconds from the start of the whole book, the same
/// number the server stores and the chapters use.
@MainActor
@Observable
public final class AudioPlayer {
    public struct Book: Equatable, Sendable {
        public var work: Work
        /// With `tracks` and `chapters`.
        public var edition: Edition
        public init(work: Work, edition: Edition) {
            self.work = work
            self.edition = edition
        }
    }

    public enum SleepTimer: Equatable, Sendable {
        case until(Date)
        case endOfChapter
    }

    /// Where to play a track from: a downloaded file, or the server.
    public typealias AssetSource = @MainActor (_ editionID: String, _ trackIndex: Int) -> AVURLAsset
    /// Called with the position to save: on pause, on seek, at the end and every few seconds of play.
    public typealias ProgressSink = @MainActor (_ editionID: String, _ locator: JSON, _ percent: Double, _ finished: Bool) -> Void

    public private(set) var book: Book?
    public private(set) var isPlaying = false
    public private(set) var isWaiting = false
    public private(set) var positionMs: Int64 = 0
    public private(set) var sleepTimer: SleepTimer?
    /// Where the book was when the sleep timer was set.
    @ObservationIgnored private var sleepSetAt: Int64 = 0
    /// Where a sleep timer stopped the book now open, while that is worth asking about.
    public private(set) var sleptAt: SleepMark?
    public private(set) var errorMessage: String?
    public var rate: Float = UserDefaults.standard.object(forKey: "player.rate") as? Float ?? 1 {
        didSet {
            UserDefaults.standard.set(rate, forKey: "player.rate")
            player.defaultRate = rate
            if isPlaying { player.rate = rate }
            updateNowPlaying()
        }
    }

    /// Go back a few seconds when playing again after a rest.
    public var rewindAfterPause: Bool = UserDefaults.standard.object(forKey: "player.rewind") as? Bool ?? true {
        didSet { UserDefaults.standard.set(rewindAfterPause, forKey: "player.rewind") }
    }

    /// When the book was last left: paused here, or its place saved on any device.
    @ObservationIgnored private var restingSince: Date?

    /// How far to go back after resting this long. The last words before a
    /// pause are the ones lost, and the longer the pause, the more. The web
    /// reader uses the same steps.
    public nonisolated static func rewindMs(afterRest seconds: TimeInterval) -> Int64 {
        if seconds >= 3600 { return 30_000 }
        if seconds >= 600 { return 15_000 }
        if seconds >= 60 { return 5_000 }
        return 0
    }

    /// Where playing again should start from `position`, having rested since
    /// `rested`: a little earlier, but never before the chapter began.
    public nonisolated static func resumePlace(from position: Int64, chapterStart: Int64, rested: TimeInterval) -> Int64 {
        max(min(chapterStart, position), position - rewindMs(afterRest: rested))
    }

    private func placeAfterRest(_ position: Int64, now: Date = Date()) -> Int64 {
        defer { restingSince = nil }
        guard rewindAfterPause, let since = restingSince else { return position }
        let start = chapters.last { ($0.startMs ?? 0) <= position }?.startMs ?? 0
        return Self.resumePlace(from: position, chapterStart: start, rested: now.timeIntervalSince(since))
    }

    /// Hurry through long pauses in the narration.
    public var skipSilence: Bool = UserDefaults.standard.bool(forKey: "player.skipSilence") {
        didSet {
            UserDefaults.standard.set(skipSilence, forKey: "player.skipSilence")
            if !skipSilence { endHurry() }
            watchCurrentItem()
        }
    }
    /// Lift a quiet narrator, and even out loud and soft.
    public var voiceBoost: Bool = UserDefaults.standard.bool(forKey: "player.voiceBoost") {
        didSet {
            UserDefaults.standard.set(voiceBoost, forKey: "player.voiceBoost")
            watchCurrentItem()
        }
    }
    /// Where playback is this very moment; `positionMs` moves twice a second.
    public var exactPositionMs: Int64 {
        let seconds = player.currentTime().seconds
        guard book != nil, seconds.isFinite, offsets.indices.contains(trackIndex) else { return positionMs }
        return offsets[trackIndex] + Int64(seconds * 1000)
    }
    /// How much listening time skipping pauses has saved since the app started.
    public private(set) var silenceSavedMs: Int64 = 0
    @ObservationIgnored private var hurryingSince: Date?
    @ObservationIgnored private var hurryRate: Float = 1

    /// For tests, which must not be heard.
    var volume: Float {
        get { player.volume }
        set { player.volume = newValue }
    }

    /// The speed used to get through a pause.
    static func hurryRate(for rate: Float) -> Float { min(max(rate * 3, 3), 4) }

    private func watchCurrentItem() {
        guard let item = player.currentItem else { return }
        guard skipSilence || voiceBoost else {
            item.audioMix = nil
            return
        }
        let boost = voiceBoost
        let watcher = SilenceWatcher(boost: boost) { [weak self, weak item] quiet in
            Task { @MainActor in
                guard let self, let item, self.player.currentItem === item else { return }
                quiet ? self.beginHurry() : self.endHurry()
            }
        }
        Task { [weak self, weak item] in
            guard let item else { return }
            let mix = await watcher.mix(for: item.asset)
            guard let self, self.skipSilence || self.voiceBoost, self.voiceBoost == boost, self.player.currentItem === item else { return }
            item.audioMix = mix
        }
    }

    private func beginHurry() {
        guard skipSilence, isPlaying, hurryingSince == nil else { return }
        hurryRate = Self.hurryRate(for: rate)
        hurryingSince = Date()
        player.rate = hurryRate
    }

    private func endHurry() {
        guard let since = hurryingSince else { return }
        hurryingSince = nil
        // Each second spent hurrying covered hurryRate seconds of the book
        // instead of rate seconds; the difference, at the listener's speed.
        let spent = Date().timeIntervalSince(since)
        silenceSavedMs += Int64(spent * Double(hurryRate - rate) / Double(max(rate, 0.1)) * 1000)
        if isPlaying { player.rate = rate }
    }

    public static let rates: [Float] = [0.75, 1, 1.15, 1.25, 1.5, 1.75, 2, 2.5, 3]
    public static let skipBackSeconds: Double = 15
    public static let skipForwardSeconds: Double = 30

    @ObservationIgnored public var assetSource: AssetSource?
    @ObservationIgnored public var progressSink: ProgressSink?
    /// Called twice a second while audio is actually playing, with the edition id.
    @ObservationIgnored public var playingSink: ((String) -> Void)?

    @ObservationIgnored private let player = AVPlayer()
    @ObservationIgnored public private(set) var tracks: [Track] = []
    /// Start of each track on the book's timeline, plus the end of the last.
    @ObservationIgnored private var offsets: [Int64] = [0]
    @ObservationIgnored private var trackIndex = 0
    @ObservationIgnored private var timeObserver: Any?
    @ObservationIgnored private var observations: [NSKeyValueObservation] = []
    @ObservationIgnored private var notificationTokens: [NSObjectProtocol] = []
    @ObservationIgnored private var lastSavedAt = Date.distantPast
    @ObservationIgnored private var artwork: MPMediaItemArtwork?
    @ObservationIgnored private var wantsToPlay = false
    @ObservationIgnored private var remoteCommandsReady = false

    public init() {
        player.defaultRate = rate
        player.automaticallyWaitsToMinimizeStalling = true
        timeObserver = player.addPeriodicTimeObserver(forInterval: CMTime(value: 1, timescale: 2), queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.tick() }
        }
        // A file that cannot be played at all (empty, or not audio) never starts
        // and never "fails to finish": the item itself reports it.
        observations.append(player.observe(\.currentItem?.status) { [weak self] player, _ in
            guard player.currentItem?.status == .failed else { return }
            Task { @MainActor in
                guard let self, self.book != nil, self.errorMessage == nil else { return }
                self.playbackFailed("This audiobook can't be played. The file on the server may be damaged or in a format this device can't play.")
            }
        })
        observations.append(player.observe(\.timeControlStatus) { [weak self] player, _ in
            let status = player.timeControlStatus
            Task { @MainActor in self?.statusChanged(status) }
        })
        notificationTokens.append(NotificationCenter.default.addObserver(
            forName: AVPlayerItem.didPlayToEndTimeNotification, object: nil, queue: .main
        ) { [weak self] note in
            let item = note.object as? AVPlayerItem
            MainActor.assumeIsolated { self?.trackEnded(item) }
        })
        notificationTokens.append(NotificationCenter.default.addObserver(
            forName: AVPlayerItem.failedToPlayToEndTimeNotification, object: nil, queue: .main
        ) { [weak self] note in
            let message = ((note.userInfo?[AVPlayerItemFailedToPlayToEndTimeErrorKey]) as? Error)?.localizedDescription
            MainActor.assumeIsolated { self?.playbackFailed(message) }
        })
        #if os(iOS)
        notificationTokens.append(NotificationCenter.default.addObserver(
            forName: AVAudioSession.interruptionNotification, object: nil, queue: .main
        ) { [weak self] note in
            let type = (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt).flatMap(AVAudioSession.InterruptionType.init)
            let options = (note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt).map(AVAudioSession.InterruptionOptions.init)
            MainActor.assumeIsolated { self?.interrupted(type: type, shouldResume: options?.contains(.shouldResume) ?? false) }
        })
        notificationTokens.append(NotificationCenter.default.addObserver(
            forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main
        ) { [weak self] note in
            let reason = (note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt).flatMap(AVAudioSession.RouteChangeReason.init)
            // Headphones unplugged: stop rather than carry on through the speaker.
            if reason == .oldDeviceUnavailable { MainActor.assumeIsolated { self?.pause() } }
        })
        #endif
    }

    /// Silences the output without pausing (used by the app's self-test).
    public var isMuted: Bool {
        get { player.isMuted }
        set { player.isMuted = newValue }
    }

    // MARK: Timeline

    public var durationMs: Int64 { offsets.last ?? 0 }

    public var chapters: [Chapter] {
        guard let book else { return [] }
        let listed = (book.edition.chapters ?? []).filter { $0.startMs != nil }
        if !listed.isEmpty { return listed }
        // No chapter marks: the tracks stand in for chapters.
        guard tracks.count > 1 else { return [] }
        return tracks.enumerated().map { i, track in
            Chapter(index: i, title: track.title ?? "Part \(i + 1)", level: 0, startMs: offsets[i], href: nil)
        }
    }

    public var currentChapterIndex: Int? {
        chapters.lastIndex { ($0.startMs ?? 0) <= positionMs }
    }

    public var currentChapter: Chapter? {
        currentChapterIndex.map { chapters[$0] }
    }

    /// Start and end of the current chapter (or of the whole book without chapters).
    public var chapterRange: ClosedRange<Int64> {
        let list = chapters
        guard let i = currentChapterIndex else { return 0...max(durationMs, 1) }
        let start = list[i].startMs ?? 0
        let end = i + 1 < list.count ? (list[i + 1].startMs ?? durationMs) : durationMs
        return start...max(end, start + 1)
    }

    public var percent: Double {
        durationMs > 0 ? min(1, max(0, Double(positionMs) / Double(durationMs))) : 0
    }

    // MARK: Loading

    /// Loads a book at a position, replacing whatever was playing.
    public func load(_ book: Book, at startMs: Int64, autoplay: Bool, leftAt: Date? = nil) {
        if self.book != nil { saveProgress() }
        errorMessage = nil
        sleepTimer = nil
        self.book = book
        tracks = (book.edition.tracks ?? []).sorted { $0.index < $1.index }
        if tracks.isEmpty {
            tracks = [Track(index: 0, title: nil, size: book.edition.size, durationMs: book.edition.durationMs, mime: book.edition.mime)]
        }
        var running: Int64 = 0
        offsets = [0]
        for track in tracks {
            running += max(0, track.durationMs ?? 0)
            offsets.append(running)
        }
        artwork = nil
        configureSession()
        setUpRemoteCommands()
        // Opening a finished book starts it again rather than at its last second.
        var start = startMs >= durationMs - 1000 ? 0 : startMs
        restingSince = start > 0 ? leftAt : nil
        sleptAt = SleepMark.load().flatMap { $0.isWorthOffering(editionID: book.edition.id, positionMs: start) ? $0 : nil }
        if autoplay { start = placeAfterRest(start) }
        wantsToPlay = autoplay
        move(to: start, thenPlay: autoplay)
    }

    public func close() {
        guard book != nil else { return }
        saveProgress()
        player.pause()
        player.replaceCurrentItem(with: nil)
        book = nil
        wantsToPlay = false
        sleepTimer = nil
        sleptAt = nil
        positionMs = 0
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
        #if os(iOS)
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        #endif
    }

    public func setArtwork(imageData: Data) {
        #if canImport(UIKit)
        guard let image = UIImage(data: imageData) else { return }
        artwork = MPMediaItemArtwork(boundsSize: image.size) { _ in image }
        #elseif canImport(AppKit)
        guard let image = NSImage(data: imageData) else { return }
        artwork = MPMediaItemArtwork(boundsSize: image.size) { _ in image }
        #endif
        updateNowPlaying()
    }

    private func trackIndex(for positionMs: Int64) -> Int {
        let i = offsets.dropFirst().firstIndex { positionMs < $0 }.map { $0 - 1 } ?? tracks.count - 1
        return min(max(i, 0), tracks.count - 1)
    }

    private func move(to targetMs: Int64, thenPlay: Bool) {
        guard let book else { return }
        let target = min(max(0, targetMs), max(0, durationMs - 1))
        let index = trackIndex(for: target)
        let local = CMTime(value: target - offsets[index], timescale: 1000)
        if index != trackIndex || player.currentItem == nil {
            trackIndex = index
            guard let asset = assetSource?(book.edition.id, tracks[index].index) else { return }
            let item = AVPlayerItem(asset: asset)
            item.audioTimePitchAlgorithm = .timeDomain
            player.replaceCurrentItem(with: item)
            hurryingSince = nil
            watchCurrentItem()
        }
        positionMs = target
        player.seek(to: local, toleranceBefore: .zero, toleranceAfter: .zero) { [weak self] _ in
            Task { @MainActor in self?.updateNowPlaying() }
        }
        if thenPlay { player.play() }
        updateNowPlaying()
    }

    // MARK: Controls

    public func play() {
        guard book != nil else { return }
        // A timer that ran out during a pause has nothing left to stop.
        if case .until(let date) = sleepTimer, Date() >= date { sleepTimer = nil }
        // An item that failed (the connection went) never plays again: it is asked for anew.
        let broken = errorMessage != nil || player.currentItem?.status == .failed
        if broken { player.replaceCurrentItem(with: nil) }
        if positionMs >= durationMs - 1000 {
            restingSince = nil
            move(to: 0, thenPlay: false)
        } else {
            let from = placeAfterRest(positionMs)
            if from < positionMs || broken { move(to: from, thenPlay: false) }
        }
        errorMessage = nil
        // The app was left open overnight.
        if sleptAt == nil, let book {
            sleptAt = SleepMark.load().flatMap { $0.isWorthOffering(editionID: book.edition.id, positionMs: positionMs) ? $0 : nil }
        }
        wantsToPlay = true
        configureSession()
        player.play()
    }

    public func pause() {
        if wantsToPlay { restingSince = Date() }
        wantsToPlay = false
        endHurry()
        player.pause()
        saveProgress()
    }

    public func togglePlay() {
        isPlaying || isWaiting ? pause() : play()
    }

    public func seek(to positionMs: Int64) {
        restingSince = nil // a place that was chosen is played from exactly
        move(to: positionMs, thenPlay: wantsToPlay)
        saveProgress()
    }

    /// Moves to a position that came from another device: nothing to save.
    public func seekWithoutSaving(to positionMs: Int64) {
        restingSince = nil
        move(to: positionMs, thenPlay: false)
    }

    public func skip(seconds: Double) {
        seek(to: positionMs + Int64(seconds * 1000))
    }

    public func nextChapter() {
        let list = chapters
        guard let i = currentChapterIndex, i + 1 < list.count else { return }
        seek(to: list[i + 1].startMs ?? positionMs)
    }

    /// Back to the start of this chapter, or to the previous one when
    /// already within its first three seconds.
    public func previousChapter() {
        let list = chapters
        guard let i = currentChapterIndex else { return seek(to: 0) }
        let start = list[i].startMs ?? 0
        if positionMs - start < 3000, i > 0 {
            seek(to: list[i - 1].startMs ?? 0)
        } else {
            seek(to: start)
        }
    }

    public func setSleepTimer(_ timer: SleepTimer?) {
        sleepTimer = timer
        sleepSetAt = positionMs
        if timer != nil { forgetSleep() }
    }

    public func setSleepTimer(minutes: Int) {
        setSleepTimer(.until(Date().addingTimeInterval(Double(minutes) * 60)))
    }

    /// The timer has run out: whoever set it may not have heard the last of this.
    private func fellAsleep() {
        sleepTimer = nil
        guard let book else { return }
        SleepMark.save(SleepMark(editionID: book.edition.id, from: sleepSetAt, to: positionMs, at: Date()))
    }

    /// Goes back to before the listener slept, or stays (nil); either way it is not asked again.
    public func wakeUp(at positionMs: Int64?) {
        forgetSleep()
        if let positionMs { seek(to: positionMs) }
    }

    private func forgetSleep() {
        sleptAt = nil
        SleepMark.save(nil)
    }

    // MARK: Player events

    private func tick() {
        guard book != nil, let item = player.currentItem, item.status == .readyToPlay else { return }
        let seconds = player.currentTime().seconds
        guard seconds.isFinite else { return }
        let before = positionMs
        let chapterBefore = currentChapterIndex
        positionMs = min(offsets[trackIndex] + Int64(seconds * 1000), max(durationMs, 1))

        // The lock screen names the chapter and counts within it.
        if currentChapterIndex != chapterBefore || timeLeftText != timeLeftShown { updateNowPlaying() }

        switch sleepTimer {
        case .until(let date) where Date() >= date:
            fellAsleep()
            pause()
        case .endOfChapter where isPlaying && chapterBefore != nil && currentChapterIndex != chapterBefore && positionMs > before:
            fellAsleep()
            pause()
        default:
            break
        }
        // Listened on for a few minutes: this is where they wanted to be.
        if let slept = sleptAt, positionMs > slept.to + 180_000 || positionMs < slept.from { forgetSleep() }
        if isPlaying, let book { playingSink?(book.edition.id) }
        if isPlaying, Date().timeIntervalSince(lastSavedAt) >= 10 { saveProgress() }
    }

    private func statusChanged(_ status: AVPlayer.TimeControlStatus) {
        isPlaying = status == .playing
        isWaiting = status == .waitingToPlayAtSpecifiedRate
        if let error = player.currentItem?.error { errorMessage = error.localizedDescription }
        updateNowPlaying()
    }

    private func trackEnded(_ item: AVPlayerItem?) {
        guard book != nil, item === player.currentItem else { return }
        if trackIndex + 1 < tracks.count {
            let next = offsets[trackIndex + 1]
            if sleepTimer == .endOfChapter, chapters.contains(where: { abs(($0.startMs ?? Int64.min / 2) - next) < 1500 }) {
                // A chapter ends with its file: stop at the boundary.
                restingSince = Date()
                wantsToPlay = false
                move(to: offsets[trackIndex + 1], thenPlay: false)
                fellAsleep()
                saveProgress()
            } else {
                move(to: offsets[trackIndex + 1], thenPlay: wantsToPlay)
            }
        } else {
            wantsToPlay = false
            positionMs = durationMs
            saveProgress(finished: true)
            updateNowPlaying()
        }
    }

    private func playbackFailed(_ message: String?) {
        wantsToPlay = false
        errorMessage = message ?? "Playback stopped unexpectedly."
        saveProgress()
    }

    #if os(iOS)
    private func interrupted(type: AVAudioSession.InterruptionType?, shouldResume: Bool) {
        switch type {
        case .began:
            let resume = wantsToPlay
            pause()
            wantsToPlay = resume
        case .ended:
            if wantsToPlay, shouldResume { play() } else { wantsToPlay = false }
        default:
            break
        }
    }
    #endif

    // MARK: Saving

    /// The synced form of a moment in the book: overall offset, track, offset in that track.
    public func locator(at positionMs: Int64) -> JSON {
        guard !tracks.isEmpty else { return AudioLocator.make(positionMs: positionMs, track: 0, trackPositionMs: positionMs) }
        let index = trackIndex(for: positionMs)
        return AudioLocator.make(positionMs: positionMs, track: tracks[index].index,
                                 trackPositionMs: max(0, positionMs - offsets[index]))
    }

    private func saveProgress(finished: Bool = false) {
        guard let book, durationMs > 0 else { return }
        lastSavedAt = Date()
        let locator = locator(at: positionMs)
        progressSink?(book.edition.id, locator, percent, finished || positionMs >= durationMs - 1000)
    }

    // MARK: System integration

    private func configureSession() {
        #if os(iOS)
        let session = AVAudioSession.sharedInstance()
        try? session.setCategory(.playback, mode: .spokenAudio, policy: .longFormAudio)
        try? session.setActive(true)
        #endif
    }

    private func setUpRemoteCommands() {
        guard !remoteCommandsReady else { return }
        remoteCommandsReady = true
        let center = MPRemoteCommandCenter.shared()
        func on(_ command: MPRemoteCommand, _ action: @escaping @MainActor (MPRemoteCommandEvent) -> Void) {
            command.isEnabled = true
            command.addTarget { [weak self] event in
                guard self != nil else { return .commandFailed }
                Task { @MainActor in action(event) }
                return .success
            }
        }
        on(center.playCommand) { [weak self] _ in self?.play() }
        on(center.pauseCommand) { [weak self] _ in self?.pause() }
        on(center.togglePlayPauseCommand) { [weak self] _ in self?.togglePlay() }
        center.skipBackwardCommand.preferredIntervals = [NSNumber(value: Self.skipBackSeconds)]
        on(center.skipBackwardCommand) { [weak self] _ in self?.skip(seconds: -Self.skipBackSeconds) }
        center.skipForwardCommand.preferredIntervals = [NSNumber(value: Self.skipForwardSeconds)]
        on(center.skipForwardCommand) { [weak self] _ in self?.skip(seconds: Self.skipForwardSeconds) }
        on(center.changePlaybackPositionCommand) { [weak self] event in
            guard let self, let event = event as? MPChangePlaybackPositionCommandEvent else { return }
            // The lock screen scrubs within the current chapter.
            self.seek(to: self.chapterRange.lowerBound + Int64(event.positionTime * 1000))
        }
        // Steering-wheel and headphone "next/previous" are more use as 30 and 15 second skips.
        center.nextTrackCommand.isEnabled = false
        center.previousTrackCommand.isEnabled = false
    }

    /// How long the book still takes at this speed, for the lock screen.
    private var timeLeftText: String {
        let left = Int64(Double(durationMs - positionMs) / Double(max(0.1, rate)))
        return left < 60_000 ? "" : left.durationText + " left"
    }
    @ObservationIgnored private var timeLeftShown = ""

    private func updateNowPlaying() {
        guard let book else { return }
        timeLeftShown = timeLeftText
        let range = chapterRange
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: currentChapter?.title ?? book.work.title,
            MPMediaItemPropertyAlbumTitle: book.work.title,
            MPMediaItemPropertyArtist: [book.work.authorLine, timeLeftShown].filter { !$0.isEmpty }.joined(separator: " · "),
            MPMediaItemPropertyPlaybackDuration: Double(range.upperBound - range.lowerBound) / 1000,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: Double(max(0, positionMs - range.lowerBound)) / 1000,
            MPNowPlayingInfoPropertyPlaybackRate: isPlaying ? Double(rate) : 0,
            MPNowPlayingInfoPropertyDefaultPlaybackRate: Double(rate),
            MPNowPlayingInfoPropertyMediaType: MPNowPlayingInfoMediaType.audio.rawValue,
        ]
        if let artwork { info[MPMediaItemPropertyArtwork] = artwork }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
        #if os(macOS)
        MPNowPlayingInfoCenter.default().playbackState = isPlaying ? .playing : .paused
        #endif
    }
}

public extension Int64 {
    /// 3723000 -> "1:02:03"; 83000 -> "1:23".
    var clockText: String {
        let total = Swift.max(0, self / 1000)
        let (h, m, s) = (total / 3600, (total % 3600) / 60, total % 60)
        return h > 0 ? String(format: "%d:%02d:%02d", h, m, s) : String(format: "%d:%02d", m, s)
    }

    /// 39600000 -> "11 hr"; 5400000 -> "1 hr 30 min".
    var durationText: String {
        let minutes = Swift.max(0, self / 60000)
        let (h, m) = (minutes / 60, minutes % 60)
        if h == 0 { return "\(m) min" }
        return m == 0 ? "\(h) hr" : "\(h) hr \(m) min"
    }
}
