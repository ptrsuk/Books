import { describe, expect, it } from "vitest";
import type { BookState, ProgressRow, Work } from "../api/types";
import { comparing, type Sort } from "./arrange";
import { firstRun, marked } from "./Inside";

const work = (id: string, more: Partial<Work> = {}): Work => ({
  id,
  title: id,
  sort_title: id,
  authors: [],
  series: null,
  series_index: null,
  description: null,
  language: null,
  cover_edition_id: null,
  created_at: 0,
  updated_at: 0,
  editions: [{ id: `${id}-e`, work_id: id, kind: "epub" } as Work["editions"][number]],
  ...more,
});
const row = (id: string, percent: number, finished = false, at = 1): [string, ProgressRow] => [
  `${id}-e`,
  { edition_id: `${id}-e`, locator: {}, percent, finished, updated_at: at },
];
const sorted = (works: Work[], sort: Sort, progress: [string, ProgressRow][] = [], states: Record<string, BookState> = {}) =>
  [...works].sort(comparing(sort, Object.fromEntries(progress), states)).map((each) => each.id);

describe("the library's orders", () => {
  it("puts series together, by number, and the rest after them", () => {
    const works = [work("Alone"), work("Z", { series: "Tide", series_index: 1 }), work("A", { series: "Tide", series_index: 10 }), work("B", { series: "Tide", series_index: 2 }), work("C", { series: "Ash" })];
    expect(sorted(works, "series")).toEqual(["C", "Z", "B", "A", "Alone"]);
  });
  it("puts the furthest along first, the finished after those under way", () => {
    expect(sorted([work("a"), work("b"), work("c"), work("d")], "progress", [row("b", 0.2), row("c", 1, true), row("d", 0.8)])).toEqual(["d", "b", "c", "a"]);
  });
  it("puts the best rated first", () => {
    const rated = (rating: number) => ({ rating }) as BookState;
    expect(sorted([work("a"), work("b"), work("c")], "rating", [], { b: rated(3), c: rated(4.5) })).toEqual(["c", "b", "a"]);
  });
});

it("marks the words found, and leaves out marks that lie over one another", () => {
  expect(marked("the river ran", [[4, 5]])).toEqual([
    { text: "the ", found: false },
    { text: "river", found: true },
    { text: " ran", found: false },
  ]);
  expect(marked("river", [[0, 5], [2, 1]])).toEqual([{ text: "river", found: true }]);
});

it("takes words that stand together as one", () => {
  expect(firstRun("a crooked post stood", [[2, 7], [10, 4]])).toEqual([2, 12]);
  expect(firstRun("a crooked old post", [[2, 7], [14, 4]])).toEqual([2, 7]);
});
