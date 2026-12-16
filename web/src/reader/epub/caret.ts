/** A place between two letters of a chapter. */
export interface Caret {
  node: Node;
  offset: number;
}

function caretAt(doc: Document, x: number, y: number): Caret | null {
  const modern = (doc as Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null })
    .caretPositionFromPoint;
  if (modern) {
    const position = modern.call(doc, x, y);
    return position ? { node: position.offsetNode, offset: position.offset } : null;
  }
  const range = doc.caretRangeFromPoint?.(x, y);
  return range ? { node: range.startContainer, offset: range.startOffset } : null;
}

/**
 * The end of the last line of text on the page a chapter frame is showing:
 * the far bottom corner, or the nearest text above and before it.
 */
export function lastCaretOnScreen(frame: Window): Caret | null {
  const doc = frame.document;
  const rightToLeft = frame.getComputedStyle(doc.documentElement).direction === "rtl";
  const width = frame.innerWidth;
  const height = frame.innerHeight;
  for (let y = height - 6; y > 0; y -= 10) {
    for (let step = 6; step < width; step += 24) {
      const x = rightToLeft ? step : width - step;
      const caret = caretAt(doc, x, y);
      if (!caret || caret.node.nodeType !== Node.TEXT_NODE || !(caret.node.textContent ?? "").trim()) continue;
      // Text that is really on this page, not the nearest text to an empty margin.
      const probe = doc.createRange();
      probe.setStart(caret.node, Math.max(0, caret.offset - 1));
      probe.setEnd(caret.node, Math.max(1, caret.offset));
      const box = probe.getBoundingClientRect();
      if (box.width === 0 || box.right < 0 || box.left > width || box.bottom < 0 || box.top > height) continue;
      return caret;
    }
  }
  return null;
}
