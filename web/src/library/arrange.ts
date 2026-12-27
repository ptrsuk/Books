import type { BookState, ProgressRow, Work } from "../api/types";
import { latestProgress } from "./data";

// The orders the library can be put in.

export type Sort = "title" | "author" | "series" | "added" | "recent" | "progress" | "rating";

export const SORTS: { value: Sort; label: string }[] = [
  { value: "title", label: "Title" },
  { value: "author", label: "Author" },
  { value: "series", label: "Series" },
  { value: "added", label: "Recently added" },
  { value: "recent", label: "Recently opened" },
  { value: "progress", label: "How far along" },
  { value: "rating", label: "Your rating" },
];

// One collator, made once: far quicker than localeCompare over thousands of titles.
const alphabet = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });
const lastName = (work: Work) => (work.authors[0] ?? "￿").split(" ").pop()!.toLowerCase();

export function comparing(sort: Sort, progress: Record<string, ProgressRow>, states: Record<string, BookState>): (a: Work, b: Work) => number {
  const title = (a: Work, b: Work) => alphabet.compare(a.sort_title, b.sort_title);
  // Under way first, the furthest along at the top; then the finished; then the untouched.
  const along = (work: Work) => {
    const row = latestProgress(work, progress);
    return !row ? -1 : row.finished ? 0 : row.percent > 0 ? row.percent : -1;
  };
  switch (sort) {
    case "author":
      return (a, b) => alphabet.compare(lastName(a), lastName(b)) || title(a, b);
    case "series":
      // Books in no series come after those that are in one.
      return (a, b) =>
        Number(!a.series) - Number(!b.series) ||
        alphabet.compare(a.series ?? "", b.series ?? "") ||
        (a.series ? (a.series_index ?? Number.MAX_VALUE) - (b.series_index ?? Number.MAX_VALUE) : 0) ||
        title(a, b);
    case "added":
      return (a, b) => b.created_at - a.created_at || title(a, b);
    case "recent":
      return (a, b) => (latestProgress(b, progress)?.updated_at ?? 0) - (latestProgress(a, progress)?.updated_at ?? 0) || title(a, b);
    case "progress":
      return (a, b) => along(b) - along(a) || title(a, b);
    case "rating":
      return (a, b) => (states[b.id]?.rating ?? 0) - (states[a.id]?.rating ?? 0) || title(a, b);
    default:
      return title;
  }
}
