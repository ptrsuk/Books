import BooksCore
import SwiftUI

/// The last year, a square for each day, the darker the longer it was read.
struct YearView: View {
    let year: YearCalendar
    private static let side: CGFloat = 13, gap: CGFloat = 3

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(alignment: .top, spacing: Self.gap) {
                    ForEach(Array(year.weeks.enumerated()), id: \.offset) { index, week in column(index, week) }
                }
                .padding(.vertical, 2)
            }
            .defaultScrollAnchor(.trailing)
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
                .frame(width: Self.side, height: 14, alignment: .leading)
            ForEach(0..<week.count, id: \.self) { day in
                if let one = week[day] { square(one.depth) } else { Color.clear.frame(width: Self.side, height: Self.side) }
            }
        }
    }

    private func square(_ depth: Int) -> some View {
        RoundedRectangle(cornerRadius: 3, style: .continuous)
            .fill(depth == 0 ? Color.secondary.opacity(0.15) : Color.accentColor.opacity([0, 0.3, 0.5, 0.75, 1][depth]))
            .frame(width: Self.side, height: Self.side)
    }
}
