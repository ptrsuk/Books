import { describe, expect, it } from "vitest";
import { fractionFor, progressionFor } from "./place";

describe("progressionFor", () => {
  it("opens the last page of a two-page chapter for a place near its end", () => {
    expect(progressionFor(0.988, 2000, 1000, true)).toBe(1);
    expect(progressionFor(0.4, 2000, 1000, true)).toBe(0);
    expect(progressionFor(0.5, 2000, 1000, true)).toBe(1);
  });

  it("picks the page that holds the place in a longer chapter", () => {
    // Ten pages: 0.55 of the text is on the sixth, which Readium calls 5/9.
    expect(progressionFor(0.55, 10_000, 1000, true)).toBeCloseTo(5 / 9, 6);
    expect(progressionFor(1, 10_000, 1000, true)).toBe(1);
    expect(progressionFor(0, 10_000, 1000, true)).toBe(0);
  });

  it("puts the place at the top of the window when scrolling", () => {
    expect(progressionFor(0.5, 10_000, 1000, false)).toBeCloseTo(5000 / 9000, 6);
    expect(progressionFor(0.99, 10_000, 1000, false)).toBe(1);
  });

  it("stays at the start of a chapter that fits on one page", () => {
    expect(progressionFor(0.7, 800, 1000, true)).toBe(0);
  });
});

describe("fractionFor", () => {
  it("gives the text fraction at the top of the page on screen", () => {
    // The last of two pages starts half-way through the chapter.
    expect(fractionFor(1, 2000, 1000)).toBe(0.5);
    expect(fractionFor(0, 2000, 1000)).toBe(0);
    expect(fractionFor(5 / 9, 10_000, 1000)).toBeCloseTo(0.5, 6);
  });

  it("round-trips with progressionFor", () => {
    const progression = progressionFor(0.73, 12_000, 1000, true);
    expect(progressionFor(fractionFor(progression, 12_000, 1000) + 0.001, 12_000, 1000, true)).toBeCloseTo(progression, 6);
  });
});
