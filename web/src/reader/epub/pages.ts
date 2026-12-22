// Page numbers for a book that has none of its own. A page is a fixed amount
// of text, so "page 47" is the same place on every screen and at every text
// size, as it is in print.

/** About what a paperback page holds. */
export const CHARS_PER_PAGE = 1500;

export interface PageMap {
  total: number;
  /** For each chapter in reading order: its first page, and how many it has. */
  chapters: { href: string; first: number; count: number }[];
}

export function pageMap(chapters: { href: string; chars: number }[]): PageMap {
  let next = 1;
  const placed = chapters.map(({ href, chars }) => {
    const count = Math.max(1, Math.ceil(chars / CHARS_PER_PAGE));
    const first = next;
    next += count;
    return { href, first, count };
  });
  return { total: next - 1, chapters: placed };
}

/** The page holding a place, given as a fraction of its chapter's text. */
export function pageAt(map: PageMap, href: string, fraction: number): number | null {
  const chapter = map.chapters.find((each) => each.href === href);
  if (!chapter) return null;
  // A hair over, so a place that is exactly a page's start is on that page.
  const inside = Math.floor(Math.min(1, Math.max(0, fraction)) * chapter.count + 1e-6);
  return chapter.first + Math.min(chapter.count - 1, inside);
}

/** Where a page starts. */
export function placeOfPage(map: PageMap, page: number): { href: string; fraction: number } | null {
  const wanted = Math.min(map.total, Math.max(1, Math.round(page)));
  const chapter = map.chapters.find((each) => wanted < each.first + each.count);
  return chapter ? { href: chapter.href, fraction: (wanted - chapter.first) / chapter.count } : null;
}

/** Which screenful of its chapter a place is on, counted from 0, and how many there are. */
export function screenOf(progression: number, total: number, view: number): { index: number; count: number } {
  const count = view > 0 ? Math.max(1, Math.round(total / view)) : 1;
  return { index: Math.min(count - 1, Math.max(0, Math.round(progression * (count - 1)))), count };
}
