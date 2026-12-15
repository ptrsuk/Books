import SwiftUI
import WidgetKit

struct ContinueTimelineEntry: TimelineEntry {
    let date: Date
    let items: [ContinueEntry]

    static let sample = ContinueTimelineEntry(date: .now, items: [
        ContinueEntry(editionID: "a", workID: "a", title: "Pride and Prejudice", author: "Jane Austen",
                      isAudio: false, percent: 0.42, updatedAt: 0, cover: nil),
        ContinueEntry(editionID: "b", workID: "b", title: "The Wind in the Willows", author: "Kenneth Grahame",
                      isAudio: true, percent: 0.17, updatedAt: 0, cover: nil),
    ])
}

/// The app rewrites the shared list and asks for a reload whenever the
/// user's place changes, so the timeline is a single entry.
struct ContinueProvider: TimelineProvider {
    /// nil shows whatever is most recent; true or false keeps to audiobooks or books.
    let audio: Bool?

    private func items() -> [ContinueEntry] {
        ContinueShelf.load().filter { audio == nil || $0.isAudio == audio }
    }

    func placeholder(in context: Context) -> ContinueTimelineEntry { .sample }

    func getSnapshot(in context: Context, completion: @escaping (ContinueTimelineEntry) -> Void) {
        completion(context.isPreview ? .sample : ContinueTimelineEntry(date: .now, items: items()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<ContinueTimelineEntry>) -> Void) {
        completion(Timeline(entries: [ContinueTimelineEntry(date: .now, items: items())], policy: .never))
    }
}

private extension Color {
    /// The app's own accent. A widget's default tint is the system blue,
    /// whatever the asset catalogue's accent colour says.
    static let books = Color("AccentColor")
}

private struct Cover: View {
    let item: ContinueEntry

    var body: some View {
        Group {
            if let data = ContinueShelf.coverData(item), let image = UIImage(data: data) {
                Image(uiImage: image).resizable().aspectRatio(contentMode: .fill)
            } else {
                ZStack {
                    Rectangle().fill(Color.books.opacity(0.35))
                    Image(systemName: item.isAudio ? "headphones" : "book.closed.fill").font(.title3)
                }
            }
        }
        .aspectRatio(2.0 / 3.0, contentMode: .fit)
        .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
        .accessibilityHidden(true)
    }
}

private struct Empty: View {
    var body: some View {
        VStack(spacing: 6) {
            Image(systemName: "books.vertical").font(.title2).foregroundStyle(Color.books)
            Text("Nothing in progress").font(.footnote.weight(.semibold))
            Text("Open a book to see it here.").font(.caption2).foregroundStyle(.secondary)
        }
        .multilineTextAlignment(.center)
        .widgetURL(URL(string: "books://library"))
    }
}

struct ContinueWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: ContinueTimelineEntry

    var body: some View {
        if let first = entry.items.first {
            switch family {
            case .systemMedium: medium(first)
            case .accessoryRectangular: rectangular(first)
            case .accessoryCircular: circular(first)
            case .accessoryInline: inline(first)
            default: small(first)
            }
        } else {
            switch family {
            case .accessoryCircular: Image(systemName: "books.vertical").widgetURL(URL(string: "books://library"))
            case .accessoryInline, .accessoryRectangular: Text("No book in progress").widgetURL(URL(string: "books://library"))
            default: Empty()
            }
        }
    }

    private func verb(_ item: ContinueEntry) -> String { item.isAudio ? "Keep listening" : "Keep reading" }

    private func small(_ item: ContinueEntry) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .top) {
                Cover(item: item).frame(height: 64)
                Spacer()
                Image(systemName: item.isAudio ? "headphones" : "book").font(.footnote.weight(.semibold)).foregroundStyle(Color.books)
            }
            Spacer(minLength: 0)
            Text(item.title).font(.system(.footnote, design: .serif).weight(.semibold)).lineLimit(2)
            ProgressView(value: item.percent).tint(Color.books)
            Text("\(item.percentText) · \(verb(item))").font(.caption2).foregroundStyle(.secondary).lineLimit(1)
        }
        .widgetURL(item.link)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(verb(item)): \(item.title), \(item.percentText)")
    }

    private func medium(_ item: ContinueEntry) -> some View {
        HStack(spacing: 14) {
            Link(destination: item.link) {
                HStack(spacing: 12) {
                    Cover(item: item)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(verb(item)).font(.caption2.weight(.semibold)).textCase(.uppercase).foregroundStyle(.secondary)
                        Text(item.title).font(.system(.subheadline, design: .serif).weight(.semibold)).lineLimit(3)
                        Text(item.author).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                        Spacer(minLength: 0)
                        ProgressView(value: item.percent).tint(Color.books)
                        Text(item.percentText).font(.caption2).foregroundStyle(.secondary)
                    }
                }
            }
            .accessibilityLabel("\(verb(item)): \(item.title), \(item.percentText)")
            // Up to two more, as covers.
            let others = entry.items.dropFirst().prefix(2)
            if !others.isEmpty {
                VStack(spacing: 8) {
                    ForEach(Array(others)) { other in
                        Link(destination: other.link) { Cover(item: other) }
                            .accessibilityLabel("\(verb(other)): \(other.title), \(other.percentText)")
                    }
                }
                .frame(maxWidth: 44)
            }
        }
    }

    private func rectangular(_ item: ContinueEntry) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Label(verb(item), systemImage: item.isAudio ? "headphones" : "book").font(.caption2.weight(.semibold)).widgetAccentable()
            Text(item.title).font(.headline).lineLimit(1)
            ProgressView(value: item.percent)
        }
        .widgetURL(item.link)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(verb(item)): \(item.title), \(item.percentText)")
    }

    private func circular(_ item: ContinueEntry) -> some View {
        Gauge(value: item.percent) {
            Image(systemName: item.isAudio ? "headphones" : "book")
        }
        .gaugeStyle(.accessoryCircularCapacity)
        .widgetURL(item.link)
        .accessibilityLabel("\(verb(item)): \(item.title), \(item.percentText)")
    }

    private func inline(_ item: ContinueEntry) -> some View {
        Label("\(item.title) · \(item.percentText)", systemImage: item.isAudio ? "headphones" : "book")
            .widgetURL(item.link)
    }
}

struct ContinueWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "books.continue", provider: ContinueProvider(audio: nil)) { entry in
            ContinueWidgetView(entry: entry).containerBackground(.fill.tertiary, for: .widget)
        }
        .configurationDisplayName("Continue")
        .description("Carry on with whatever you were last reading or listening to.")
        .supportedFamilies(Self.families)
    }

    static var families: [WidgetFamily] {
        #if targetEnvironment(macCatalyst)
        [.systemSmall, .systemMedium]
        #else
        [.systemSmall, .systemMedium, .accessoryRectangular, .accessoryCircular, .accessoryInline]
        #endif
    }
}

struct ContinueReadingWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "books.continue.reading", provider: ContinueProvider(audio: false)) { entry in
            ContinueWidgetView(entry: entry).containerBackground(.fill.tertiary, for: .widget)
        }
        .configurationDisplayName("Continue Reading")
        .description("The book you were last reading, at your place.")
        .supportedFamilies(ContinueWidget.families)
    }
}

struct ContinueListeningWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "books.continue.listening", provider: ContinueProvider(audio: true)) { entry in
            ContinueWidgetView(entry: entry).containerBackground(.fill.tertiary, for: .widget)
        }
        .configurationDisplayName("Continue Listening")
        .description("The audiobook you were last listening to.")
        .supportedFamilies(ContinueWidget.families)
    }
}

@main
struct BooksWidgetBundle: WidgetBundle {
    var body: some Widget {
        ContinueWidget()
        ContinueReadingWidget()
        ContinueListeningWidget()
    }
}
