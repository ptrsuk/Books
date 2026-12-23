import BooksCore
import Charts
import SwiftUI

/// How much the user has read and listened lately, from the server's sums.
struct StatsView: View {
    @Environment(AppModel.self) private var model
    @State private var stats: ReadingStats?
    @State private var loaded = false

    private static let span = 30

    var body: some View {
        Form {
            if let stats {
                Section {
                    LabeledContent("Today", value: Self.time(today(stats)))
                    LabeledContent("Last 7 days", value: Self.time(lastWeek(stats)))
                    LabeledContent("Last \(Self.span) days", value: Self.time(stats.total.readMs + stats.total.listenMs))
                    if let streak = stats.streak {
                        LabeledContent("Streak", value: Self.days(streak.current))
                        LabeledContent("Longest streak", value: Self.days(streak.longest))
                    }
                }
                if stats.days.isEmpty {
                    Section {
                        Text("Nothing read or listened to in the last \(Self.span) days. Time is counted while a book is open and pages are turning, or while an audiobook is playing.")
                            .foregroundStyle(.secondary)
                    }
                } else {
                    Section("Each day") {
                        chart(stats)
                            .frame(height: 180)
                            .padding(.vertical, 6)
                            .accessibilityLabel("Time each day for the last \(Self.span) days")
                            .accessibilityValue("Reading \(Self.time(stats.total.readMs)), listening \(Self.time(stats.total.listenMs))")
                    }
                    Section("Books") {
                        ForEach(Array(stats.books.enumerated()), id: \.offset) { _, book in
                            LabeledContent {
                                Text(Self.time(book.readMs + book.listenMs)).monospacedDigit()
                            } label: {
                                Text(book.title ?? "A book no longer in the library")
                                if book.readMs > 0, book.listenMs > 0 {
                                    Text("Read \(Self.time(book.readMs)), listened \(Self.time(book.listenMs))")
                                }
                            }
                        }
                    }
                }
            } else if loaded {
                ContentUnavailableView("Stats need the server", systemImage: "wifi.slash",
                                       description: Text("Reading time is added up on the server. Try again when it can be reached."))
            } else {
                ProgressView().frame(maxWidth: .infinity)
            }
        }
        .formStyle(.grouped)
        .navigationTitle("Reading stats")
        .inlineTitle()
        .task { await load() }
        .refreshable { await load() }
    }

    private func load() async {
        stats = await model.stats(days: Self.span)
        loaded = true
    }

    private struct Bar: Identifiable {
        let date: Date
        let kind: String
        let minutes: Double
        var id: String { "\(date.timeIntervalSince1970)\(kind)" }
    }

    private func chart(_ stats: ReadingStats) -> some View {
        let parser = DateFormatter()
        parser.calendar = Calendar(identifier: .gregorian)
        parser.locale = Locale(identifier: "en_US_POSIX")
        parser.dateFormat = "yyyy-MM-dd"
        let bars = stats.days.flatMap { day -> [Bar] in
            guard let date = parser.date(from: day.day) else { return [] }
            return [Bar(date: date, kind: "Reading", minutes: Double(day.readMs) / 60_000),
                    Bar(date: date, kind: "Listening", minutes: Double(day.listenMs) / 60_000)]
        }
        let end = Calendar.current.startOfDay(for: Date())
        let start = Calendar.current.date(byAdding: .day, value: -(Self.span - 1), to: end) ?? end
        return Chart(bars) { bar in
            BarMark(x: .value("Day", bar.date, unit: .day), y: .value("Minutes", bar.minutes))
                .foregroundStyle(by: .value("Kind", bar.kind))
        }
        .chartXScale(domain: start...(Calendar.current.date(byAdding: .day, value: 1, to: end) ?? end))
        // Far enough from the right-hand edge for the last date to be read whole.
        .chartXAxis {
            AxisMarks(values: [2, 9, 16, 23].compactMap { Calendar.current.date(byAdding: .day, value: $0, to: start) }) {
                AxisGridLine()
                AxisValueLabel(format: .dateTime.month(.abbreviated).day())
            }
        }
        .chartYAxisLabel("minutes")
    }

    private func today(_ stats: ReadingStats) -> Int64 {
        let today = SessionTracker.dayText(Date())
        return stats.days.first { $0.day == today }.map { $0.readMs + $0.listenMs } ?? 0
    }

    private func lastWeek(_ stats: ReadingStats) -> Int64 {
        let from = SessionTracker.dayText(Calendar.current.date(byAdding: .day, value: -6, to: Date()) ?? Date())
        return stats.days.filter { $0.day >= from }.reduce(0) { $0 + $1.readMs + $1.listenMs }
    }

    static func time(_ ms: Int64) -> String {
        let minutes = Int((Double(ms) / 60_000).rounded())
        if minutes < 1 { return ms > 0 ? "Under a minute" : "None" }
        if minutes < 60 { return minutes == 1 ? "1 minute" : "\(minutes) minutes" }
        let hours = minutes / 60, rest = minutes % 60
        return rest == 0 ? "\(hours) hr" : "\(hours) hr \(rest) min"
    }

    static func days(_ count: Int) -> String { count == 1 ? "1 day" : "\(count) days" }
}
