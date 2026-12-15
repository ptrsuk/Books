import type { Annotation, Edition, Work } from "../api/types";
import { COLORS, quoteOf, type Color } from "../reader/annotations";

// Everything marked in every book, for the "Highlights and notes" screen.
// It is worked out from the annotations the sync engine already keeps, so it
// needs no request and works offline.

export type KindFilter = "all" | "highlight" | "note" | "bookmark";

export interface Marked {
  annotation: Annotation;
  /** The book it is in, or null when that book has left the library. */
  work: Work | null;
  edition: Edition | null;
}

export interface Filter {
  query: string;
  kind: KindFilter;
  color: Color | null;
  /** A work id, or null for every book. */
  workId: string | null;
}

export const NO_FILTER: Filter = { query: "", kind: "all", color: null, workId: null };

/** The colour an annotation is drawn in: unknown or missing means yellow, as everywhere. */
export function colorOf(annotation: Annotation): Color {
  return (COLORS as readonly string[]).includes(annotation.color ?? "") ? (annotation.color as Color) : "yellow";
}

/** Every annotation that is not deleted, with its book. */
export function gather(annotations: Iterable<Annotation>, works: Work[]): Marked[] {
  const editions = new Map<string, { work: Work; edition: Edition }>();
  for (const work of works) for (const edition of work.editions) editions.set(edition.id, { work, edition });
  const found: Marked[] = [];
  for (const annotation of annotations) {
    if (annotation.deleted) continue;
    const home = editions.get(annotation.edition_id);
    found.push({ annotation, work: home?.work ?? null, edition: home?.edition ?? null });
  }
  return found;
}

const fold = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();

export function matches(marked: Marked, filter: Filter): boolean {
  const { annotation, work } = marked;
  if (filter.kind !== "all" && annotation.kind !== filter.kind) return false;
  if (filter.workId && work?.id !== filter.workId) return false;
  // Bookmarks have no colour of their own, so a colour filter leaves them out.
  if (filter.color && (annotation.kind === "bookmark" || colorOf(annotation) !== filter.color)) return false;
  const words = fold(filter.query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const title = (annotation.locator as { title?: unknown }).title;
  const text = fold(
    [quoteOf(annotation), annotation.text ?? "", typeof title === "string" ? title : "", work?.title ?? "", ...(work?.authors ?? [])].join(
      " ",
    ),
  );
  return words.every((word) => text.includes(word));
}

/** How far into the book an annotation sits, for reading order. */
function place(annotation: Annotation): number {
  const locations = (annotation.locator as { locations?: Record<string, unknown>; position_ms?: unknown }).locations;
  const total = locations?.totalProgression;
  if (typeof total === "number") return total;
  const position = locations?.position;
  if (typeof position === "number") return position;
  const ms = (annotation.locator as { position_ms?: unknown }).position_ms;
  return typeof ms === "number" ? ms : 0;
}

export interface BookGroup {
  /** The work's id, or the edition's when the book is gone. */
  key: string;
  work: Work | null;
  marks: Marked[];
  /** When anything in the group last changed. */
  latest: number;
}

/** Groups by book, the most recently marked book first, each in reading order. */
export function byBook(all: Marked[]): BookGroup[] {
  const groups = new Map<string, BookGroup>();
  for (const marked of all) {
    const key = marked.work?.id ?? marked.annotation.edition_id;
    const group = groups.get(key) ?? { key, work: marked.work, marks: [], latest: 0 };
    group.marks.push(marked);
    group.latest = Math.max(group.latest, marked.annotation.updated_at);
    groups.set(key, group);
  }
  const sorted = [...groups.values()].sort((a, b) => b.latest - a.latest);
  for (const group of sorted) {
    group.marks.sort(
      (a, b) =>
        a.annotation.edition_id.localeCompare(b.annotation.edition_id) ||
        place(a.annotation) - place(b.annotation) ||
        a.annotation.created_at - b.annotation.created_at,
    );
  }
  return sorted;
}

/** The books that have anything marked, by title, for the book filter. */
export function markedBooks(all: Marked[]): Work[] {
  const works = new Map<string, Work>();
  for (const marked of all) if (marked.work) works.set(marked.work.id, marked.work);
  return [...works.values()].sort((a, b) => (a.sort_title || a.title).localeCompare(b.sort_title || b.title));
}

/** Where a mark is, in words: chapter and how far in, a PDF page, or a time in an audiobook. */
export function placeLabel(marked: Marked): string {
  const locator = marked.annotation.locator as {
    title?: unknown;
    position_ms?: unknown;
    locations?: { totalProgression?: unknown; position?: unknown; fragments?: unknown };
  };
  const parts: string[] = [];
  if (typeof locator.title === "string" && locator.title) parts.push(locator.title);
  if (marked.edition?.kind === "pdf") {
    const fragment = Array.isArray(locator.locations?.fragments)
      ? locator.locations.fragments.map((each) => /^page=(\d+)$/.exec(String(each))?.[1]).find(Boolean)
      : undefined;
    const page = fragment ?? (typeof locator.locations?.position === "number" ? String(locator.locations.position) : undefined);
    if (page) parts.push(`Page ${page}`);
  } else if (typeof locator.position_ms === "number") {
    const seconds = Math.floor(locator.position_ms / 1000);
    const clock = [Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60), seconds % 60];
    parts.push(`${clock[0]}:${String(clock[1]).padStart(2, "0")}:${String(clock[2]).padStart(2, "0")}`);
  } else if (typeof locator.locations?.totalProgression === "number") {
    parts.push(`${Math.round(locator.locations.totalProgression * 100)}%`);
  }
  return parts.join(" · ");
}

/**
 * A mark to open a book at, handed from the list to the reader.
 */
let target: Annotation | null = null;

export function openAt(annotation: Annotation) {
  target = annotation;
}

export function takeTarget(editionId: string): Annotation | null {
  if (target?.edition_id !== editionId) return null;
  const taken = target;
  // Cleared a moment later rather than at once: in development React runs
  // the reader's opening twice, and both runs must find it.
  window.setTimeout(() => {
    if (target === taken) target = null;
  }, 2000);
  return taken;
}
