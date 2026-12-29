// A book, a comic above all, may list a bare picture as one of its pages.
// Readium only shows pages of markup, so such a picture gets a page of its own.

const XHTML = "http://www.w3.org/1999/xhtml";

/** A page that is a picture and not markup. */
export const isPicture = (type: string) => /^image\//i.test(type);

/** The size of a PNG, JPEG, GIF or WebP picture from its first bytes, or null. */
export function pictureSize(bytes: Uint8Array): { width: number; height: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at: number, text: string) => [...text].every((letter, i) => bytes[at + i] === letter.charCodeAt(0));
  const found = (width: number, height: number) => (width > 0 && height > 0 ? { width, height } : null);
  try {
    if (tag(1, "PNG")) return found(view.getUint32(16), view.getUint32(20));
    if (tag(0, "GIF8")) return found(view.getUint16(6, true), view.getUint16(8, true));
    if (tag(0, "RIFF") && tag(8, "WEBP")) {
      const wide = (at: number) => 1 + (view.getUint16(at, true) | (view.getUint8(at + 2) << 16));
      if (tag(12, "VP8X")) return found(wide(24), wide(27));
      if (tag(12, "VP8L")) {
        const bits = view.getUint32(21, true);
        return found((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
      }
      return found(view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff);
    }
    if (view.getUint16(0) === 0xffd8) {
      for (let at = 2; at + 9 < bytes.length; ) {
        if (bytes[at] !== 0xff) return null;
        const marker = bytes[at + 1]!;
        if (marker === 0xff) {
          at += 1;
          continue;
        }
        // The frame header says how large the picture is; three markers near it look alike and do not.
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
          return found(view.getUint16(at + 7), view.getUint16(at + 5));
        }
        at += 2 + view.getUint16(at + 2);
      }
    }
  } catch {
    // Cut short: no size to be had.
  }
  return null;
}

/** The size a drawing asks for: its view box, else its width and height in pixels. */
function drawingSize(svg: Element): { width: number; height: number } | null {
  const box = (svg.getAttribute("viewBox") ?? "").trim().split(/[\s,]+/).map(Number);
  const plain = (name: string) => (/^\s*[\d.]+\s*(px)?\s*$/.test(svg.getAttribute(name) ?? "") ? parseFloat(svg.getAttribute(name)!) : 0);
  const [width, height] = box.length === 4 && box.every(Number.isFinite) ? [box[2]!, box[3]!] : [plain("width"), plain("height")];
  return width > 0 && height > 0 ? { width, height } : null;
}

/**
 * The page for a picture of the book, as XHTML. `source` is where the browser
 * finds a photograph; a drawing (SVG) is put into the page itself instead, as
 * a drawing shown from outside may not load the pictures it is made of.
 */
export function picturePage(bytes: Uint8Array, type: string, source: string | undefined): string {
  const doc = document.implementation.createDocument(XHTML, "html", null);
  const add = (parent: Element, name: string) => parent.appendChild(doc.createElementNS(XHTML, name));
  const head = add(doc.documentElement, "head");
  add(head, "title");
  const body = add(doc.documentElement, "body");
  let size: { width: number; height: number } | null = null;
  if (/svg/i.test(type)) {
    const drawing = new DOMParser().parseFromString(new TextDecoder().decode(bytes), "image/svg+xml").documentElement;
    if (drawing.localName === "svg") {
      size = drawingSize(drawing);
      if (size && !drawing.hasAttribute("viewBox")) drawing.setAttribute("viewBox", `0 0 ${size.width} ${size.height}`);
      body.append(doc.importNode(drawing, true));
    }
  } else {
    size = pictureSize(bytes);
    const image = add(body, "img");
    image.setAttribute("alt", "");
    if (source) image.setAttribute("src", source);
  }
  const { width, height } = size ?? { width: 1000, height: 1400 };
  const viewport = add(head, "meta");
  viewport.setAttribute("name", "viewport");
  viewport.setAttribute("content", `width=${width}, height=${height}`);
  add(head, "style").textContent =
    "html,body{margin:0!important;padding:0!important}" +
    `body>img,body>svg{display:block;width:100%;height:auto;max-width:${width}px;max-height:100vh;object-fit:contain;margin:0 auto}`;
  return new XMLSerializer().serializeToString(doc);
}
