import { describe, expect, it } from "vitest";
import { directionOf, stripStep } from "./direction";

describe("directionOf", () => {
  it("turns left to right unless the book says otherwise", () => {
    expect(directionOf(["en"], undefined)).toEqual({ rightToLeft: false, vertical: null });
    expect(directionOf(undefined, undefined)).toEqual({ rightToLeft: false, vertical: null });
    expect(directionOf(["en"], "rtl")).toEqual({ rightToLeft: true, vertical: null });
  });

  it("turns Arabic, Hebrew and Persian books right to left whatever the spine says", () => {
    expect(directionOf(["ar"], undefined).rightToLeft).toBe(true);
    expect(directionOf(["he-IL"], "ltr").rightToLeft).toBe(true);
    expect(directionOf(["fa", "en"], undefined).rightToLeft).toBe(true);
    // Only the first language counts, and "arn" is not Arabic.
    expect(directionOf(["en", "ar"], undefined).rightToLeft).toBe(false);
    expect(directionOf(["arn"], undefined).rightToLeft).toBe(false);
  });

  it("sets a Japanese book in vertical lines only when its pages turn right to left", () => {
    expect(directionOf(["ja"], "rtl")).toEqual({ rightToLeft: true, vertical: "rl" });
    expect(directionOf(["zh-TW"], "rtl").vertical).toBe("rl");
    expect(directionOf(["ja"], undefined)).toEqual({ rightToLeft: false, vertical: null });
    expect(directionOf(["ja"], "ltr").vertical).toBeNull();
    expect(directionOf(["mn-Mong"], undefined)).toEqual({ rightToLeft: false, vertical: "lr" });
    expect(directionOf(["mn"], undefined).vertical).toBeNull();
  });
});

describe("stripStep", () => {
  it("moves most of a screen and keeps a little in sight", () => {
    expect(stripStep(0, 5000, 1000, true)).toBe(928);
    expect(stripStep(928, 5000, 1000, false)).toBe(0);
    expect(stripStep(2000, 5000, 1000, false)).toBe(1072);
  });

  it("stops at the ends of the strip", () => {
    expect(stripStep(3500, 5000, 1000, true)).toBe(4000);
    expect(stripStep(4000, 5000, 1000, true)).toBeNull();
    expect(stripStep(3999, 5000, 1000, true)).toBeNull();
    expect(stripStep(0, 5000, 1000, false)).toBeNull();
    expect(stripStep(300, 5000, 1000, false)).toBe(0);
  });

  it("asks for the next chapter when the whole chapter is on show", () => {
    expect(stripStep(0, 800, 1000, true)).toBeNull();
    expect(stripStep(0, 800, 1000, false)).toBeNull();
  });
});
