import { describe, expect, it } from "vitest";
import type { BookState, ProgressRow, Work } from "../api/types";
import { nextInSeries, seriesIn } from "./series";

const book = (id: string, series: string | null, index: number | null): Work =>
  ({
    id, title: id, sort_title: id, authors: [], series, series_index: index, description: null, language: null,
    cover_edition_id: null, created_at: 0, updated_at: 0,
    editions: [{ id: `${id}-e`, work_id: id, kind: "epub" }],
  }) as unknown as Work;
const done = (id: string, at = 1): ProgressRow =>
  ({ edition_id: `${id}-e`, locator: {}, percent: 1, finished: true, updated_at: at }) as unknown as ProgressRow;
const part = (id: string): ProgressRow =>
  ({ edition_id: `${id}-e`, locator: {}, percent: 0.3, finished: false, updated_at: 5 }) as unknown as ProgressRow;
const rows = (...list: ProgressRow[]) => Object.fromEntries(list.map((row) => [row.edition_id, row]));

const works = [book("c", "Saga", 3), book("a", "Saga", 1), book("b", "Saga", 2), book("x", null, null), book("z2", "Zed", null), book("z1", "Zed", 1)];

describe("series", () => {
  it("groups books by series in reading order, unnumbered last", () => {
    expect(seriesIn(works).map((each) => [each.name, each.works.map((work) => work.id)])).toEqual([
      ["Saga", ["a", "b", "c"]],
      ["Zed", ["z1", "z2"]],
    ]);
  });
  it("offers the book after the furthest finished one", () => {
    expect(nextInSeries(works, rows(done("a")), {}).map((next) => [next.work.id, next.after.id])).toEqual([["b", "a"]]);
    expect(nextInSeries(works, rows(done("a"), done("b")), {})[0]!.work.id).toBe("c");
  });
  it("offers nothing when the series is done, under way, or never started", () => {
    expect(nextInSeries(works, rows(done("a"), done("b"), done("c")), {})).toEqual([]);
    expect(nextInSeries(works, rows(done("a"), part("b")), {})).toEqual([]);
    expect(nextInSeries(works, {}, {})).toEqual([]);
  });
  it("does not offer a book that was given up", () => {
    const states = { b: { work_id: "b", status: "dropped", updated_at: 9 } as unknown as BookState };
    expect(nextInSeries(works, rows(done("a")), states)).toEqual([]);
  });
  it("puts the most recently finished series first", () => {
    expect(nextInSeries(works, rows(done("a", 1), done("z1", 7)), {}).map((next) => next.series)).toEqual(["Zed", "Saga"]);
  });
});
