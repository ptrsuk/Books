import { describe, expect, it } from "vitest";
import { findAll, pattern } from "../epub/search";
import { matchRects, pageText, type Run, type ToPage } from "./search";

// A 200 x 100 point page; PDF space starts at the bottom-left.
const toPage: ToPage = (x, y) => [x / 200, (100 - y) / 100];
const run = (str: string, x: number, y: number, width: number, hasEOL = false): Run => ({
  str,
  transform: [10, 0, 0, 10, x, y],
  width,
  height: 10,
  hasEOL,
});

describe("pageText", () => {
  it("joins runs and breaks lines where PDF.js says a line ends", () => {
    const page = pageText([run("Call me", 10, 80, 70), run(" ", 80, 80, 5), run("Ishmael.", 85, 80, 80, true), run("Some years", 10, 60, 100)]);
    expect(page.text).toBe("Call me Ishmael.\nSome years");
    expect(page.runs.map((each) => each.start)).toEqual([0, 7, 8, 17]);
  });

  it("lets a phrase match across a line break", () => {
    const page = pageText([run("the white", 10, 80, 90, true), run("whale", 10, 60, 50)]);
    expect(findAll(page.text, pattern("white whale")!, 10)).toEqual([{ index: 4, length: 11 }]);
  });
});

describe("matchRects", () => {
  const page = pageText([run("the white", 10, 80, 90, true), run("whale", 10, 60, 50)]);

  it("boxes only the matched part of a run", () => {
    const [box] = matchRects(page, 4, 5, toPage);
    // "white" is characters 4 to 9 of a 9-character run 90 points wide starting at x = 10.
    expect(box![0]).toBeCloseTo(50 / 200, 3);
    expect(box![2]).toBeCloseTo(50 / 200, 3);
    // From a little under the baseline (y = 80) to most of the line's height above it.
    expect(box![1]).toBeCloseTo((100 - 88.2) / 100, 3);
    expect(box![3]).toBeCloseTo(10.4 / 100, 3);
  });

  it("gives one box per line for a match that wraps", () => {
    const rects = matchRects(page, 4, 11, toPage);
    expect(rects).toHaveLength(2);
    expect(rects[1]![0]).toBeCloseTo(10 / 200, 3);
    expect(rects[1]![2]).toBeCloseTo(50 / 200, 3);
  });

  it("boxes sideways text along its own direction", () => {
    const sideways = pageText([{ str: "up", transform: [0, 10, -10, 0, 100, 20], width: 20, height: 10 }]);
    const [box] = matchRects(sideways, 0, 2, toPage);
    expect(box![3]).toBeCloseTo(20 / 100, 3);
    expect(box![2]).toBeCloseTo(10.4 / 200, 3);
  });
});
