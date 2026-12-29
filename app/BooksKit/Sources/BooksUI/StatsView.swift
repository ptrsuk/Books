import BooksCore
import Charts
import SwiftUI

/// How much the user has read and listened lately, from the server's sums.
struct StatsView: View {
    @Environment(AppModel.self) private var model
    @State private var stats: ReadingStats?
    @State private var year: YearCalendar?
    @State private var loaded = false
    @State private var goalFailed = false

    private static let span = 30

    var body: some View {
        BookForm {
            if let stats {
                Section {
                    LabeledContent("Today", value: Self.time(today(stats)))
                    LabeledContent("Last 7 days", value: Self.time(lastWeek(stats)))
                    LabeledContent("Last \(Self.span) days", value: Self.time(stats.total.readMs + stats.total.listenMs))
                    if let streak = stats.streak {
                        LabeledContent("Streak", value: Self.days(streak.current))
                        LabeledContent("Longest streak", value: Self.days(streak.longest))
                    }
                    if let words = stats.total.wordsAMinute { LabeledContent("Reading speed", value: "\(words) words a minute") }
                }
                if let goals = stats.goals { goalsSection(goals) }
                if let year, year.daysRead > 0 {
                    Section("The last year") { YearView(year: year).padding(.vertical, 6) }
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
        .bookLook(model.bookInHand, faint: true)
        .task { await load() }
        .refreshable { await load() }
    }

    private func goalsSection(_ goals: ReadingGoals) -> some View {
        Section {
            goalRow(goals.dayText, part: goals.dayPart, title: "Each day", value: goals.minutesADay,
                    choices: [5, 10, 15, 20, 30, 45, 60, 90, 120], unit: "minutes") { set($0, goals.booksAYear) }
            goalRow(goals.yearText, part: goals.yearPart, title: "This year", value: goals.booksAYear,
                    choices: [3, 6, 10, 12, 20, 25, 30, 40, 52, 75, 100], unit: "books") { set(goals.minutesADay, $0) }
        } header: {
            Text("Goals")
        } footer: {
            if goalFailed { Text("The goal was not saved: the server cannot be reached.") }
        }
    }

    private func goalRow(_ text: String, part: Double, title: String, value: Int?, choices: [Int], unit: String,
                         change: @escaping (Int?) -> Void) -> some View {
        Picker(selection: Binding(get: { value }, set: change)) {
            Text("No goal").tag(Int?.none)
            ForEach(Array(Set(choices + [value].compactMap { $0 })).sorted(), id: \.self) { Text("\($0) \(unit)").tag(Int?.some($0)) }
        } label: {
            HStack(spacing: 12) {
                ZStack {
                    Circle().stroke(.quaternary, lineWidth: 4)
                    Circle().trim(from: 0, to: part).stroke(Color.accentColor, style: .init(lineWidth: 4, lineCap: .round)).rotationEffect(.degrees(-90))
                }
                .frame(width: 30, height: 30)
                .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                    Text(text).font(.footnote).foregroundStyle(.secondary)
                }
            }
        }
    }

    private func set(_ minutes: Int?, _ books: Int?) {
        let before = stats
        stats?.goals?.minutesADay = minutes
        stats?.goals?.booksAYear = books
        Task {
            goalFailed = await !model.setGoals(minutesADay: minutes, booksAYear: books)
            // How many days meet a new goal is for the server to say.
            if goalFailed { stats = before } else { await load() }
        }
    }

    private func load() async {
        stats = await model.stats(days: Self.span)
        loaded = true
        guard let all = await model.stats(days: 365) else { return }
        year = YearCalendar(times: Dictionary(all.days.map { ($0.day, $0.readMs + $0.listenMs) }, uniquingKeysWith: +), today: Date())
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
