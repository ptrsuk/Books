import type { PDFDocumentProxy } from "pdfjs-dist";
import { getApi } from "../../session";
import type { Loaded, Run } from "./search";
import { pageText } from "./search";

// A scanned book has pictures of its pages and no words. The aligner reads
// the words off the pictures (docs/alignment.md); with them the pages can be
// searched and their text selected, as in any other PDF.

/** A line of print, and where it is as fractions of the page from its top left. */
export type ScanLine = [text: string, x: number, y: number, width: number, height: number];

/** The lines of each page that is only a picture, by page number. */
export type Scan = ReadonlyMap<number, ScanLine[]>;

/** The words of a book whose pages are pictures; null when it has its own, or nobody has read them yet. */
export async function loadScan(pdf: PDFDocumentProxy, editionId: string): Promise<Scan | null> {
  if (!(await looksScanned(pdf))) return null;
  try {
    const { pages } = await getApi().request<{ pages: { page: number; lines: ScanLine[] }[] }>("GET", `/editions/${editionId}/scan`);
    return new Map(pages.map(({ page, lines }) => [page, lines]));
  } catch {
    // Not read yet, or no connection.
    return null;
  }
}

/** Whether most of a few pages from here and there in the book have no words of their own. */
async function looksScanned(pdf: PDFDocumentProxy): Promise<boolean> {
  const total = pdf.numPages;
  const some = [...new Set([0.1, 0.3, 0.5, 0.7, 0.9].map((part) => Math.max(1, Math.ceil(part * total))))];
  let empty = 0;
  for (const number of some) {
    const content = await (await pdf.getPage(number)).getTextContent();
    if (!content.items.some((item) => "str" in item && item.str.trim())) empty += 1;
  }
  return empty * 2 > some.length;
}

/** A scanned page the way search knows pages. */
export function scannedPage(lines: ScanLine[]): Pick<Loaded, "text" | "toPage"> {
  // Boxes are drawn from a little under the baseline to most of a letter's height above it (`matchRects`).
  const runs = lines.map(([str, x, y, width, height]): Run => {
    const size = height / 1.04;
    return { str, transform: [size, 0, 0, size, x, 1 - (y + height) + 0.22 * size], width, height: size, hasEOL: true };
  });
  return { text: pageText(runs), toPage: (x, y) => [x, 1 - y] };
}
