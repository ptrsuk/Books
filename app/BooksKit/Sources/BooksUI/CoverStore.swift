import BooksCore
import Foundation
import SwiftUI

/// Covers, fetched once with the device token and kept on disk so the
/// library looks the same offline.
@MainActor
final class CoverStore {
    private let api: APIClient
    private let folder: URL
    private let memory = NSCache<NSString, PlatformImage>()
    private var inFlight: [String: Task<Data?, Never>] = [:]
    /// Works whose cover changed this run, with a marker to fetch past kept copies.
    private var changed: [String: String] = [:]

    init(api: APIClient, folder: URL) {
        self.api = api
        self.folder = folder
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        memory.countLimit = 300
    }

    private func file(_ workID: String, thumb: Bool) -> URL {
        folder.appendingPathComponent("\(workID)\(thumb ? "-thumb" : "").jpg")
    }

    func cached(workID: String, thumb: Bool) -> PlatformImage? {
        memory.object(forKey: "\(workID)|\(thumb)" as NSString)
    }

    func data(workID: String, thumb: Bool) async -> Data? {
        let key = "\(workID)|\(thumb)"
        let url = file(workID, thumb: thumb)
        if let data = try? Data(contentsOf: url) { return data }
        if let task = inFlight[key] { return await task.value }
        let api = self.api
        let version = changed[workID]
        let task = Task<Data?, Never> {
            guard let data = try? await api.cover(workID: workID, thumb: thumb, version: version) else { return nil }
            try? data.write(to: url, options: .atomic)
            return data
        }
        inFlight[key] = task
        let data = await task.value
        inFlight[key] = nil
        return data
    }

    func image(workID: String, thumb: Bool) async -> PlatformImage? {
        if let hit = cached(workID: workID, thumb: thumb) { return hit }
        guard let data = await data(workID: workID, thumb: thumb), let image = PlatformImage(data: data) else { return nil }
        memory.setObject(image, forKey: "\(workID)|\(thumb)" as NSString)
        return image
    }

    /// One book's cover was changed: forget its copies and fetch afresh.
    func forget(workID: String) {
        changed[workID] = String(Int(Date().timeIntervalSince1970))
        for thumb in [true, false] {
            memory.removeObject(forKey: "\(workID)|\(thumb)" as NSString)
            try? FileManager.default.removeItem(at: file(workID, thumb: thumb))
        }
    }

    /// After a rescan a cover may have changed: forget the copies.
    func forgetAll() {
        memory.removeAllObjects()
        try? FileManager.default.removeItem(at: folder)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    }
}

/// A book cover, with a tinted title card while it loads or when there is none.
struct CoverView: View {
    @Environment(AppModel.self) private var model
    let work: Work
    var thumb = true
    /// The size of a stamp: a drawn cover is then only its colour, as its words would be scraps.
    var tiny = false
    /// In a list every cover has the same 2:3 shape; large, or where it stands
    /// alone, it keeps the shape it was drawn in.
    var framed = true
    @State private var image: PlatformImage?

    var body: some View {
        ZStack {
            if let image {
                if thumb && framed {
                    evened(image)
                } else {
                    Image(platformImage: image)
                        .resizable()
                        .aspectRatio(contentMode: .fit)
                }
            } else {
                placeholder
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: thumb ? 8 : 14, style: .continuous))
        .shadow(color: .black.opacity(0.18), radius: thumb ? 4 : 12, y: thumb ? 2 : 6)
        .task(id: "\(work.id)|\(work.coverVersion ?? 0)") {
            image = model.covers?.cached(workID: work.id, thumb: thumb)
            if image == nil, work.coverEditionID != nil || work.coverVersion != nil {
                image = await model.covers?.image(workID: work.id, thumb: thumb)
            }
        }
        .accessibilityLabel(Text("Cover of \(work.title)"))
    }

    /// The picture in a 2:3 frame: filling it when little is lost at the edges,
    /// or else whole, on a blurred copy of itself.
    private func evened(_ image: PlatformImage) -> some View {
        let whole = CoverFit.showsWhole(width: image.size.width, height: image.size.height)
        return Color.clear
            .aspectRatio(CoverFit.frame, contentMode: .fit)
            .overlay {
                if whole {
                    Image(platformImage: image)
                        .resizable()
                        .aspectRatio(contentMode: .fill)
                        .blur(radius: 12, opaque: true)
                        .brightness(-0.12)
                }
            }
            .overlay {
                Image(platformImage: image)
                    .resizable()
                    .aspectRatio(contentMode: whole ? .fit : .fill)
            }
            .clipped()
            // What is clipped away must not take taps meant for the next book.
            .contentShape(Rectangle())
    }

    private var placeholder: some View {
        let hue = work.hue
        return Rectangle()
            .fill(LinearGradient(colors: [Color(hue: hue, saturation: 0.35, brightness: 0.55),
                                          Color(hue: hue, saturation: 0.45, brightness: 0.35)],
                                 startPoint: .top, endPoint: .bottom))
            .aspectRatio(2.0 / 3.0, contentMode: .fit)
            .overlay(alignment: .topLeading) {
                if !tiny { VStack(alignment: .leading, spacing: 4) {
                    Text(work.title).font(.system(thumb ? .caption : .title3, design: .serif).weight(.semibold))
                    Text(work.authorLine).font(thumb ? .caption2 : .subheadline).opacity(0.8)
                }
                .foregroundStyle(.white)
                .multilineTextAlignment(.leading)
                .padding(thumb ? 8 : 16) }
            }
    }
}

extension Work {
    /// A stable colour per title (hashValue changes on every launch).
    var hue: Double {
        Double(id.unicodeScalars.reduce(UInt32(7)) { ($0 &* 31) &+ $1.value } % 360) / 360
    }
}

/// The book's cover, blurred right out, as a soft wash of its colours behind
/// a screen. Glass controls on top pick the colours up.
struct AmbientBackdrop: View {
    @Environment(AppModel.self) private var model
    @Environment(\.colorScheme) private var colorScheme
    let work: Work
    @State private var image: PlatformImage?

    var body: some View {
        GeometryReader { proxy in
            ZStack {
                if let image {
                    Image(platformImage: image)
                        .resizable()
                        .aspectRatio(contentMode: .fill)
                        .frame(width: proxy.size.width, height: proxy.size.height)
                        .clipped()
                        .blur(radius: 70, opaque: true)
                        .saturation(1.3)
                } else {
                    LinearGradient(colors: [Color(hue: work.hue, saturation: 0.5, brightness: colorScheme == .dark ? 0.45 : 0.85),
                                            Color(hue: work.hue + 0.06, saturation: 0.35, brightness: colorScheme == .dark ? 0.18 : 0.95)],
                                   startPoint: .top, endPoint: .bottom)
                }
                // Fade into the page so text further down stays readable.
                LinearGradient(stops: [.init(color: .clear, location: 0),
                                       .init(color: backgroundColor.opacity(0.55), location: 0.45),
                                       .init(color: backgroundColor, location: 0.9)],
                               startPoint: .top, endPoint: .bottom)
            }
        }
        .ignoresSafeArea()
        .task(id: "\(work.id)|\(work.coverVersion ?? 0)") {
            image = model.covers?.cached(workID: work.id, thumb: true)
            if image == nil, work.coverEditionID != nil {
                image = await model.covers?.image(workID: work.id, thumb: true)
            }
        }
        .accessibilityHidden(true)
    }

    private var backgroundColor: Color {
        #if os(iOS)
        Color(uiColor: .systemBackground)
        #else
        Color(nsColor: .windowBackgroundColor)
        #endif
    }
}
