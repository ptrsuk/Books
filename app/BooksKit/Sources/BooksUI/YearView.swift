import BooksCore
import SwiftUI

/// The last year, a square for each day, the darker the longer it was read.
struct YearView: View {
    let year: YearCalendar
    private static let gap: CGFloat = 3
    @State private var width: CGFloat = 0

    /// All of it in one row, or on a phone in two. It always fits: a row that
    /// scrolled sideways would take the swipe that leads to the next screen.
    private var inARow: Int {
        let count: Int = max(1, year.weeks.count)
        return width >= 560 ? count : (count + 1) / 2
    }
    private var side: CGFloat {
        let columns = CGFloat(inARow)
        let room: CGFloat = width - Self.gap * (columns - 1)
        return min(18, max(4, (room / columns).rounded(.down)))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 8) {
                ForEach(Array(stride(from: 0, to: year.weeks.count, by: inARow)), id: \.self) { first in
                    HStack(alignment: .top, spacing: Self.gap) {
                        ForEach(first..<min(first + inARow, year.weeks.count), id: \.self) { column($0, year.weeks[$0]) }
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
            HStack(spacing: Self.gap) {
                Text("Less")
                ForEach(0..<5, id: \.self) { square($0) }
                Text("More")
                Spacer()
                Text(days)
            }
            .font(.caption).foregroundStyle(.secondary)
        }
        .accessibilityElement()
        .accessibilityLabel("The last year")
        .accessibilityValue(days)
    }

    private var days: String { year.daysRead == 1 ? "1 day with a book" : "\(year.daysRead) days with a book" }

    private func column(_ index: Int, _ week: [YearCalendar.Square?]) -> some View {
        VStack(alignment: .leading, spacing: Self.gap) {
            // A month's name is wider than a week.
            Text(year.months[index].map { $0.formatted(.dateTime.month(.abbreviated)) } ?? " ")
                .font(.caption2).foregroundStyle(.secondary).fixedSize()
                .frame(width: side, height: 14, alignment: .leading)
            ForEach(0..<week.count, id: \.self) { day in
                if let one = week[day] { square(one.depth) } else { Color.clear.frame(width: side, height: side) }
            }
        }
    }

    private func square(_ depth: Int) -> some View {
        RoundedRectangle(cornerRadius: 3, style: .continuous)
            .fill(depth == 0 ? Color.secondary.opacity(0.15) : Color.accentColor.opacity([0, 0.3, 0.5, 0.75, 1][depth]))
            .frame(width: side, height: side)
    }
}
