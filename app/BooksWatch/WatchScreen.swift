import SwiftUI

struct WatchScreen: View {
    @Environment(Phone.self) private var phone
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        NavigationStack {
            Group {
                if let state = phone.state, state.signedIn {
                    if let playing = state.playing {
                        NowPlaying(playing: playing, cover: state.cover, others: state.going)
                    } else {
                        GoingList(items: state.going)
                    }
                } else if phone.state != nil {
                    ContentUnavailableView("Sign in on your iPhone", systemImage: "iphone",
                                           description: Text("Open Earmark there and connect to your server."))
                } else {
                    ContentUnavailableView("Open Earmark on your iPhone", systemImage: "headphones",
                                           description: Text("Your audiobooks appear here."))
                }
            }
            .safeAreaInset(edge: .bottom) {
                if phone.outOfReach {
                    Label("iPhone out of reach", systemImage: "iphone.slash")
                        .font(.caption2).foregroundStyle(.secondary)
                }
            }
        }
        .onChange(of: scenePhase) { if scenePhase == .active { phone.ask(.look) } }
    }
}

/// The open book: what it says on the phone's player, and its buttons.
private struct NowPlaying: View {
    @Environment(Phone.self) private var phone
    let playing: WatchState.Playing
    let cover: Data?
    let others: [WatchState.Item]
    @State private var choosingSleep = false

    var body: some View {
        VStack(spacing: 6) {
            VStack(spacing: 1) {
                Text(playing.title).font(.headline).lineLimit(1)
                if let chapter = playing.chapter {
                    Text(chapter).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
                }
            }
            TimelineView(.periodic(from: .now, by: 1)) { now in
                VStack(spacing: 2) {
                    ProgressView(value: playing.part(at: now.date))
                    Text("\(playing.timeLeft(at: now.date)) left")
                        .font(.caption2).monospacedDigit().foregroundStyle(.secondary)
                }
            }
            HStack {
                button("gobackward.15", "Back 15 seconds", .back)
                button(playing.isPlaying ? "pause.fill" : "play.fill", playing.isPlaying ? "Pause" : "Play",
                       playing.isPlaying ? .pause : .play)
                    .font(.title2)
                button("goforward.30", "Forward 30 seconds", .forward)
            }
            HStack {
                button("backward.end.fill", "Previous chapter", .previousChapter)
                Button { choosingSleep = true } label: {
                    Image(systemName: sleeps ? "moon.fill" : "moon").frame(maxWidth: .infinity)
                }
                .accessibilityLabel("Sleep timer")
                button("forward.end.fill", "Next chapter", .nextChapter)
            }
            .font(.footnote)
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 4)
        .containerBackground(for: .navigation) {
            if let cover, let image = UIImage(data: cover) {
                Image(uiImage: image).resizable().scaledToFill().blur(radius: 12).opacity(0.35)
            } else {
                Color.black
            }
        }
        .toolbar {
            ToolbarItem(placement: .topBarLeading) {
                NavigationLink { GoingList(items: others) } label: {
                    Label("Audiobooks", systemImage: "list.bullet")
                }
            }
        }
        .confirmationDialog("Sleep timer", isPresented: $choosingSleep) {
            ForEach([15, 30, 45, 60], id: \.self) { minutes in
                Button("\(minutes) minutes") { phone.ask(.sleep(minutes)) }
            }
            Button("End of chapter") { phone.ask(.sleepAtChapterEnd) }
            if sleeps { Button("Turn off", role: .destructive) { phone.ask(.sleep(nil)) } }
        }
    }

    private var sleeps: Bool { playing.sleepAt != nil || playing.sleepsAtChapterEnd }

    private func button(_ image: String, _ label: String, _ command: WatchCommand) -> some View {
        Button { phone.ask(command) } label: {
            Image(systemName: image).frame(maxWidth: .infinity, minHeight: 30).contentShape(.rect)
        }
        .accessibilityLabel(label)
    }
}

private struct GoingList: View {
    @Environment(Phone.self) private var phone
    @Environment(\.dismiss) private var dismiss
    let items: [WatchState.Item]

    var body: some View {
        List(items) { item in
            Button {
                phone.ask(.open(item.id))
                dismiss()
            } label: {
                VStack(alignment: .leading) {
                    Text(item.title).lineLimit(2)
                    Text("\(item.percent)% · \(item.author)").font(.caption2).foregroundStyle(.secondary).lineLimit(1)
                }
            }
        }
        .overlay {
            if items.isEmpty {
                ContentUnavailableView("Nothing in progress", systemImage: "headphones",
                                       description: Text("Audiobooks you have started appear here."))
            }
        }
        .navigationTitle("Listen")
    }
}
