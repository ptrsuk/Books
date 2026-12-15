import { describe, expect, it } from "vitest";
import type { ProgressRow } from "../../api/types";
import { mergeRects, pageFromLocator, pdfHighlightLocator, pdfLocator, rectsOf } from "./locator";

const row = (locator: Record<string, unknown>, percent = 0, finished = false): ProgressRow => ({
  edition_id: "e",
  locator,
  percent,
  finished,
  updated_at: 1,
});

describe("PDF locators", () => {
  it("round-trips a page", () => {
    expect(pageFromLocator(row(pdfLocator(9, 14)), 14)).toBe(9);
  });

  it("reads the page from whichever field another app wrote", () => {
    expect(pageFromLocator(row({ href: "x.pdf", locations: { fragments: ["page=3"] } }), 10)).toBe(3);
    expect(pageFromLocator(row({ href: "x.pdf", locations: { position: 4 } }), 10)).toBe(4);
    expect(pageFromLocator(row({ href: "x.pdf", locations: { totalProgression: 0.5 } }), 10)).toBe(6);
    expect(pageFromLocator(row({}, 0.25), 8)).toBe(3);
  });

  it("starts from the beginning when there is nothing saved, or the book was finished", () => {
    expect(pageFromLocator(undefined, 10)).toBeNull();
    expect(pageFromLocator(row({}), 10)).toBeNull();
    expect(pageFromLocator(row(pdfLocator(9, 14), 1, true), 14)).toBeNull();
  });

  it("joins the pieces of a selection into one box per line", () => {
    const merged = mergeRects([
      [0.1, 0.1, 0.2, 0.02],
      [0.3, 0.101, 0.2, 0.02],
      [0.1, 0.13, 0.15, 0.02],
      [0.12, 0.132, 0.05, 0.016],
      [0, 0.5, 0, 0.02],
    ]);
    expect(merged).toEqual([
      [0.1, 0.1, 0.4, 0.021],
      [0.1, 0.13, 0.15, 0.02],
    ]);
  });

  it("keeps separate boxes far apart on one line, as in two columns", () => {
    expect(mergeRects([[0.1, 0.1, 0.2, 0.02], [0.6, 0.1, 0.2, 0.02]])).toHaveLength(2);
  });

  it("writes and reads a highlight's page and boxes", () => {
    const locator = pdfHighlightLocator(3, 10, "some words", [[0.1, 0.2, 0.3, 0.02]], { width: 600, height: 800 });
    expect(locator).toMatchObject({ href: "publication.pdf", title: "Page 3", text: { highlight: "some words" } });
    expect(rectsOf(locator)).toEqual([[0.1, 0.2, 0.3, 0.02]]);
    expect(rectsOf({ rects: [[1, 2, 3], "x", [0, 0, 1, Number.NaN]] })).toEqual([]);
    // The same boxes in PDF points from the bottom-left, as the Apple app writes and reads them.
    expect((locator as { locations: { rects: number[][] } }).locations.rects).toEqual([[60, 624, 180, 16]]);
  });

  it("reads a highlight written in page points from the bottom-left", () => {
    const theirs = { href: "publication.pdf", locations: { position: 3, rects: [[60, 624, 180, 16]] } };
    const [rect] = rectsOf(theirs, { width: 600, height: 800 });
    expect(rect!.map((value) => Math.round(value * 1000) / 1000)).toEqual([0.1, 0.2, 0.3, 0.02]);
    expect(rectsOf(theirs)).toEqual([]);
  });
});
