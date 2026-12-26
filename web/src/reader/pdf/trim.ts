// The empty edges of printed pages, so a PDF can be shown without them. The
// same rules as the app's (BooksCore/Comfort.swift), but it measures every
// page, and here only some are, since a page has to be fetched to be measured.

/** Fractions of the page from its top left corner. */
export interface Trim {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
export const WHOLE: Trim = { left: 0, top: 0, right: 1, bottom: 1 };

/** Where the printing is on a small picture of a page (RGBA); null for an empty page. */
export function inkOf(dots: Uint8ClampedArray, width: number, height: number): Trim | null {
  const shade = (x: number, y: number) => {
    const at = (y * width + x) * 4;
    return Math.round((dots[at]! * 299 + dots[at + 1]! * 587 + dots[at + 2]! * 114) / 1000);
  };
  // The paper is whatever shade the rim mostly is.
  const shades = new Uint32Array(256);
  for (let x = 0; x < width; x += 1) for (const y of [0, height - 1]) shades[shade(x, y)]! += 1;
  for (let y = 0; y < height; y += 1) for (const x of [0, width - 1]) shades[shade(x, y)]! += 1;
  const paper = shades.indexOf(Math.max(...shades));
  const columns = new Uint32Array(width);
  const rows = new Uint32Array(height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (Math.abs(shade(x, y) - paper) <= 28) continue;
      columns[x]! += 1;
      rows[y]! += 1;
    }
  }
  // A speck of dust on a scan is not printing.
  const inked = (count: number) => count > 1;
  const left = columns.findIndex(inked);
  const top = rows.findIndex(inked);
  if (left < 0 || top < 0) return null;
  return { left: left / width, top: top / height, right: (columns.findLastIndex(inked) + 1) / width, bottom: (rows.findLastIndex(inked) + 1) / height };
}

/** What nearly all left-hand and right-hand pages fit in: [pages 1, 3, 5…, pages 2, 4, 6…]. Null when too little is known. */
export type Usual = [Trim, Trim];
export function usualOf(inks: ReadonlyMap<number, Trim | null>): Usual | null {
  const side = (odd: boolean): Trim | null => {
    const known = [...inks].filter(([page, ink]) => ink && (page % 2 === 1) === odd).map(([, ink]) => ink!);
    if (known.length < 3) return null;
    // Covers and full-page pictures have no say.
    const at = (part: number, values: number[]) => values.sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * part))]!;
    return {
      left: at(0.08, known.map((ink) => ink.left)),
      top: at(0.08, known.map((ink) => ink.top)),
      right: at(0.92, known.map((ink) => ink.right)),
      bottom: at(0.92, known.map((ink) => ink.bottom)),
    };
  };
  const odd = side(true) ?? side(false);
  const even = side(false) ?? odd;
  if (!odd || !even) return null;
  // As wide and as tall on both sides, or the size of the text would change with every page.
  const top = Math.min(odd.top, even.top);
  const bottom = Math.max(odd.bottom, even.bottom);
  const width = Math.max(odd.right - odd.left, even.right - even.left);
  const evened = (box: Trim): Trim => {
    const spare = (width - (box.right - box.left)) / 2;
    return { left: box.left - spare, right: box.right + spare, top, bottom };
  };
  return [evened(odd), evened(even)];
}

/** The part of a page to show. `ink` is where its own printing is, once that is known, so none of it is ever cut off. */
export function trimFor(page: number, usual: Usual | null, ink: Trim | null | undefined): Trim {
  if (!usual || ink === null) return WHOLE;
  const box = usual[(page + 1) % 2]!;
  const all = ink ?? box;
  const trim = {
    left: Math.max(0, Math.min(box.left, all.left) - 0.025),
    top: Math.max(0, Math.min(box.top, all.top) - 0.02),
    right: Math.min(1, Math.max(box.right, all.right) + 0.025),
    bottom: Math.min(1, Math.max(box.bottom, all.bottom) + 0.02),
  };
  return trim.right - trim.left > 0.94 && trim.bottom - trim.top > 0.94 ? WHOLE : trim;
}

/** Which pages to look at to learn what is usual: up to `most`, spread over the book in pairs. */
export function samplePages(total: number, most = 20): number[] {
  if (total <= most) return Array.from({ length: total }, (_, index) => index + 1);
  const pairs = most / 2;
  return Array.from({ length: pairs }, (_, index) => 2 + Math.floor((index * (total - 3)) / (pairs - 1))).flatMap((page) => [page, page + 1]);
}
