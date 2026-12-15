import type { BookState, ProgressRow, Work } from "../api/types";
import { Store } from "../store";
import { standingOf } from "./standing";

export interface Series {
  name: string;
  /** In reading order: by number, books without one last, then by title. */
  works: Work[];
}

const order = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

export function inOrder(works: Work[]): Work[] {
  return [...works].sort(
    (a, b) =>
      (a.series_index ?? Number.POSITIVE_INFINITY) - (b.series_index ?? Number.POSITIVE_INFINITY) ||
      order.compare(a.sort_title, b.sort_title),
  );
}

/** Every series in the library, by name. */
export function seriesIn(works: Work[]): Series[] {
  const found = new Map<string, Work[]>();
  for (const work of works) {
    if (!work.series) continue;
    const list = found.get(work.series);
    if (list) list.push(work);
    else found.set(work.series, [work]);
  }
  return [...found]
    .map(([name, list]) => ({ name, works: inOrder(list) }))
    .sort((a, b) => order.compare(a.name, b.name));
}

export interface NextUp {
  series: string;
  work: Work;
  /** The book finished before it. */
  after: Work;
  /** When that book was finished, for putting the newest first. */
  at: number;
}

/**
 * For each series with a finished book: the first book after the furthest
 * finished one that has not been started, unless one of the series is being
 * read now (that one is on the Continue shelf already) or the next was given up.
 */
export function nextInSeries(
  works: Work[],
  progress: Record<string, ProgressRow>,
  states: Record<string, BookState>,
): NextUp[] {
  const out: NextUp[] = [];
  for (const { name, works: books } of seriesIn(works)) {
    const standings = books.map((work) => standingOf(work, progress, states));
    if (standings.some((each) => each.status === "reading")) continue;
    let last = -1;
    standings.forEach((each, index) => {
      if (each.status === "finished") last = index;
    });
    if (last === -1 || last === books.length - 1) continue;
    const next = standings[last + 1]!;
    if (next.status === "dropped" || next.status === "finished") continue;
    out.push({ series: name, work: books[last + 1]!, after: books[last]!, at: standings[last]!.at });
  }
  return out.sort((a, b) => b.at - a.at);
}

/** "Book 2", "Book 2.5", or nothing for a book without a number. */
export const numberLabel = (work: Work) => (work.series_index != null ? `Book ${work.series_index}` : "");

/** The series the library is showing, when it is showing one. */
export const openSeries = new Store<string | null>(null);
