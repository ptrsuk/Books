// Many books carry styles written for one sheet of paper or one old reading
// device: a page told to be exactly one screen tall and not to scroll, boxes
// and pictures given a width in pixels, lines that must never wrap. Laid out
// in columns on a phone, such a chapter loses whatever does not fit: the text
// simply stops. These few rules go into every reflowable chapter, after the
// book's own styles, and undo only what cuts text off. Fixed-layout books are
// left alone: their pages are meant to be exactly as drawn.

const BLOCKS =
  "p,div,section,article,aside,main,header,footer,nav,blockquote,figure,figcaption,table,pre,ul,ol,dl,dd,h1,h2,h3,h4,h5,h6,img,svg,video,iframe,object";

export const REPAIR_CSS = [
  // The chapter is as long as its text, wherever the book put its edges.
  "body{height:auto!important;min-height:0!important;max-height:none!important;overflow:visible!important;position:static!important;float:none!important}",
  // Nothing is wider than the column it sits in (taller, in a vertical book).
  `${BLOCKS}{max-inline-size:100%!important;box-sizing:border-box!important}`,
  "pre{white-space:pre-wrap!important;overflow-wrap:anywhere!important}",
  "table{overflow-wrap:anywhere}",
].join("\n");

/** Adds the repairs to a chapter, last in its head so they follow the book's own styles. */
export function addRepairs(doc: Document): void {
  const root = doc.documentElement;
  if (!root || doc.querySelector("style[data-books-repair]")) return;
  // A chapter with no styles of its own has nothing to repair, and must stay
  // without any: Readium gives its default look only to a chapter that has none.
  if (!doc.querySelector("link[rel~='stylesheet'],style,[style]:not([style=''])")) return;
  let head: Element | null = doc.querySelector("head");
  if (!head) {
    head = doc.createElementNS(root.namespaceURI, "head");
    root.insertBefore(head, root.firstChild);
  }
  const style = doc.createElementNS(root.namespaceURI, "style");
  style.setAttribute("data-books-repair", "");
  style.textContent = REPAIR_CSS;
  head.append(style);
}

/**
 * Safari lets a table given a width in pixels stay wider than its column, whatever
 * the rules above say. Once a chapter is laid out, a table that still runs past the
 * column is told to be as wide as the column instead; one whose cells cannot be
 * squeezed that far scrolls sideways inside it, so no text is cut off.
 */
export function fitTables(frame: Window): void {
  const doc = frame.document;
  const root = doc.documentElement;
  if (!root || frame.getComputedStyle(root).writingMode.startsWith("vertical")) return;
  const column = parseFloat(frame.getComputedStyle(root).columnWidth) || frame.innerWidth;
  if (!(column > 0)) return;
  for (const table of doc.querySelectorAll<HTMLElement>("table")) {
    if (table.getBoundingClientRect().width <= column + 1) continue;
    table.style.setProperty("width", "100%", "important");
    table.style.setProperty("min-width", "0", "important");
    if (table.getBoundingClientRect().width <= column + 1) continue;
    table.style.setProperty("display", "block", "important");
    table.style.setProperty("overflow-x", "auto", "important");
  }
}
