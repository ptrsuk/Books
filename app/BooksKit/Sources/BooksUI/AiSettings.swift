import BooksCore
import SwiftUI

/// Administrators: the AI service behind people, story and questions.
struct AiSettingsView: View {
    @Environment(AppModel.self) private var model
    @State private var about: AiAbout?
    @State private var problem: String?
    @State private var books: [AiBook] = []
    @State private var setting = false
    @State private var turningOff = false
    @State private var usage: AiUsage?

    var body: some View {
        BookForm {
            if let about {
                Section {
                    if let set = about.settings {
                        LabeledContent("Service", value: AiProvider(rawValue: set.provider)?.title ?? set.provider)
                        LabeledContent("Model", value: set.model)
                        Button("Change") { setting = true }
                        Button("Turn off", role: .destructive) { turningOff = true }
                    } else {
                        Button("Set up", systemImage: "sparkles") { setting = true }
                    }
                } footer: {
                    Text(about.settings == nil
                         ? "Select a name to see who it is, get a reminder of the story so far, and ask questions, without spoilers. It needs an AI service: one online, with a key of your own, or one at home."
                         : "The text of a book goes to \(about.host ?? "the service") when it is prepared, or when somebody asks about it.")
                }
                if let set = about.settings {
                    let provider = AiProvider(rawValue: set.provider)
                    let plan = about.plan ?? .unknown
                    Section {
                        LabeledContent("Plan", value: plan.title)
                    } footer: { Text(plan.about(provider)) }
                    used(set, plan, provider)
                    Section("Books") {
                        if books.isEmpty {
                            Text("No book has been prepared yet. Open a book in the library and press Prepare. The server reads it once, and everybody has the people and the story.")
                                .foregroundStyle(.secondary)
                        }
                        ForEach(books) { book in
                            VStack(alignment: .leading, spacing: 4) {
                                Text(book.title?.isEmpty == false ? book.title! : "A book")
                                Text(line(book)).font(.footnote).foregroundStyle(.secondary)
                                if book.state.isWorking { ProgressView(value: Double(book.done), total: Double(max(1, book.total))) }
                            }
                            .accessibilityElement(children: .combine)
                        }
                    }
                }
            } else if let problem {
                ContentUnavailableView("Can't get the settings", systemImage: "wifi.slash", description: Text(problem))
            } else {
                ProgressView().frame(maxWidth: .infinity)
            }
        }
        .formStyle(.grouped)
        .navigationTitle("AI")
        .inlineTitle()
        .bookLook(model.bookInHand, faint: true)
        .task { await load() }
        .task(id: about?.settings != nil) {
            guard about?.settings != nil, let api = model.api else { return }
            repeat {
                if let found = try? await api.aiBooks() { books = found }
                if let found = try? await api.aiUsage() { usage = found }
                guard books.contains(where: \.state.isWorking) else { return }
                try? await Task.sleep(for: .seconds(5))
            } while !Task.isCancelled
        }
        .sheet(isPresented: $setting) {
            AiSetUpSheet(set: about?.settings, plan: about?.plan) { found in
                about = found
                Task { if let api = model.api, let used = try? await api.aiUsage() { usage = used } }
                model.learnAi(found)
            }
            .bookSheet(model.bookInHand)
            .environment(model)
        }
        .confirmationDialog("Turn this off and forget the key?", isPresented: $turningOff, titleVisibility: .visible) {
            Button("Turn off", role: .destructive, action: turnOff)
        } message: {
            Text("What was found in your books stays.")
        }
    }

    /// How much of it was used, when and what for.
    @ViewBuilder private func used(_ set: AiAbout.Settings, _ plan: AiPlan, _ provider: AiProvider?) -> some View {
        let month = usage?.month ?? set.spent
        Section {
            VStack(alignment: .leading, spacing: 4) {
                Text(month.amount)
                Text(month.line(plan: plan, limit: set.monthLimit)).font(.footnote).foregroundStyle(.secondary)
                if plan.isCharged, let limit = set.monthLimit, limit > 0 {
                    ProgressView(value: min(month.cost, limit), total: limit).accessibilityLabel("Spent of the month's limit")
                }
            }
            .accessibilityElement(children: .combine)
            if let usage {
                row("Today", usage.today)
                ForEach(usage.by, id: \.title) { row($0.title, $0) }
                let earlier = usage.months.filter { $0.month != set.spent.month }
                if !earlier.isEmpty {
                    DisclosureGroup("Earlier months") {
                        ForEach(earlier, id: \.month) { row(Self.name(ofMonth: $0.month ?? ""), $0) }
                    }
                }
                if let account = usage.account { Text(account.line(plan)).font(.footnote).foregroundStyle(.secondary) }
            }
            if let page = provider?.usagePage { Link("The bill and the limits, at the service", destination: page) }
        } header: { Text("Used this month") } footer: {
            Text("Counted by Burrow, for what it asked itself. Anything else that uses the same key is not in it. A day begins at midnight UTC.")
        }
    }

    private func row(_ title: String, _ sum: AiSum) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title)
            Text(sum.amount + (sum.cost > 0 ? ", \(dollarText(sum.cost))" : "")).font(.footnote).foregroundStyle(.secondary)
        }
        .accessibilityElement(children: .combine)
    }

    /// "2026-12" as "December 2026".
    private static func name(ofMonth month: String) -> String {
        let parts = month.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 2, let date = Calendar(identifier: .gregorian).date(from: DateComponents(year: parts[0], month: parts[1], day: 15)) else { return month }
        return date.formatted(.dateTime.month(.wide).year())
    }

    private func line(_ book: AiBook) -> String {
        switch book.state {
        case .done: return "Ready" + (book.took.map { ". \($0)" } ?? "")
        case .failed: return "Stopped: \(book.problem ?? "something went wrong")"
        case .queued, .running:
            if let problem = book.problem { return "Waiting: \(problem)" }
            return book.state == .queued && book.done == 0 ? "Waiting for its turn" : "Reading ahead, \(book.done) of \(book.total) parts"
        }
    }

    private func load() async {
        guard let api = model.api else { return }
        do {
            let found = try await api.ai()
            about = found
            model.learnAi(found)
        } catch APIError.server(404, _, _) {
            problem = "The server is from before this existed. Update it first."
        } catch {
            problem = error.localizedDescription
        }
    }

    private func turnOff() {
        guard let api = model.api else { return }
        Task {
            do {
                let found = try await api.setAi(AiDraft(provider: nil))
                about = found
                model.learnAi(found)
            } catch {
                model.alertMessage = error.localizedDescription
            }
        }
    }
}

private struct AiSetUpSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let set: AiAbout.Settings?
    let saved: (AiAbout) -> Void

    @State private var provider: AiProvider
    @State private var address: String
    @State private var key = ""
    @State private var models: [AiModel] = []
    @State private var looking = false
    @State private var chosen: String
    @State private var priceIn: String
    @State private var priceOut: String
    @State private var limit: String
    @State private var everyone: Bool
    @State private var plan: AiPlan?
    @State private var busy: Work?
    @State private var problem: String?
    @State private var tested: AiTest?

    private enum Work { case test, save }

    init(set: AiAbout.Settings?, plan: AiPlan?, saved: @escaping (AiAbout) -> Void) {
        self.set = set
        self.saved = saved
        _provider = State(initialValue: set.flatMap { AiProvider(rawValue: $0.provider) } ?? .google)
        _address = State(initialValue: set?.baseURL ?? "")
        _chosen = State(initialValue: set?.model ?? "")
        _priceIn = State(initialValue: Self.text(set?.priceIn))
        _priceOut = State(initialValue: Self.text(set?.priceOut))
        _limit = State(initialValue: Self.text(set?.monthLimit))
        _everyone = State(initialValue: set?.everyone ?? true)
        _plan = State(initialValue: plan == .free || plan == .paid ? plan : nil)
    }

    private static func text(_ number: Double?) -> String { number.map { $0.formatted(.number.grouping(.never).precision(.fractionLength(0...4)).locale(Locale(identifier: "en_US_POSIX"))) } ?? "" }
    /// An amount as people type it, "$5" too.
    private static func number(_ text: String) -> Double? {
        let bare = text.replacingOccurrences(of: #"\$|usd|dollars?|\s"#, with: "", options: [.regularExpression, .caseInsensitive])
        return Double(bare.replacingOccurrences(of: ",", with: ".")).flatMap { $0.isFinite ? $0 : nil }
    }
    private static func trimmed(_ text: String) -> String { text.trimmingCharacters(in: .whitespacesAndNewlines) }

    /// The server already has a key for this very service.
    private var hasKey: Bool {
        guard let set, set.provider == provider.rawValue, set.hasKey else { return false }
        return provider.address == nil || (set.baseURL ?? "") == Self.trimmed(address)
    }
    private var isReady: Bool { provider.address != nil ? !Self.trimmed(address).isEmpty : !Self.trimmed(key).isEmpty || hasKey }
    private var hasPrices: Bool { Self.number(priceIn) != nil && Self.number(priceOut) != nil }

    /// Nothing is charged, so there is nothing to price or to limit.
    private var isFree: Bool { provider.isHome || provider.hasPlans && plan == .free }

    private var draft: AiDraft {
        var draft = AiDraft(provider: provider)
        draft.baseURL = provider.address == nil ? nil : Self.trimmed(address)
        // Left out, the server uses the key it has.
        draft.key = Self.trimmed(key).isEmpty && hasKey ? nil : Self.trimmed(key)
        draft.model = Self.trimmed(chosen)
        draft.priceIn = provider.isHome ? 0 : Self.number(priceIn)
        draft.priceOut = provider.isHome ? 0 : Self.number(priceOut)
        draft.monthLimit = isFree ? nil : Self.number(limit)
        draft.everyone = everyone
        draft.plan = provider.hasPlans ? plan : nil
        return draft
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Picker("Service", selection: $provider) {
                        ForEach(AiProvider.allCases) { Text($0.title).tag($0) }
                    }
                } footer: { Text(provider.about) }
                if let example = provider.address {
                    Section {
                        TextField(example, text: $address).autocorrectionDisabled()
                            #if os(iOS)
                            .textInputAutocapitalization(.never).keyboardType(.URL)
                            #endif
                    } header: { Text("Address") } footer: {
                        Text("As the Burrow server reaches it, so not “localhost” when that runs in Docker.")
                    }
                }
                if !provider.isHome {
                    Section {
                        SecureField(hasKey ? "The key you gave before" : provider.address != nil ? "If it needs one" : "Paste it here", text: $key)
                        if let page = provider.keys { Link("Get a key", destination: page) }
                    } header: { Text("Key") } footer: { Text("Kept on your server and never shown again.") }
                }
                if provider.hasPlans {
                    Section {
                        Picker("Plan the key is on", selection: $plan) {
                            Text("Choose").tag(AiPlan?.none)
                            Text("Free").tag(AiPlan?.some(.free))
                            Text("Paid").tag(AiPlan?.some(.paid))
                        }
                    } footer: {
                        Text("Google does not tell Burrow which it is. If you never set up billing there, it is the free one.")
                    }
                }
                Section {
                    if models.isEmpty {
                        TextField(looking ? "Looking…" : "Shows once the rest is filled in", text: $chosen).autocorrectionDisabled()
                            #if os(iOS)
                            .textInputAutocapitalization(.never)
                            #endif
                    } else {
                        Picker("Model", selection: Binding(get: { chosen }, set: { choose($0) })) {
                            let good = models.filter(\.recommended)
                            if !good.isEmpty { Section("Good for this, and cheap") { ForEach(good) { Text(name($0)).tag($0.id) } } }
                            Section("All") { ForEach(models.filter { !$0.recommended }) { Text(name($0)).tag($0.id) } }
                        }
                        .pickerStyle(.navigationLink)
                    }
                } header: { Text("Model") }
                if !isFree {
                    Section {
                        if provider != .openrouter {
                            amount("$ per million tokens in", $priceIn)
                            amount("$ per million tokens out", $priceOut)
                        }
                        amount("Most in a month, in $", $limit, empty: "No limit")
                    } header: { Text("Spending") } footer: {
                        Text(provider == .openrouter || hasPrices
                             ? "Counted by Burrow from the price of the model. A novel costs a few cents to prepare with the models suggested here."
                             : "A limit needs the two prices above, to count with.")
                    }
                }
                Section {
                    Toggle("Everyone here may use it", isOn: $everyone)
                } footer: { Text("Off, only administrators can prepare books and ask questions.") }
                Section {
                    Button { run(.test) } label: {
                        HStack {
                            Text(busy == .test ? "Testing…" : "Test")
                            if busy == .test { Spacer(); ProgressView() }
                        }
                    }
                    .disabled(!isReady || chosen.isEmpty || busy != nil)
                    if let tested {
                        Label("It works: \(tested.summary) (\(tested.names.joined(separator: ", "))\(tested.used.map { "; \($0.line)" } ?? ""))", systemImage: "checkmark.circle").foregroundStyle(.green)
                    }
                    if let problem { Label(problem, systemImage: "exclamationmark.triangle").foregroundStyle(.red) }
                }
            }
            .formStyle(.grouped)
            .navigationTitle("AI service")
            .inlineTitle()
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { run(.save) }.disabled(!isReady || chosen.isEmpty || busy != nil)
                }
            }
            .onChange(of: provider) { _, next in
                let was = next.rawValue == set?.provider ? set : nil
                key = ""
                plan = nil
                address = was?.baseURL ?? ""
                chosen = was?.model ?? ""
                priceIn = Self.text(was?.priceIn)
                priceOut = Self.text(was?.priceOut)
                models = []
            }
            // The models show by themselves once there is a key or an address to ask with.
            .task(id: [provider.rawValue, address, key]) { await look() }
        }
    }

    private func amount(_ title: String, _ text: Binding<String>, empty: String = "0.00") -> some View {
        LabeledContent(title) {
            TextField(empty, text: text).multilineTextAlignment(.trailing)
                #if os(iOS)
                .keyboardType(.decimalPad)
                #endif
                .accessibilityLabel(title)
        }
    }

    private func name(_ model: AiModel) -> String {
        guard let low = model.priceIn, let high = model.priceOut, low > 0 || high > 0 else { return model.name }
        return "\(model.name) · $\(Self.text(low)) / $\(Self.text(high))"
    }

    private func choose(_ id: String) {
        guard id != chosen else { return }
        chosen = id
        tested = nil
        let found = models.first { $0.id == id }
        priceIn = Self.text(found?.priceIn)
        priceOut = Self.text(found?.priceOut)
    }

    private func look() async {
        models = []
        problem = nil
        tested = nil
        guard isReady, let api = model.api else { return }
        try? await Task.sleep(for: .milliseconds(700))
        guard !Task.isCancelled else { return }
        looking = true
        defer { looking = false }
        do {
            let found = try await api.aiModels(draft)
            guard !Task.isCancelled else { return }
            models = found
            if !found.contains(where: { $0.id == chosen }), let first = found.first(where: \.recommended) ?? found.first { choose(first.id) }
        } catch {
            if !Task.isCancelled { problem = error.localizedDescription }
        }
    }

    private func run(_ work: Work) {
        guard let api = model.api else { return }
        problem = nil
        tested = nil
        // What cannot be read must not quietly turn into "no limit".
        if !provider.isHome, [priceIn, priceOut, limit].contains(where: { !Self.trimmed($0).isEmpty && Self.number($0) == nil }) {
            problem = "Write prices and the limit as plain numbers, such as 5 or 0.25."
            return
        }
        if work == .save, provider.hasPlans, plan == nil {
            problem = "Choose the plan the key is on, so that what is shown as spent is right."
            return
        }
        busy = work
        Task {
            defer { busy = nil }
            do {
                switch work {
                case .test: tested = try await api.testAi(draft)
                case .save:
                    saved(try await api.setAi(draft))
                    dismiss()
                }
            } catch {
                problem = error.localizedDescription
            }
        }
    }
}
