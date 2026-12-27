import type { PDFDocumentProxy } from "pdfjs-dist";
import { findAll, LIMIT, pattern, type Hit } from "../epub/search";
import type { Scan } from "./scan";
import { scannedPage } from "./scan";
import { mergeRects, pdfHighlightLocator, type PageSize, type Rect } from "./locator";

// Search inside a PDF: the words of each page are read with PDF.js in the
// browser, so it works on kept copies and needs nothing from the server.

const SNIPPET = 60;

/** One run of text on a page, as PDF.js reports it. */
export interface Run {
  str: string;
  /** PDF.js text matrix: the last two numbers are where the run starts, in PDF points. */
  transform: number[];
  width: number;
  height: number;
  hasEOL?: boolean;
  fontName?: string;
}

/** The words of a page in reading order, and where each run sits in them. */
export interface PageText {
  text: string;
  runs: { start: number; run: Run }[];
}

export function pageText(runs: Run[]): PageText {
  let text = "";
  const placed: PageText["runs"] = [];
  for (const run of runs) {
    if (typeof run.str !== "string") continue;
    if (run.str.length > 0) placed.push({ start: text.length, run });
    text += run.str;
    if (run.hasEOL) text += "\n";
  }
  return { text, runs: placed };
}

/** Turns a point in PDF space into fractions of the upright page from its top-left. */
export type ToPage = (x: number, y: number) => [number, number];

/** How far along a run its first `count` characters reach, from 0 to 1. */
export type Along = (run: Run, count: number) => number;

/** Without a font to measure with, every character counts as equally wide. */
const evenly: Along = (run, count) => count / run.str.length;

/** The boxes that cover characters `index` to `index + length` of a page's text. */
export function matchRects(
  page: PageText,
  index: number,
  length: number,
  toPage: ToPage,
  along: Along = evenly,
): Rect[] {
  const end = index + length;
  const rects: Rect[] = [];
  for (const { start, run } of page.runs) {
    const size = run.str.length;
    if (start >= end || start + size <= index) continue;
    const from = along(run, Math.max(index, start) - start);
    const to = along(run, Math.min(end, start + size) - start);
    const [a = 1, b = 0, , , x = 0, y = 0] = run.transform;
    // The run's direction on the page, so sideways text is boxed too.
    const scale = Math.hypot(a, b) || 1;
    const dx = a / scale;
    const dy = b / scale;
    const height = run.height || scale;
    const corners: [number, number][] = [];
    for (const distance of [run.width * from, run.width * to]) {
      for (const lift of [-0.22 * height, 0.82 * height]) {
        corners.push(toPage(x + dx * distance - dy * lift, y + dy * distance + dx * lift));
      }
    }
    const xs = corners.map((corner) => corner[0]);
    const ys = corners.map((corner) => corner[1]);
    const left = Math.min(...xs);
    const top = Math.min(...ys);
    rects.push([left, top, Math.max(...xs) - left, Math.max(...ys) - top]);
  }
  return mergeRects(rects);
}

export interface Loaded {
  text: PageText;
  along: Along;
  size: PageSize;
  toPage: ToPage;
}

// Reading a page's words is the slow part, so they are kept for the next search.
const loaded = new WeakMap<PDFDocumentProxy, Map<number, Loaded>>();

export async function load(pdf: PDFDocumentProxy, number: number, scan: Scan | null): Promise<Loaded> {
  let pages = loaded.get(pdf);
  if (!pages) loaded.set(pdf, (pages = new Map()));
  const known = pages.get(number);
  if (known) return known;
  const page = await pdf.getPage(number);
  const viewport = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  const entry: Loaded = {
    text: pageText(content.items as Run[]),
    along: measured(content.styles as Record<string, { fontFamily?: string }>),
    size: { width: viewport.width, height: viewport.height },
    toPage: (x, y) => {
      const [px, py] = viewport.convertToViewportPoint(x, y) as [number, number];
      return [px / viewport.width, py / viewport.height];
    },
  };
  const read = scan?.get(number);
  if (read && !entry.text.text.trim()) Object.assign(entry, scannedPage(read));
  pages.set(number, entry);
  return entry;
}

/**
 * Places a match inside a run by measuring the words in a font of the same
 * kind (serif, sans-serif, monospace). The PDF's own font is not available
 * to measure with, but the proportions come out close.
 */
function measured(styles: Record<string, { fontFamily?: string }>): Along {
  const context = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
  if (!context) return evenly;
  return (run, count) => {
    if (count <= 0) return 0;
    if (count >= run.str.length) return 1;
    context.font = `16px ${styles[run.fontName ?? ""]?.fontFamily ?? "serif"}`;
    const whole = context.measureText(run.str).width;
    return whole > 0 ? context.measureText(run.str.slice(0, count)).width / whole : evenly(run, count);
  };
}

/**
 * Searches the whole PDF, a page at a time so the screen stays responsive.
 * `onHits` gets the results so far; the search stops early when `signal`
 * is aborted. Scanned pages have results if the aligner has read them (`scan`).
 */
export async function searchPdf(
  pdf: PDFDocumentProxy,
  query: string,
  signal: AbortSignal,
  onHits: (hits: Hit[]) => void,
  scan: Scan | null = null,
): Promise<Hit[]> {
  const expression = pattern(query);
  const hits: Hit[] = [];
  if (!expression) return hits;
  const total = pdf.numPages;
  let told = 0;
  for (let number = 1; number <= total; number += 1) {
    if (signal.aborted || hits.length >= LIMIT) break;
    let page: Loaded;
    try {
      page = await load(pdf, number, scan);
    } catch (error) {
      console.warn(error);
      continue;
    }
    const { text } = page.text;
    for (const { index, length } of findAll(text, expression, LIMIT - hits.length)) {
      const match = text.slice(index, index + length);
      hits.push({
        chapter: `Page ${number}`,
        before: text.slice(Math.max(0, index - SNIPPET), index),
        match,
        after: text.slice(index + length, index + length + SNIPPET),
        locator: pdfHighlightLocator(
          number,
          total,
          match.replace(/\s+/g, " "),
          matchRects(page.text, index, length, page.toPage, page.along),
          page.size,
        ),
      });
    }
    // Tell the panel now and then, not once per page of a long book.
    if (hits.length > told && (number % 8 === 0 || told === 0)) {
      told = hits.length;
      onHits([...hits]);
    }
    if (number % 4 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return hits;
}
