#if os(iOS)
import BooksCore
import SwiftUI
import UIKit

/// Hosts Readium's page view controller.
private struct NavigatorHost: UIViewControllerRepresentable {
    let controller: UIViewController

    func makeUIViewController(context: Context) -> UIViewController { controller }
    func updateUIViewController(_ controller: UIViewController, context: Context) {}
}

/// The reader: the book full screen, with controls that appear on a tap.
struct ReaderScreen: View {
    @Environment(AppModel.self) private var model
    @Environment(\.colorScheme) private var colorScheme
    let reading: AppModel.Reading

    @State private var reader: ReaderModel?
    @State private var showContents = false
    @State private var showSettings = false

    var body: some View {
        ZStack {
            if let reader {
                SwiftUI.Color(reader.pageBackground).ignoresSafeArea()
                switch reader.state {
                case .opening:
                    ProgressView()
                case .failed(let message):
                    ContentUnavailableView {
                        Label("Can't open this book", systemImage: "exclamationmark.triangle")
                    } description: {
                        Text(message)
                    } actions: {
                        Button("Close") { close() }.buttonStyle(.glassProminent)
                    }
                case .ready:
                    if let navigator = reader.navigator {
                        NavigatorHost(controller: navigator)
                            .ignoresSafeArea()
                    }
                    controls(reader)
                }
            }
        }
        .statusBarHidden(reader?.showControls == false)
        .persistentSystemOverlays(reader?.showControls == false ? .hidden : .automatic)
        .preferredColorScheme(reader.map { $0.settings.theme == .auto ? nil : ($0.pageIsDark ? .dark : .light) } ?? nil)
        .task {
            guard reader == nil else { return }
            let editionID = reading.edition.id
            let created = ReaderModel(editionID: editionID, file: reading.file) { [weak model] locator, percent, finished in
                model?.saveProgress(editionID: editionID, locator: locator, percent: percent, finished: finished)
            }
            created.systemIsDark = colorScheme == .dark
            reader = created
            await created.open(savedProgress: model.progress(reading.edition))
        }
        .onChange(of: colorScheme) { _, scheme in reader?.systemIsDark = scheme == .dark }
        .onDisappear { reader?.saveNow() }
        .sheet(isPresented: $showContents) {
            if let reader { ContentsList(reader: reader) }
        }
        .sheet(isPresented: $showSettings) {
            if let reader {
                ReaderSettingsView(reader: reader)
                    .presentationDetents([.medium, .large])
                    .presentationBackgroundInteraction(.enabled(upThrough: .medium))
            }
        }
        .alert("Jump to where you got to on another device?", isPresented: jumpBinding) {
            Button("Jump") {
                if let row = model.incomingProgress { reader?.jump(to: row) }
                model.clearIncomingProgress()
            }
            Button("Stay here", role: .cancel) { model.clearIncomingProgress() }
        } message: {
            if let row = model.incomingProgress {
                Text("Another device is \(Int((row.percent * 100).rounded()))% through this book.")
            }
        }
    }

    private var jumpBinding: Binding<Bool> {
        Binding(
            get: {
                guard let row = model.incomingProgress, row.editionID == reading.edition.id, let reader else { return false }
                // The same page, give or take, is not worth interrupting for.
                return abs(row.percent - reader.percent) > 0.01
            },
            set: { if !$0 { model.clearIncomingProgress() } }
        )
    }

    private func close() {
        reader?.saveNow()
        model.reading = nil
    }

    @ViewBuilder
    private func controls(_ reader: ReaderModel) -> some View {
        VStack {
            if reader.showControls {
                HStack(spacing: 12) {
                    Button(action: close) { Image(systemName: "chevron.down").frame(width: 28, height: 28) }
                        .accessibilityLabel("Close book")
                    Spacer()
                    Button { showContents = true } label: { Image(systemName: "list.bullet").frame(width: 28, height: 28) }
                        .accessibilityLabel("Contents")
                        .disabled(reader.contents.isEmpty)
                    Button { showSettings = true } label: { Image(systemName: "textformat.size").frame(width: 28, height: 28) }
                        .accessibilityLabel("Text settings")
                }
                .buttonStyle(.glass)
                .buttonBorderShape(.circle)
                .padding(.horizontal)
                .transition(.move(edge: .top).combined(with: .opacity))
            }
            Spacer()
            if reader.showControls {
                VStack(spacing: 2) {
                    Text(reader.chapterTitle ?? reading.work.title).font(.caption.weight(.semibold)).lineLimit(1)
                    Text("\(Int((reader.percent * 100).rounded()))% read").font(.caption2).foregroundStyle(.secondary).monospacedDigit()
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 8)
                .glassEffect()
                .padding(.bottom, 4)
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .animation(.easeInOut(duration: 0.2), value: reader.showControls)
    }
}

private struct ContentsList: View {
    let reader: ReaderModel
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List(reader.contents) { entry in
                Button {
                    reader.go(to: entry)
                    dismiss()
                } label: {
                    Text(entry.title)
                        .font(entry.level == 0 ? .body : .callout)
                        .padding(.leading, CGFloat(entry.level) * 16)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
            .navigationTitle("Contents")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
    }
}

/// Typography: typeface, size, spacing, margins, theme.
private struct ReaderSettingsView: View {
    @Bindable var reader: ReaderModel

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Picker("Theme", selection: $reader.settings.theme) {
                        ForEach(ReaderSettings.Theme.allCases, id: \.self) { Text($0.label).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    .listRowSeparator(.hidden)

                    HStack {
                        Button { step(\.fontSize, by: -0.1, in: ReaderSettings.fontSizeRange) } label: {
                            Image(systemName: "textformat.size.smaller").frame(maxWidth: .infinity)
                        }
                        .accessibilityLabel("Smaller text")
                        Text("\(Int((reader.settings.fontSize * 100).rounded()))%").monospacedDigit().frame(width: 64)
                        Button { step(\.fontSize, by: 0.1, in: ReaderSettings.fontSizeRange) } label: {
                            Image(systemName: "textformat.size.larger").frame(maxWidth: .infinity)
                        }
                        .accessibilityLabel("Larger text")
                    }
                    .buttonStyle(.glass)
                    .controlSize(.large)

                    Picker("Typeface", selection: $reader.settings.fontFamily) {
                        Text("Book's own").tag(String?.none)
                        ForEach(ReaderSettings.fontFamilies, id: \.self) { name in
                            Text(name).font(.custom(name, size: 17)).tag(String?.some(name))
                        }
                    }
                }
                Section {
                    slider("Margins", "rectangle.portrait.inset.filled", \.pageMargins, ReaderSettings.pageMarginsRange)
                    Toggle("Scroll instead of pages", isOn: $reader.settings.scroll)
                }
                Section {
                    Toggle("Use the book's own layout", isOn: $reader.settings.publisherStyles)
                    if !reader.settings.publisherStyles {
                        slider("Line spacing", "text.line.spacing", \.lineHeight, ReaderSettings.lineHeightRange)
                        Toggle("Justify text", isOn: $reader.settings.justify)
                    }
                } footer: {
                    Text("Turn this off to set line spacing and alignment yourself.")
                }
                Section {
                    Button("Reset to defaults") { reader.settings = ReaderSettings() }
                }
            }
            .navigationTitle("Text")
            .navigationBarTitleDisplayMode(.inline)
        }
    }

    private func step(_ key: WritableKeyPath<ReaderSettings, Double>, by amount: Double, in range: ClosedRange<Double>) {
        let next = ((reader.settings[keyPath: key] + amount) * 10).rounded() / 10
        reader.settings[keyPath: key] = min(max(next, range.lowerBound), range.upperBound)
    }

    private func slider(_ title: String, _ icon: String, _ key: WritableKeyPath<ReaderSettings, Double>,
                        _ range: ClosedRange<Double>) -> some View {
        LabeledContent {
            Slider(value: Binding(get: { reader.settings[keyPath: key] },
                                  set: { reader.settings[keyPath: key] = ($0 * 10).rounded() / 10 }),
                   in: range, step: 0.1)
                .frame(maxWidth: 220)
        } label: {
            Label(title, systemImage: icon)
        }
    }
}
#endif
