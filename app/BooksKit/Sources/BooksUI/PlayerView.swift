import BooksCore
import SwiftUI

/// The strip above the tab bar while something is loaded in the player.
struct MiniPlayer: View {
    @Environment(AppModel.self) private var model
    @Environment(AppModel.WindowState.self) private var window

    var body: some View {
        let player = model.player
        HStack(spacing: 10) {
            if let book = player.book {
                Button {
                    model.focus(window)
                    window.showPlayer = true
                } label: {
                    HStack(spacing: 10) {
                        CoverView(work: book.work, tiny: true, framed: false).frame(width: 30, height: 30)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(book.work.title).font(.footnote.weight(.semibold)).lineLimit(1)
                            Text(player.currentChapter?.title ?? book.work.authorLine)
                                .font(.caption2).foregroundStyle(.secondary).lineLimit(1)
                        }
                        Spacer(minLength: 0)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Open player, \(book.work.title)")

                Button { player.skip(seconds: -AudioPlayer.skipBackSeconds) } label: {
                    Image(systemName: "gobackward.15")
                }
                .accessibilityLabel("Back 15 seconds")
                Button { player.togglePlay() } label: {
                    Image(systemName: player.isPlaying || player.isWaiting ? "pause.fill" : "play.fill")
                        .frame(width: 24)
                }
                .accessibilityLabel(player.isPlaying ? "Pause" : "Play")
                Button { player.close() } label: {
                    Image(systemName: "xmark").font(.footnote.weight(.semibold)).foregroundStyle(.secondary)
                        .frame(width: 28, height: 32).contentShape(Rectangle())
                }
                .accessibilityLabel("Stop and close the player")
            }
        }
        .font(.title3)
        .buttonStyle(.plain)
        .padding(.horizontal, 12)
    }
}

/// The full player: cover, a scrubber for the current chapter, transport
/// controls, speed, sleep timer and the chapter list.
/// The morning after a sleep timer: ways back to what was last heard awake.
private struct WakeUpBar: View {
    let player: AudioPlayer
    let slept: SleepMark

    var body: some View {
        VStack(spacing: 8) {
            HStack {
                Label("Did you fall asleep? Go back to:", systemImage: "moon.zzz").font(.subheadline).lineLimit(2)
                Spacer(minLength: 8)
                Button { player.wakeUp(at: nil) } label: { Image(systemName: "xmark").font(.subheadline.weight(.semibold)) }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Stay here")
            }
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(slept.choices, id: \.positionMs) { choice in
                        Button(choice.label) { player.wakeUp(at: choice.positionMs) }
                    }
                }
            }
            .buttonStyle(.quiet)
            .font(.subheadline)
        }
        .padding(.horizontal, 16).padding(.vertical, 12)
        .bookCard(20)
    }
}

/// Where in the chapter this is, drawn as a row of bars. They are for the eye: not the sound itself.
private struct SoundBars: View {
    let part: Double
    let move: (Double) -> Void
    let done: () -> Void
    // In steps: as one sum it takes some versions of Swift too long to work out.
    private static let heights: [CGFloat] = (0..<47).map { (index: Int) -> CGFloat in
        let along = Double(index)
        let wave: Double = sin(along * 1.7) * cos(along * 0.53)
        return CGFloat(0.18 + 0.8 * abs(wave))
    }

    var body: some View {
        GeometryReader { room in
            HStack(spacing: 3) {
                ForEach(Self.heights.indices, id: \.self) { index in
                    Capsule()
                        .fill((Double(index) + 0.5) / Double(Self.heights.count) <= part ? AnyShapeStyle(.tint) : AnyShapeStyle(.primary.opacity(0.33)))
                        .frame(height: 42 * Self.heights[index])
                }
            }
            .frame(height: room.size.height)
            .contentShape(.rect)
            .gesture(DragGesture(minimumDistance: 0)
                .onChanged { move(min(1, max(0, $0.location.x / max(1, room.size.width)))) }
                .onEnded { _ in done() })
        }
        .frame(height: 46)
    }
}

struct PlayerView: View {
    @Environment(AppModel.self) private var model
    @Environment(AppModel.WindowState.self) private var window
    @Environment(\.dismiss) private var dismiss
    @State private var scrubbing: Double?
    @State private var showChapters = false
    @State private var bookmarks: [AnnotationRow] = []
    @State private var listPane = ListPane.chapters
    @State private var justBookmarked = false
    @State private var fromBook: [AppModel.TwinMark] = []
    @State private var naming: AnnotationRow?
    @State private var newName = ""

    @State private var companion: Companion?
    @State private var about: CompanionView?

    private enum ListPane: String, CaseIterable { case chapters = "Chapters", bookmarks = "Bookmarks" }

    var body: some View {
        let player = model.player
        NavigationStack {
            if let book = player.book {
                VStack(spacing: 18) {
                    CoverView(work: book.work, thumb: false, even: true)
                        .shadow(color: .black.opacity(0.45), radius: 22, y: 18)
                        .frame(maxWidth: 320, maxHeight: 480)
                        .padding(.top, 8).padding(.bottom, 10)
                        .frame(maxHeight: .infinity)

                    VStack(alignment: .leading, spacing: 6) {
                        BigName(player.currentChapter?.title ?? book.work.title, size: 44)
                            .lineLimit(2)
                            .minimumScaleFactor(0.55)
                        Text(player.currentChapter?.title == nil ? book.work.authorLine : book.work.title)
                            .font(.subheadline).opacity(0.85).lineLimit(1)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)

                    scrubber(player)
                    transport(player)

                    if let slept = player.sleptAt { WakeUpBar(player: player, slept: slept) }

                    if let companion, let days = companion.away, companion.canAsk, model.isLinedUp(book.edition), player.sleptAt == nil {
                        RecapBar(title: book.work.title, days: days) {
                            companion.away = nil
                            about = .book(tab: .story, ask: .recap)
                        } dismiss: {
                            companion.away = nil
                        }
                    }

                    if let error = player.errorMessage {
                        Label(error, systemImage: "exclamationmark.triangle").font(.footnote).foregroundStyle(.red)
                    }

                    if model.isLinedUp(book.edition) {
                        HStack(spacing: 10) {
                            Button {
                                model.focus(window)
                                model.switchToReading(playingOn: true)
                            } label: { Label("Read along", systemImage: "text.book.closed") }
                                .accessibilityHint("Opens the book and turns its pages with the voice")
                            Menu {
                                Section("Show what was said in the last") {
                                    ForEach([1, 2, 5, 10, 20], id: \.self) { minutes in
                                        Button(minutes == 1 ? "Minute" : "\(minutes) minutes") {
                                            model.focus(window)
                                            model.showMissed(minutes: minutes)
                                        }
                                    }
                                }
                            } label: { Label("What did I miss?", systemImage: "text.line.first.and.arrowtriangle.forward") }
                        }
                        .buttonStyle(.quiet)
                        .font(.subheadline)
                        .lineLimit(1)
                        .disabled(model.isSwitching)
                    }

                    HStack {
                        speedMenu(player)
                        Spacer()
                        sleepMenu(player)
                        Spacer()
                        Button {
                            listPane = player.chapters.isEmpty ? .bookmarks : .chapters
                            showChapters = true
                        } label: {
                            Label(player.chapters.isEmpty ? "Bookmarks" : "Chapters", systemImage: "list.bullet")
                        }
                    }
                    .buttonStyle(.quiet)
                    .labelStyle(.titleAndIcon)
                    .font(.subheadline)
                }
                .padding(.horizontal, 24)
                .padding(.bottom, 20)
                .frame(maxWidth: 560)
                .frame(maxWidth: .infinity)
                .bookLook(book.work)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button { dismiss() } label: { Image(systemName: "chevron.down") }
                            .accessibilityLabel("Close player")
                    }
                    if model.counterpart(of: book.edition) != nil {
                        ToolbarItem(placement: .principal) {
                            ModeSwitch(mode: .listen, isBusy: model.isSwitching) {
                                model.focus(window)
                                model.switchToReading()
                            }
                        }
                    }
                    // Asked of the text, so only when that is lined up.
                    if companion?.isUseful == true, model.isLinedUp(book.edition) {
                        ToolbarItem(placement: .primaryAction) {
                            Button { about = .book() } label: { Image(systemName: "person.2") }
                                .accessibilityLabel("People, story and questions")
                        }
                    }
                    ToolbarItem(placement: .primaryAction) {
                        Button { addBookmark(player) } label: {
                            Image(systemName: justBookmarked ? "bookmark.fill" : "bookmark")
                        }
                        .accessibilityLabel("Bookmark this moment")
                        .sensoryFeedback(.success, trigger: justBookmarked) { _, now in now }
                    }
                    ToolbarItem(placement: .primaryAction) {
                        Menu {
                            Button("Stop and close", systemImage: "stop.fill", role: .destructive) {
                                player.close()
                                dismiss()
                            }
                        } label: {
                            Image(systemName: "ellipsis")
                        }
                        .accessibilityLabel("More")
                    }
                }
                .sheet(isPresented: $showChapters) { chapterList(player).bookSheet(book.work).environment(model) }
                .companionSheet($about, companion: companion, here: { soFar(player) }, links: PlaceLinks { $0.audioMs?.clockText } go: { spot in
                    if let ms = spot.audioMs { player.seek(to: ms) }
                })
                .task(id: [book.edition.id, String(model.ai.on)]) {
                    if companion?.editionID != book.edition.id { companion = Companion(edition: book.edition, work: book.work, model: model) }
                    await companion?.follow()
                }
                .task(id: book.edition.id) {
                    bookmarks = []
                    guard let db = model.db else { return }
                    do {
                        for try await rows in db.annotationStream(editionID: book.edition.id) {
                            bookmarks = rows.filter { $0.kind == AnnotationRow.bookmark }
                                .sorted { (AudioLocator.positionMs($0.locator) ?? 0) < (AudioLocator.positionMs($1.locator) ?? 0) }
                        }
                    } catch {}
                }
            } else {
                ContentUnavailableView("Nothing playing", systemImage: "headphones")
            }
        }
        .bookSheet(player.book?.work)
        .overlay(alignment: .bottom) {
            NoticeBar().padding(.bottom, 80).animation(.easeInOut(duration: 0.2), value: model.notice)
        }
        #if os(macOS)
        .frame(minWidth: 420, minHeight: 620)
        #endif
        .alert("Jump to the other device's place?", isPresented: jumpBinding) {
            Button("Jump") {
                if let row = model.incomingProgress, let position = AudioLocator.positionMs(row.locator) {
                    player.seek(to: position)
                }
                model.clearIncomingProgress()
            }
            Button("Stay here", role: .cancel) { model.declineIncomingProgress() }
        } message: {
            if let row = model.incomingProgress, let position = AudioLocator.positionMs(row.locator) {
                Text("\(JumpOfferGate.detail(ahead: position > player.positionMs, listening: true)) It is at \(position.clockText), \(Int((row.percent * 100).rounded()))% through.")
            }
        }
    }

    private var jumpBinding: Binding<Bool> {
        Binding(
            get: { model.incomingProgress != nil && model.incomingProgress?.editionID == model.player.book?.edition.id },
            set: { if !$0 { model.clearIncomingProgress() } }
        )
    }

    /// As far as has been heard.
    private func soFar(_ player: AudioPlayer) -> ReadSoFar {
        let now = BookSpot(audioMs: player.positionMs)
        return ReadSoFar(page: now, end: now, chapter: BookSpot(audioMs: player.chapterRange.lowerBound))
    }

    private func scrubber(_ player: AudioPlayer) -> some View {
        let range = player.chapterRange
        let length = Double(range.upperBound - range.lowerBound)
        let shown = scrubbing ?? Double(player.positionMs - range.lowerBound)
        return VStack(spacing: 5) {
            SoundBars(part: length > 0 ? min(max(shown / length, 0), 1) : 0) { part in
                scrubbing = part * length
            } done: {
                guard let target = scrubbing else { return }
                player.seek(to: range.lowerBound + Int64(target))
                scrubbing = nil
            }
            .accessibilityElement()
            .accessibilityLabel("Position in chapter")
            .accessibilityValue("\(Int64(shown).clockText) of \(Int64(length).clockText), \((player.durationMs - player.positionMs).durationText) left in book")
            .accessibilityAdjustableAction { direction in
                switch direction {
                case .increment: player.skip(seconds: AudioPlayer.skipForwardSeconds)
                case .decrement: player.skip(seconds: -AudioPlayer.skipBackSeconds)
                @unknown default: break
                }
            }
            HStack {
                Text(Int64(shown).clockText)
                Spacer()
                Text(Int64(max(0, length - shown)).clockText + " left")
            }
            .font(.subheadline).monospacedDigit().opacity(0.85).lineLimit(1).minimumScaleFactor(0.7)
            .accessibilityHidden(true)
        }
    }

    private func transport(_ player: AudioPlayer) -> some View {
        HStack(spacing: 0) {
            Button { player.previousChapter() } label: { Image(systemName: "backward.end.fill").frame(width: 44, height: 44).contentShape(.rect) }
                .font(.body).opacity(0.72).accessibilityLabel("Previous chapter")
            Spacer(minLength: 0)
            Button { player.skip(seconds: -AudioPlayer.skipBackSeconds) } label: { Image(systemName: "gobackward.15").frame(width: 44, height: 44).contentShape(.rect) }
                .font(.system(size: 27, weight: .medium)).accessibilityLabel("Back 15 seconds")
            Spacer(minLength: 0).frame(maxWidth: 34)
            Button { player.togglePlay() } label: {
                ZStack {
                    if player.isWaiting {
                        ProgressView().controlSize(.large)
                    } else {
                        Image(systemName: player.isPlaying ? "pause.fill" : "play.fill")
                            .font(.system(size: 28))
                            .contentTransition(.symbolEffect(.replace))
                    }
                }
                .modifier(OnAccent())
                .frame(width: 70, height: 70)
                .background(Color.accentColor, in: .circle)
                .contentShape(.circle)
            }
            .accessibilityLabel(player.isPlaying ? "Pause" : "Play")
            .keyboardShortcut(.space, modifiers: [])
            Spacer(minLength: 0).frame(maxWidth: 34)
            Button { player.skip(seconds: AudioPlayer.skipForwardSeconds) } label: { Image(systemName: "goforward.30").frame(width: 44, height: 44).contentShape(.rect) }
                .font(.system(size: 27, weight: .medium)).accessibilityLabel("Forward 30 seconds")
            Spacer(minLength: 0)
            Button { player.nextChapter() } label: { Image(systemName: "forward.end.fill").frame(width: 44, height: 44).contentShape(.rect) }
                .font(.body).opacity(0.72).accessibilityLabel("Next chapter")
        }
        .buttonStyle(.plain)
        .padding(.vertical, 4)
    }

    private func speedMenu(_ player: AudioPlayer) -> some View {
        @Bindable var player = player
        return Menu {
            Picker("Speed", selection: $player.rate) {
                ForEach(AudioPlayer.rates, id: \.self) { rate in
                    Text(rateText(rate)).tag(rate)
                }
            }
            Toggle("Skip silence", systemImage: "forward.frame", isOn: $player.skipSilence)
            Toggle("Voice boost", systemImage: "waveform", isOn: $player.voiceBoost)
            Toggle("Go back a little after a pause", systemImage: "gobackward", isOn: $player.rewindAfterPause)
            if player.skipSilence, player.silenceSavedMs >= 1000 {
                Text("Saved \(player.silenceSavedMs / 1000) s so far")
            }
        } label: {
            Label(rateText(player.rate), systemImage: "speedometer")
        }
        .accessibilityLabel("Playback speed, \(rateText(player.rate))")
    }

    private func rateText(_ rate: Float) -> String {
        (rate * 100).rounded() == (rate * 10).rounded() * 10
            ? String(format: "%.1f×", rate).replacingOccurrences(of: ".0×", with: "×")
            : String(format: "%.2f×", rate)
    }

    private func sleepMenu(_ player: AudioPlayer) -> some View {
        Menu {
            if player.sleepTimer != nil {
                Button("Turn off", systemImage: "moon.zzz") { player.setSleepTimer(nil) }
            }
            ForEach([5, 10, 15, 30, 45, 60], id: \.self) { minutes in
                Button("\(minutes) minutes") { player.setSleepTimer(minutes: minutes) }
            }
            if !player.chapters.isEmpty {
                Button("End of chapter") { player.setSleepTimer(.endOfChapter) }
            }
        } label: {
            switch player.sleepTimer {
            case .until(let date):
                Label { Text(timerInterval: Date()...max(date, Date()), countsDown: true).monospacedDigit() } icon: { Image(systemName: "moon.fill") }
            case .endOfChapter:
                Label("Chapter end", systemImage: "moon.fill")
            case nil:
                Label("Sleep", systemImage: "moon")
            }
        }
        .accessibilityLabel("Sleep timer")
    }

    private func name(_ row: AnnotationRow) {
        newName = AudioLocator.title(row.locator) == nil ? "" : row.text ?? ""
        naming = row
    }

    private func remove(_ row: AnnotationRow) {
        var gone = row
        gone.deleted = true
        model.saveAnnotation(gone)
    }

    /// Its name, else the words on the page, else its chapter.
    private func markRow(_ row: AnnotationRow, ms: Int64) -> some View {
        let words = row.locator["text"]?["highlight"]?.stringValue
        let lines = [row.text, words, AudioLocator.title(row.locator)].compactMap { $0 }.filter { !$0.isEmpty }
        return HStack(alignment: .firstTextBaseline, spacing: 12) {
            Image(systemName: "bookmark.fill").foregroundStyle(FoldedCorner.marigold)
            VStack(alignment: .leading, spacing: 3) {
                Text(lines.first ?? "Bookmark").font(.callout.weight(.medium)).lineLimit(2)
                if lines.count > 1 { Text(lines.dropFirst().joined(separator: " · ")).font(.caption).foregroundStyle(.secondary).lineLimit(2) }
            }
            Spacer(minLength: 8)
            Text(ms.clockText).font(.caption).monospacedDigit().foregroundStyle(.secondary)
        }
        .contentShape(Rectangle())
    }

    private func addBookmark(_ player: AudioPlayer) {
        model.bookmarkPlayerMoment()
        justBookmarked = true
        Task {
            try? await Task.sleep(nanoseconds: 1_500_000_000)
            justBookmarked = false
        }
    }

    private func chapterList(_ player: AudioPlayer) -> some View {
        NavigationStack {
            Group {
                if listPane == .chapters {
                    chapterRows(player)
                } else if bookmarks.isEmpty, fromBook.isEmpty {
                    ContentUnavailableView("No bookmarks", systemImage: "bookmark",
                                           description: Text("Tap the bookmark button while listening to keep a moment."))
                } else {
                    List {
                        ForEach(bookmarks, id: \.id) { row in
                            Button {
                                player.seek(to: AudioLocator.positionMs(row.locator) ?? 0)
                                showChapters = false
                            } label: {
                                markRow(row, ms: AudioLocator.positionMs(row.locator) ?? 0)
                            }
                            .buttonStyle(.plain)
                            .swipeActions {
                                Button("Remove", role: .destructive) { remove(row) }
                                Button("Name") { name(row) }
                            }
                            .contextMenu {
                                Button("Name", systemImage: "pencil") { name(row) }
                                Button("Remove", systemImage: "trash", role: .destructive) { remove(row) }
                            }
                        }
                        if !fromBook.isEmpty {
                            Section("Kept while reading") {
                                ForEach(fromBook) { mark in
                                    Button {
                                        player.seek(to: mark.ms ?? 0)
                                        showChapters = false
                                    } label: {
                                        markRow(mark.row, ms: mark.ms ?? 0)
                                    }
                                    .buttonStyle(.plain)
                                }
                            }
                        }
                    }
                }
            }
            .task { if let edition = player.book?.edition { fromBook = await model.twinMarks(for: edition) } }
            .alert("Name this bookmark", isPresented: Binding(get: { naming != nil }, set: { if !$0 { naming = nil } })) {
                TextField("Name", text: $newName)
                Button("Save") {
                    guard var row = naming else { return }
                    let name = newName.trimmingCharacters(in: .whitespacesAndNewlines)
                    row.text = name.isEmpty ? nil : name
                    model.saveAnnotation(row)
                }
                Button("Cancel", role: .cancel) {}
            }
            .inlineTitle()
            .toolbar {
                ToolbarItem(placement: .principal) {
                    Picker("Show", selection: $listPane) {
                        ForEach(ListPane.allCases, id: \.self) { Text($0.rawValue).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    .frame(maxWidth: 300)
                }
                ToolbarItem(placement: .confirmationAction) { Button("Done") { showChapters = false } }
            }
        }
        #if os(macOS)
        .frame(minWidth: 380, minHeight: 480)
        #endif
    }

    @ViewBuilder
    private func chapterRows(_ player: AudioPlayer) -> some View {
        if player.chapters.isEmpty {
            ContentUnavailableView("No chapters", systemImage: "list.bullet", description: Text("This audiobook has no chapter marks."))
        } else {
            ScrollViewReader { proxy in
                List(Array(player.chapters.enumerated()), id: \.offset) { i, chapter in
                    Button {
                        player.seek(to: chapter.startMs ?? 0)
                        showChapters = false
                    } label: {
                        HStack {
                            Text(chapter.title ?? "Chapter \(i + 1)")
                                .fontWeight(i == player.currentChapterIndex ? .semibold : .regular)
                                .padding(.leading, CGFloat(chapter.level ?? 0) * 14)
                            Spacer()
                            Text((chapter.startMs ?? 0).clockText).monospacedDigit().foregroundStyle(.secondary)
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .listRowBackground(i == player.currentChapterIndex ? Color.accentColor.opacity(0.12) : nil)
                    .id(i)
                }
                .onAppear { if let i = player.currentChapterIndex { proxy.scrollTo(i, anchor: .center) } }
            }
        }
    }
}
