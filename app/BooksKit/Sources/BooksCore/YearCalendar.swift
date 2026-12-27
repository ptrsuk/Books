import Foundation

/// The last year, a square for each day, in columns of a week.
public struct YearCalendar: Equatable, Sendable {
    public struct Square: Equatable, Identifiable, Sendable {
        public var day: String
        public var ms: Int64
        public var id: String { day }

        /// How deep its colour is, 0 to 4: set by the clock, so that a quiet month does not look like a busy one.
        public var depth: Int {
            let minutes = Double(ms) / 60_000
            return minutes < 1 ? 0 : minutes < 15 ? 1 : minutes < 30 ? 2 : minutes < 60 ? 3 : 4
        }
    }

    /// Seven to a week; nil before the year begins and after today.
    public private(set) var weeks: [[Square?]] = []
    /// The month that begins in a week, as its first day, for a name over it.
    public private(set) var months: [Int: Date] = [:]
    public private(set) var daysRead = 0

    /// - Parameter times: what was read and listened to, by day.
    public init(times: [String: Int64], today: Date, days: Int = 365, calendar: Calendar = .current) {
        let end = calendar.startOfDay(for: today)
        // Noon, so that a day of 23 hours is still one day further on.
        guard let noon = calendar.date(byAdding: .hour, value: 12, to: end), let start = calendar.date(byAdding: .day, value: -(days - 1), to: noon) else { return }
        let lead = (calendar.component(.weekday, from: start) - calendar.firstWeekday + 7) % 7
        var cells: [Square?] = Array(repeating: nil, count: lead)
        for index in 0..<days {
            guard let date = calendar.date(byAdding: .day, value: index, to: start) else { continue }
            let c = calendar.dateComponents([.year, .month, .day], from: date)
            let name = String(format: "%04d-%02d-%02d", c.year ?? 1970, c.month ?? 1, c.day ?? 1)
            if c.day == 1 { months[cells.count / 7] = date }
            let square = Square(day: name, ms: times[name] ?? 0)
            if square.depth > 0 { daysRead += 1 }
            cells.append(square)
        }
        while cells.count % 7 != 0 { cells.append(nil) }
        weeks = stride(from: 0, to: cells.count, by: 7).map { Array(cells[$0..<($0 + 7)]) }
    }
}
