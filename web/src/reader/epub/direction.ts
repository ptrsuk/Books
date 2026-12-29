// Which way a book reads. Most books turn left to right; Arabic, Hebrew and
// Persian ones turn right to left; Japanese and Chinese books set in vertical
// lines also turn right to left, and Readium shows each of their chapters as
// one long strip that scrolls sideways instead of cutting it into pages.

export interface Direction {
  /** The next page is to the left: the right arrow and a swipe to the left go back. */
  rightToLeft: boolean;
  /** Lines run top to bottom and the chapter scrolls sideways: "rl" towards the left, "lr" towards the right. */
  vertical: "rl" | "lr" | null;
}

const RIGHT_TO_LEFT = ["ar", "fa", "he"];
const CJK = ["zh", "ja", "ko"];

/**
 * The same rule Readium's navigator applies when it picks its stylesheets
 * (its `getScriptMode`, which it does not export): the book's first language
 * decides, and a Chinese, Japanese or Korean book is vertical only when its
 * spine also says it turns right to left.
 */
export function directionOf(languages: readonly string[] | undefined, progression: string | undefined): Direction {
  const language = languages?.[0]?.toLowerCase() ?? "";
  const starts = (codes: string[]) => codes.some((code) => language === code || language.startsWith(`${code}-`));
  if (starts(CJK)) return progression === "rtl" ? { rightToLeft: true, vertical: "rl" } : { rightToLeft: false, vertical: null };
  if (language.startsWith("mn-mong")) return { rightToLeft: false, vertical: "lr" };
  if (starts(RIGHT_TO_LEFT)) return { rightToLeft: true, vertical: null };
  return { rightToLeft: progression === "rtl", vertical: null };
}

/**
 * One screenful along a sideways strip. `offset` is how far the strip has been
 * scrolled from its start, `length` its whole length and `view` the width on
 * show. Returns the offset to scroll to, or null when the strip is already at
 * that end and the next or previous chapter is wanted instead.
 */
export function stripStep(offset: number, length: number, view: number, forward: boolean): number | null {
  const furthest = Math.max(0, length - view);
  // A line or two stays on screen so the eye keeps its place.
  const step = Math.max(1, view - Math.min(72, view * 0.12));
  if (forward) return offset >= furthest - 2 ? null : Math.min(furthest, offset + step);
  return offset <= 2 ? null : Math.max(0, offset - step);
}
