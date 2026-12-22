import type { PDFDocumentProxy } from "pdfjs-dist";
import { looksLikeHeading, saysChapter } from "../headings";

// A table of contents for a PDF that has none, from the lines set larger or
// bolder than the rest. The title or chapter name printed along the top or
// foot of every page is not a heading, however large.

export interface Line {
  page: number;
  text: string;
  size: number;
  bold: boolean;
  /** How far down the page, 0 at the top. */
  down: number;
  centred: boolean;
}

/** How near the top or foot of the page the printed headers and footers are. */
const EDGE = 0.12;
const plain = (text: string) => text.toLowerCase().replace(/\d+/g, "#").replace(/\s+/g, " ").trim();

/** Lines printed again and again at the edge of the pages: running heads, page numbers. */
export function runningLines(lines: Line[], pages: number): Set<string> {
  const seen = new Map<string, Set<number>>();
  for (const line of lines) {
    if (line.down > EDGE && line.down < 1 - EDGE) continue;
    const key = plain(line.text);
    seen.set(key, (seen.get(key) ?? new Set()).add(line.page));
  }
  // A chapter's name heads that chapter's pages only, so a few pages are enough.
  const enough = Math.max(3, Math.min(6, Math.ceil(pages * 0.05)));
  return new Set([...seen].filter(([, on]) => on.size >= enough).map(([key]) => key));
}

export interface Entry {
  title: string;
  level: number;
  page: number;
}

export function outlineFrom(lines: Line[], pages: number): Entry[] {
  const running = runningLines(lines, pages);
  const atEdge = (line: Line) => line.down <= EDGE || line.down >= 1 - EDGE;
  const body = lines.filter((line) => !(atEdge(line) && (running.has(plain(line.text)) || /^[\divxlc\s.–-]+$/i.test(line.text))));
  const letters = new Map<number, number>();
  for (const line of body) letters.set(line.size, (letters.get(line.size) ?? 0) + line.text.length);
  const ordinary = [...letters].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (!ordinary) return [];

  const found: (Entry & { size: number; down: number })[] = [];
  for (const line of body) {
    const scale = line.size / ordinary;
    // "2.3 Results", in bold: a numbered section.
    const numbered = line.bold && line.text.length < 90 && /^\d{1,2}(\.\d{1,2}){0,2}\.?\s+\p{Lu}/u.test(line.text);
    if (!numbered && !looksLikeHeading({ text: line.text, scale, bold: line.bold, centred: line.centred })) continue;
    const last = found[found.length - 1];
    // A heading over two lines, or "Chapter 4" with its name beneath.
    if (last && last.page === line.page && line.down - last.down < 0.09 && (last.size === line.size || saysChapter(last.title)) && !saysChapter(line.text)) {
      last.title = `${last.title}${saysChapter(last.title) && !/[.:]$/.test(last.title) ? ":" : ""} ${line.text}`;
      last.down = line.down;
      continue;
    }
    found.push({ title: line.text, level: 0, page: line.page, size: saysChapter(line.text) ? Infinity : line.size, down: line.down });
  }
  // Headings on every other line are not headings: a form, a poster, slides.
  if (found.length < 2 || found.length > pages * 4) return [];
  const sizes = [...new Set(found.map((each) => each.size))].sort((a, b) => b - a);
  return found.map(({ title, page, size }) => ({ title: title.slice(0, 120), page, level: Math.min(2, sizes.indexOf(size)) }));
}

interface Item {
  str: string;
  transform: number[];
  width: number;
  fontName: string;
}

/** The lines of text on one page, from the pieces PDF.js gives. */
export function linesOf(items: Item[], page: number, width: number, height: number, isBold: (font: string) => boolean): Line[] {
  const lines: { y: number; size: number; text: string; left: number; right: number; bold: boolean }[] = [];
  for (const item of items) {
    if (!item.str.trim()) continue;
    const size = Math.round(Math.hypot(item.transform[2]!, item.transform[3]!) * 2) / 2;
    const x = item.transform[4]!;
    const y = item.transform[5]!;
    const line = lines[lines.length - 1];
    if (line && Math.abs(line.y - y) < Math.max(2, size * 0.35)) {
      line.text += (x - line.right > size * 0.15 && !line.text.endsWith(" ") ? " " : "") + item.str;
      line.right = Math.max(line.right, x + item.width);
      line.size = Math.max(line.size, size);
      line.bold &&= isBold(item.fontName);
    } else {
      lines.push({ y, size, text: item.str, left: x, right: x + item.width, bold: isBold(item.fontName) });
    }
  }
  return lines.map((line) => ({
    page,
    text: line.text.replace(/\s+/g, " ").trim(),
    size: line.size,
    bold: line.bold,
    down: Math.min(1, Math.max(0, 1 - line.y / height)),
    centred: Math.abs((line.left + line.right) / 2 - width / 2) < width * 0.03 && line.right - line.left < width * 0.7,
  }));
}

/** Longer PDFs than this are read no further: the start of a very long list is better than a long wait. */
const MOST_PAGES = 1500;

/** Reads through a PDF, a page at a time, and lists its headings. */
export async function findOutline(pdf: PDFDocumentProxy, signal: AbortSignal): Promise<Entry[]> {
  const lines: Line[] = [];
  const pages = Math.min(pdf.numPages, MOST_PAGES);
  for (let number = 1; number <= pages; number += 1) {
    if (signal.aborted) return [];
    const page = await pdf.getPage(number);
    const view = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    const isBold = (font: string) => {
      // The font's real name is known only once the page has been drawn; its style is known sooner.
      const known = page.commonObjs.has(font) ? (page.commonObjs.get(font) as { name?: string; bold?: boolean; black?: boolean }) : null;
      return Boolean(known?.bold || known?.black || /bold|black|heavy/i.test(known?.name ?? content.styles[font]?.fontFamily ?? ""));
    };
    lines.push(...linesOf(content.items.filter((item): item is (typeof content.items)[number] & Item => "str" in item), number, view.width, view.height, isBold));
    // Let the page being read be drawn first.
    if (number % 8 === 0) await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return signal.aborted ? [] : outlineFrom(lines, pages);
}
