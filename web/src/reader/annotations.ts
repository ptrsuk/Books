import type { Annotation, LocatorJson } from "../api/types";
import { getSync } from "../sync";
import { showToast } from "../ui/toasts";

// Highlights, notes and bookmarks as the reader makes them. The colour names
// and the locator shape are shared with the other apps (docs/api.md).

export const COLORS = ["yellow", "green", "blue", "pink", "purple"] as const;
export type Color = (typeof COLORS)[number];

const TINTS: Record<Color, string> = {
  yellow: "#f7d038",
  green: "#6fcf73",
  blue: "#62b0f5",
  pink: "#f58fb6",
  purple: "#b59bf2",
};

/** The colour to draw for a stored colour, which may be a name or any CSS colour. */
export function tint(color: string | null | undefined): string {
  if (!color) return TINTS.yellow;
  return TINTS[color as Color] ?? (/^#[0-9a-f]{3,8}$/i.test(color) ? color : TINTS.yellow);
}

/**
 * The colour to paint behind highlighted text: the tint mixed into the page,
 * so it reads as a marker on paper in light themes and stays calm in dark ones.
 */
export function wash(color: string | null | undefined, page: string, dark: boolean): string {
  const ink = channels(tint(color));
  const paper = channels(page);
  if (!ink || !paper) return tint(color);
  const share = dark ? 0.42 : 0.5;
  const mixed = ink.map((value, index) => Math.round(value * share + paper[index]! * (1 - share)));
  return `#${mixed.map((value) => value.toString(16).padStart(2, "0")).join("")}`;
}

function channels(hex: string): [number, number, number] | null {
  const match = /^#([0-9a-f]{6})$/i.exec(hex) ?? /^#([0-9a-f]{3})$/i.exec(hex);
  if (!match) return null;
  const digits = match[1]!.length === 3 ? match[1]!.replace(/./g, "$&$&") : match[1]!;
  return [0, 2, 4].map((at) => parseInt(digits.slice(at, at + 2), 16)) as [number, number, number];
}

/** A version 4 UUID. `crypto.randomUUID` is missing on plain HTTP pages. */
export function uuid(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** How much text around a highlight is kept to find it again. */
const CONTEXT = 48;

export interface Quote {
  highlight: string;
  before: string;
  after: string;
  /** How far through the chapter the quote starts, 0 to 1. */
  progression: number;
}

/** The quote a range covers, with enough of its surroundings to tell it from the same words elsewhere. */
export function quoteFromRange(range: Range): Quote | null {
  const highlight = range.toString();
  if (!highlight.trim()) return null;
  const doc = range.startContainer.ownerDocument;
  const body = doc?.body;
  if (!doc || !body) return null;
  const lead = doc.createRange();
  lead.selectNodeContents(body);
  lead.setEnd(range.startContainer, range.startOffset);
  const tail = doc.createRange();
  tail.selectNodeContents(body);
  tail.setStart(range.endContainer, range.endOffset);
  const before = lead.toString();
  const after = tail.toString();
  const length = before.length + highlight.length + after.length;
  return {
    highlight,
    before: before.slice(-CONTEXT),
    after: after.slice(0, CONTEXT),
    progression: length > 0 ? before.length / length : 0,
  };
}

interface Position {
  href: string;
  locations: { position?: number; progression?: number; totalProgression?: number };
}

/**
 * The locator stored for a quote: the chapter, where in it and in the book
 * the quote starts, and the text needed to find it again on any screen.
 */
export function quoteLocator(
  quote: Quote,
  chapter: { href: string; type: string; title?: string },
  positions: Position[],
): LocatorJson {
  const inChapter = positions.filter((position) => position.href === chapter.href);
  let nearest: Position | undefined;
  for (const position of inChapter) {
    if ((position.locations.progression ?? 0) <= quote.progression) nearest = position;
  }
  nearest ??= inChapter[0];
  const next = nearest ? positions[positions.indexOf(nearest) + 1] : undefined;
  let totalProgression = nearest?.locations.totalProgression;
  if (nearest && totalProgression !== undefined) {
    // Between this position and the next, in proportion.
    const from = nearest.locations.progression ?? 0;
    const sameChapter = next?.href === chapter.href;
    const to = sameChapter ? (next!.locations.progression ?? 1) : 1;
    const end = next?.locations.totalProgression ?? 1;
    const share = to > from ? Math.min(1, Math.max(0, (quote.progression - from) / (to - from))) : 0;
    totalProgression += (end - totalProgression) * share;
  }
  return {
    href: chapter.href,
    type: chapter.type,
    ...(chapter.title ? { title: chapter.title } : {}),
    locations: {
      progression: quote.progression,
      ...(nearest?.locations.position !== undefined ? { position: nearest.locations.position } : {}),
      ...(totalProgression !== undefined ? { totalProgression } : {}),
    },
    text: { highlight: quote.highlight, before: quote.before, after: quote.after },
  } as LocatorJson;
}

type Draft = Pick<Annotation, "edition_id" | "kind" | "locator"> & Partial<Pick<Annotation, "text" | "color">>;

export function createAnnotation(draft: Draft): string {
  const id = uuid();
  const now = Date.now();
  getSync().saveAnnotation({ text: null, color: null, ...draft, id, created_at: now, deleted: false });
  return id;
}

export function changeAnnotation(annotation: Annotation, change: Partial<Pick<Annotation, "kind" | "text" | "color">>) {
  getSync().saveAnnotation({ ...annotation, ...change });
}

/**
 * Deletes a mark and, unless `quiet`, offers for a few seconds to put it
 * back: a highlight with a long note is one slip of the finger from gone.
 */
export function deleteAnnotation(annotation: Annotation, quiet = false) {
  getSync().saveAnnotation({ ...annotation, deleted: true });
  if (quiet) return;
  const title = annotation.kind === "bookmark" ? "Bookmark removed" : annotation.text ? "Highlight and its note deleted" : "Highlight deleted";
  showToast(
    { title, dismissLabel: "OK", action: { label: "Undo", run: () => getSync().saveAnnotation({ ...annotation, deleted: false }) } },
    { key: "deleted-mark", seconds: 8 },
  );
}

/** The words a highlight covers, for lists. */
export function quoteOf(annotation: Annotation): string {
  const text = (annotation.locator as { text?: { highlight?: unknown } }).text?.highlight;
  return typeof text === "string" ? text.replace(/\s+/g, " ").trim() : "";
}

/** A short label of where an annotation is: its chapter or page, and how far in. */
export function whereOf(annotation: Annotation): string {
  const locator = annotation.locator as {
    title?: unknown;
    locations?: { totalProgression?: unknown; fragments?: unknown };
  };
  const parts: string[] = [];
  if (typeof locator.title === "string" && locator.title) parts.push(locator.title);
  const total = locator.locations?.totalProgression;
  if (typeof total === "number") parts.push(`${Math.round(total * 100)}%`);
  return parts.join(" · ");
}
