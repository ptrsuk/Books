import { describe, expect, it } from "vitest";
import { POINT, rowsOf, scaleFor, twoAcross } from "./layout";

const A4 = { width: 595, height: 842 };
const SLIDE = { width: 960, height: 540 };

describe("two pages across", () => {
  it("is chosen on a wide screen for upright pages, and not on a phone or for slides", () => {
    expect(twoAcross("auto", 30, A4, 1440, 800)).toBe(true);
    expect(twoAcross("auto", 30, A4, 1180, 820)).toBe(true); // a tablet on its side
    expect(twoAcross("auto", 30, A4, 844, 390)).toBe(false); // a phone on its side
    expect(twoAcross("auto", 30, A4, 820, 1180)).toBe(false); // a tablet upright
    expect(twoAcross("auto", 30, SLIDE, 1440, 800)).toBe(false);
  });

  it("does as it is told otherwise, except for a PDF too short to pair", () => {
    expect(twoAcross("double", 30, A4, 390, 800)).toBe(true);
    expect(twoAcross("single", 30, A4, 1440, 800)).toBe(false);
    expect(twoAcross("double", 2, A4, 1440, 800)).toBe(false);
  });
});

describe("rows", () => {
  it("are one page each, or the cover alone and then pairs", () => {
    expect(rowsOf(3, false)).toEqual([[1], [2], [3]]);
    expect(rowsOf(6, true)).toEqual([[1], [2, 3], [4, 5], [6]]);
    expect(rowsOf(5, true)).toEqual([[1], [2, 3], [4, 5]]);
    expect(rowsOf(0, true)).toEqual([]);
  });
});

describe("scale", () => {
  it("fits the width, without stretching one page across a huge window", () => {
    expect(scaleFor("fit", A4, 619, 800, false)).toBeCloseTo(1);
    expect(scaleFor("fit", A4, 2400, 1200, false)).toBeCloseTo((1200 - 24) / 595);
  });

  it("fits a whole page when asked, whichever of width and height is the tighter", () => {
    const scale = scaleFor("page", A4, 1440, 866, false);
    expect(scale).toBeCloseTo(1);
    expect(A4.height * scale).toBeLessThanOrEqual(866);
    expect(scaleFor("page", A4, 320, 2000, false)).toBeCloseTo((320 - 24) / 595);
  });

  it("makes room for two", () => {
    const scale = scaleFor("fit", A4, 1440, 800, true);
    expect(A4.width * scale * 2 + 10 + 24).toBeCloseTo(1440);
  });

  it("takes a percentage as given, and has an answer before anything is measured", () => {
    expect(scaleFor(1.5, A4, 400, 800, false)).toBeCloseTo(1.5 * POINT);
    expect(scaleFor("fit", undefined, 400, 800, false)).toBe(POINT);
    expect(scaleFor("fit", A4, 0, 0, false)).toBe(POINT);
  });
});
