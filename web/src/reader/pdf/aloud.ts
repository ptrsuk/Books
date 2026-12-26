import type { PDFDocumentProxy } from "pdfjs-dist";
import type { Box } from "../../align";
import type { Source } from "../aloud/speaker";
import { load, matchRects, type PageText } from "./search";
import type { Scan } from "./scan";

// Reading a PDF out with the device's own voice (reader/aloud).

interface Line {
  /** Where its line break is in the page's text. */
  end: number;
  text: string;
  y: number;
  size: number;
  right: number;
}

/**
 * A page's text for the voice: of its line breaks, only those between
 * paragraphs, headings and page numbers stay; the rest become vertical tabs.
 */
export function flowing({ text, runs }: PageText): string {
  const lines: Line[] = [];
  let from = 0;
  for (let end = text.indexOf("\n"); from < text.length; from = end + 1, end = text.indexOf("\n", from)) {
    if (end < 0) end = text.length;
    const inside = runs.filter(({ start, run }) => start >= from && start < end && run.str.trim() !== "").map(({ run }) => run);
    if (inside.length > 0) {
      lines.push({
        end,
        text: text.slice(from, end).trim(),
        y: inside[0]!.transform[5] ?? 0,
        size: Math.max(...inside.map((run) => run.height || Math.hypot(run.transform[0] ?? 0, run.transform[1] ?? 0))),
        right: Math.max(...inside.map((run) => (run.transform[4] ?? 0) + run.width)),
      });
    }
  }
  const margin = Math.max(0, ...lines.map((line) => line.right));
  const letters = [...text];
  const isNumber = (line: Line) => /^[\s\divxlc.–—-]+$/i.test(line.text) && line.text.length < 8;
  lines.forEach((line, index) => {
    const next = lines[index + 1];
    if (!next) return;
    const larger = Math.max(line.size, next.size) > 1.15 * Math.min(line.size, next.size);
    const apart = Math.abs(line.y - next.y) > 2.1 * Math.min(line.size, next.size);
    const ended = /[.!?:…]["'”’)]*$/.test(line.text) && line.right < 0.8 * margin;
    if (!(larger || apart || ended || isNumber(line) || isNumber(next))) for (let at = line.end; at < text.length && text[at] === "\n"; at += 1) letters[at] = "\v";
  });
  // A page's number is not read out.
  for (const line of lines) if (isNumber(line)) for (let at = line.end - 1; at >= 0 && text[at] !== "\n"; at -= 1) letters[at] = " ";
  return letters.join("");
}

export interface PdfSpeech extends Source {
  /** Where some of a page's words are on it; empty until the page has been read. */
  boxes: (href: string, from: number, to: number) => Box[];
}

export function pdfSpeech(pdf: PDFDocumentProxy, scan: () => Promise<Scan | null>, language: string): PdfSpeech {
  const read = new Map<string, Awaited<ReturnType<typeof load>>>();
  return {
    hrefs: Array.from({ length: pdf.numPages }, (_, index) => `page=${index + 1}`),
    language,
    text: async (href) => {
      const page = await load(pdf, Number(href.replace("page=", "")), await scan());
      read.set(href, page);
      return flowing(page.text);
    },
    boxes: (href, from, to) => {
      const page = read.get(href);
      return page ? matchRects(page.text, from, to - from, page.toPage, page.along) : [];
    },
  };
}
