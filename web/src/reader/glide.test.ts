import { describe, expect, it } from "vitest";
import { startOf, swipeWay } from "./glide";

describe("a swipe", () => {
  it("turns the pages the way that is chosen, and not the other", () => {
    expect(swipeWay(-120, 10, 200, false)).toBe(1);
    expect(swipeWay(120, 10, 200, false)).toBe(-1);
    expect(swipeWay(10, -120, 200, true)).toBe(1);
    expect(swipeWay(10, 120, 200, true)).toBe(-1);
    expect(swipeWay(-120, 10, 200, true)).toBe(0);
    expect(swipeWay(10, -120, 200, false)).toBe(0);
  });

  it("has to be long, straight and quick enough", () => {
    expect(swipeWay(-30, 0, 200, false)).toBe(0);
    expect(swipeWay(-60, 55, 200, false)).toBe(0);
    expect(swipeWay(-120, 0, 1500, false)).toBe(0);
  });
});

it("brings a page in from the side it is on", () => {
  expect(startOf(1, false)[0]).toBeGreaterThan(0);
  expect(startOf(-1, false)[0]).toBeLessThan(0);
  expect(startOf(1, false, true)[0]).toBeLessThan(0);
  expect(startOf(1, true)).toEqual([0, expect.any(Number)]);
});
