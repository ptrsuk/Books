#if os(iOS)
import Foundation
import PDFKit
import PencilKit
import UIKit

/// Drawing on PDF pages. PDFKit asks for one overlay view per page; each is a
/// PencilKit canvas the size of the page, so a drawing is stored in page
/// points and looks the same on any screen.
@MainActor
final class InkController: NSObject, @preconcurrency PDFPageOverlayViewProvider, PKCanvasViewDelegate {
    /// Stores one page's drawing (nil when the page has been wiped clean).
    private let save: (_ page: Int, _ drawing: Data?, _ preview: Data?) -> Void
    private var canvases: [Int: PKCanvasView] = [:]
    /// What each page's canvas was last given or last saved, to tell the
    /// user's strokes from drawings arriving from the database.
    private var known: [Int: Data] = [:]
    private var drawings: [Int: Data] = [:]
    private var pending: [Int: Task<Void, Never>] = [:]
    private let toolPicker = PKToolPicker()
    private weak var pdfView: PDFView?

    /// While on, touches draw. While off, they turn pages and select text as usual.
    var isDrawing = false {
        didSet {
            guard isDrawing != oldValue else { return }
            for canvas in canvases.values { configure(canvas) }
            showToolPicker()
        }
    }

    init(save: @escaping (_ page: Int, _ drawing: Data?, _ preview: Data?) -> Void) {
        self.save = save
    }

    func attach(to view: PDFView) {
        pdfView = view
        view.pageOverlayViewProvider = self
    }

    /// The drawings as stored, by 0-based page: on opening, and whenever one
    /// changes on this or another device.
    func show(_ stored: [Int: Data]) {
        drawings = stored
        for (page, canvas) in canvases { load(page, into: canvas) }
    }

    func hasDrawing(on page: Int) -> Bool { drawings[page] != nil }

    var pagesWithInk: Int { drawings.count }

    private func configure(_ canvas: PKCanvasView) {
        canvas.isUserInteractionEnabled = isDrawing
        canvas.drawingPolicy = .anyInput
    }

    private func showToolPicker() {
        guard let canvas = currentCanvas ?? canvases.values.first else { return }
        toolPicker.setVisible(isDrawing, forFirstResponder: canvas)
        if isDrawing {
            for each in canvases.values { toolPicker.addObserver(each) }
            canvas.becomeFirstResponder()
        } else {
            canvas.resignFirstResponder()
        }
    }

    private var currentCanvas: PKCanvasView? {
        guard let view = pdfView, let page = view.currentPage, let index = view.document?.index(for: page) else { return nil }
        return canvases[index]
    }

    private func load(_ page: Int, into canvas: PKCanvasView) {
        let data = drawings[page]
        guard data != known[page] else { return }
        // Never pull the page out from under a stroke in progress.
        guard pending[page] == nil else { return }
        known[page] = data
        canvas.drawing = data.flatMap { try? PKDrawing(data: $0) } ?? PKDrawing()
    }

    // MARK: PDFPageOverlayViewProvider

    func pdfView(_ view: PDFView, overlayViewFor page: PDFPage) -> UIView? {
        guard let index = view.document?.index(for: page) else { return nil }
        let canvas = PKCanvasView()
        canvas.backgroundColor = .clear
        canvas.isOpaque = false
        canvas.isScrollEnabled = false
        // Ink keeps its colours on a white page whatever the system theme.
        canvas.overrideUserInterfaceStyle = .light
        canvas.tag = index
        canvas.delegate = self
        configure(canvas)
        canvases[index] = canvas
        known[index] = nil
        if let data = drawings[index], let drawing = try? PKDrawing(data: data) {
            known[index] = data
            canvas.drawing = drawing
        }
        if isDrawing { toolPicker.addObserver(canvas) }
        return canvas
    }

    func pdfView(_ pdfView: PDFView, willEndDisplayingOverlayView overlayView: UIView, for page: PDFPage) {
        guard let canvas = overlayView as? PKCanvasView else { return }
        flush(canvas.tag)
        toolPicker.removeObserver(canvas)
        if canvases[canvas.tag] === canvas { canvases[canvas.tag] = nil }
    }

    // MARK: PKCanvasViewDelegate

    func canvasViewDrawingDidChange(_ canvasView: PKCanvasView) {
        let page = canvasView.tag
        let data = canvasView.drawing.strokes.isEmpty ? nil : canvasView.drawing.dataRepresentation()
        guard data != known[page] else { return }
        pending[page]?.cancel()
        pending[page] = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 700_000_000)
            guard !Task.isCancelled else { return }
            self?.flush(page)
        }
    }

    /// Writes a page's drawing now if it has changed since it was last stored.
    private func flush(_ page: Int) {
        pending[page]?.cancel()
        pending[page] = nil
        guard let canvas = canvases[page] else { return }
        let data = canvas.drawing.strokes.isEmpty ? nil : canvas.drawing.dataRepresentation()
        guard data != known[page] else { return }
        known[page] = data
        drawings[page] = data
        // A picture of the page's ink for apps that cannot read PencilKit data.
        let preview = data == nil || canvas.bounds.isEmpty ? nil
            : canvas.drawing.image(from: canvas.bounds, scale: 1.5).pngData()
        save(page, data, preview)
    }

    /// Saves everything outstanding (the book is closing).
    func flushAll() {
        for page in Array(pending.keys) { flush(page) }
    }

    func eraseCurrentPage() {
        guard let canvas = currentCanvas else { return }
        canvas.drawing = PKDrawing()
        flush(canvas.tag)
    }

    #if DEBUG
    /// Draws a stroke on a page as if by hand (for the self-test).
    func drawTestStroke(page: Int) -> Bool {
        guard let canvas = canvases[page] else { return false }
        let ink = PKInk(.pen, color: .systemBlue)
        let points = stride(from: 0.0, through: 1.0, by: 0.05).map { t in
            PKStrokePoint(location: CGPoint(x: 80 + 380 * t, y: 520 + 60 * sin(t * 12)), timeOffset: t,
                          size: CGSize(width: 6, height: 6), opacity: 1, force: 1, azimuth: 0, altitude: .pi / 2)
        }
        var drawing = canvas.drawing
        drawing.strokes.append(PKStroke(ink: ink, path: PKStrokePath(controlPoints: points, creationDate: Date())))
        canvas.drawing = drawing
        flush(page)
        return true
    }
    #endif
}
#endif
