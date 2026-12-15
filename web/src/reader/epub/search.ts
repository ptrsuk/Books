import type { LocatorJson } from "../../api/types";
import { quoteLocator } from "../annotations";
import type { OpenBook } from "./book";
import { splitFragment } from "./paths";

// Search inside a book: every chapter's text is read from the EPUB already
// in memory, so it works offline and needs nothing from the server.

export interface Hit {
  /** Where the words are, in the shape highlights use, so the page can show them. */
  locator: LocatorJson;
  chapter: string;
  before: string;
  match: string;
  after: string;
}

export interface Found {
  index: number;
  length: number;
}

/** The most results kept for one search. */
export const LIMIT = 300;
const SNIPPET = 60;

/** Turns what was typed into a pattern: case is ignored and any run of spaces matches any white space. */
export function pattern(query: string): RegExp | null {
  const words = query.trim().split(/\s+/).filter(Boolean);
  if (words.join("").length < 2) return null;
  const escaped = words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(escaped.join("\\s+"), "giu");
}

export function findAll(text: string, query: RegExp, limit: number): Found[] {
  const found: Found[] = [];
  query.lastIndex = 0;
  for (let match = query.exec(text); match && found.length < limit; match = query.exec(text)) {
    found.push({ index: match.index, length: match[0].length });
    if (match[0].length === 0) query.lastIndex += 1;
  }
  return found;
}

/** The name of the section each chapter file belongs to, from the table of contents. */
export function chapterTitles(book: OpenBook): Map<string, string> {
  const first = new Map<string, string>();
  for (const entry of book.toc) {
    const file = splitFragment(entry.href)[0];
    if (!first.has(file)) first.set(file, entry.title);
  }
  const titles = new Map<string, string>();
  let current = "";
  for (const link of book.publication.readingOrder.items) {
    current = first.get(link.href) ?? current;
    titles.set(link.href, current);
  }
  return titles;
}

/**
 * Searches the whole book, a chapter at a time so the page stays responsive.
 * `onHits` gets the results so far after each chapter that has any; the
 * search stops early when `signal` is aborted.
 */
export async function searchBook(
  book: OpenBook,
  query: string,
  signal: AbortSignal,
  onHits: (hits: Hit[]) => void,
): Promise<Hit[]> {
  const expression = pattern(query);
  const hits: Hit[] = [];
  if (!expression) return hits;
  const titles = chapterTitles(book);
  const positions = book.positions.map((position) => ({ href: position.href, locations: position.locations }));
  for (const link of book.publication.readingOrder.items) {
    if (signal.aborted || hits.length >= LIMIT) break;
    const text = book.text(link.href);
    const found = findAll(text, expression, LIMIT - hits.length);
    const chapter = titles.get(link.href) ?? "";
    for (const { index, length } of found) {
      const match = text.slice(index, index + length);
      const before = text.slice(Math.max(0, index - SNIPPET), index);
      const after = text.slice(index + length, index + length + SNIPPET);
      hits.push({
        chapter,
        before,
        match,
        after,
        locator: quoteLocator(
          {
            highlight: match,
            before: before.slice(-48),
            after: after.slice(0, 48),
            progression: text.length > 0 ? index / text.length : 0,
          },
          { href: link.href, type: link.type ?? "application/xhtml+xml", title: chapter || undefined },
          positions,
        ),
      });
    }
    if (found.length > 0) onHits([...hits]);
    // Let the page draw and take input between chapters.
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return hits;
}
