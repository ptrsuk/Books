import BooksCore
import SwiftUI
import UserNotifications

/// Says until when a copy signed with a free Apple account opens, and offers to remind.
struct ExpirySection: View {
    @AppStorage(ExpiryReminder.key) private var reminds = false
    @State private var refused = false

    var body: some View {
        if let date = AppExpiry.date {
            Section {
                LabeledContent("Works until", value: date.formatted(.dateTime.weekday(.wide).day().month().hour().minute()))
                Toggle("Remind me the day before", isOn: $reminds)
                    .onChange(of: reminds) { _, on in
                        Task {
                            refused = await !ExpiryReminder.set(on)
                            if refused { reminds = false }
                        }
                    }
            } header: {
                Text("This copy")
            } footer: {
                Text(refused ? "Notifications are turned off for Earmark in this device's Settings."
                    : "Apps installed with a free Apple account stop opening after seven days. Installing it again keeps your books and places.")
            }
        }
    }
}

/// From two days before, on the home screen.
struct ExpiryNotice: View {
    var body: some View {
        if let date = AppExpiry.date, AppExpiry.isNear(date) {
            Label {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Earmark stops opening \(date, format: .relative(presentation: .named))").font(.subheadline.weight(.semibold))
                    Text("Plug this device into your Mac and install it again. Your books and places stay.").font(.footnote).foregroundStyle(.secondary)
                }
            } icon: {
                Image(systemName: "clock.badge.exclamationmark").foregroundStyle(.orange)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(16)
            .glassEffect(.regular, in: .rect(cornerRadius: 20))
            .accessibilityElement(children: .combine)
        }
    }
}

enum ExpiryReminder {
    static let key = "expiry.reminds"
    private static let id = "expiry"

    /// Whether it is as asked for now; false when notifications are not allowed.
    static func set(_ on: Bool) async -> Bool {
        let center = UNUserNotificationCenter.current()
        center.removePendingNotificationRequests(withIdentifiers: [id])
        guard on else { return true }
        guard (try? await center.requestAuthorization(options: [.alert, .sound])) == true else { return false }
        guard let date = AppExpiry.date, let when = AppExpiry.reminder(for: date) else { return true }
        let content = UNMutableNotificationContent()
        content.title = "Earmark stops opening tomorrow"
        content.body = "Plug this device into your Mac and install it again. Your books and places stay."
        let parts = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute], from: when)
        try? await center.add(UNNotificationRequest(identifier: id, content: content, trigger: UNCalendarNotificationTrigger(dateMatching: parts, repeats: false)))
        return true
    }

    /// After a new install the date is a new one.
    static func renew() {
        guard UserDefaults.standard.bool(forKey: key) else { return }
        Task { _ = await set(true) }
    }
}
