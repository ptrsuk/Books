import { describe, expect, it } from "vitest";
import { NO_PACE, readPage, timeFor, timeLeft } from "./pace";

describe("reading speed", () => {
  it("starts from a usual speed and moves to the reader's own", () => {
    expect(timeFor(NO_PACE, 1500)).toBe(60_000);
    let pace = NO_PACE;
    // Pages of 1500 characters in 30 seconds: twice the usual speed.
    for (let page = 0; page < 40; page += 1) pace = readPage(pace, 1500, 30_000);
    expect(timeFor(pace, 1500)).toBeGreaterThan(30_000);
    expect(timeFor(pace, 1500)).toBeLessThan(33_000);
  });

  it("leaves out pages leafed through, left open, or nearly empty", () => {
    expect(readPage(NO_PACE, 1500, 2_000)).toBe(NO_PACE);
    expect(readPage(NO_PACE, 1500, 20 * 60_000)).toBe(NO_PACE);
    expect(readPage(NO_PACE, 100, 5_000)).toBe(NO_PACE);
  });

  it("follows a change of pace", () => {
    let pace = NO_PACE;
    for (let page = 0; page < 400; page += 1) pace = readPage(pace, 1500, 30_000);
    for (let page = 0; page < 200; page += 1) pace = readPage(pace, 1500, 90_000);
    expect(timeFor(pace, 1500)).toBeGreaterThan(70_000);
  });

  it("says it no more closely than it is known", () => {
    expect(timeLeft(20_000, "chapter")).toBe("Less than a minute left in chapter");
    expect(timeLeft(4.4 * 60_000, "chapter")).toBe("4 min left in chapter");
    expect(timeLeft(183 * 60_000, "book")).toBe("3 hr 5 min left in book");
    expect(timeLeft(119 * 60_000, "book")).toBe("2 hr left in book");
  });
});
