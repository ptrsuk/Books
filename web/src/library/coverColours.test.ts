import { describe, expect, it } from "vitest";
import { contrast } from "../reader/prefs";
import { coverColours, plainColours } from "./coverColours";

// The same covers, and the same answers, are in the app's CoverColoursTests.
const cover = (...parts: [count: number, colour: string][]) =>
  parts.flatMap(([count, colour]) =>
    Array.from({ length: count }, () => [...[1, 3, 5].map((at) => Number.parseInt(colour.slice(at, at + 2), 16)), 255]).flat(),
  );
const COVERS = {
  "gold on blue": cover([60, "#1d4e6b"], [40, "#c9a24a"]),
  "red with a little green": cover([80, "#a01c22"], [20, "#2c6b3a"]),
  "black and white": cover([70, "#101010"], [30, "#f2f2f2"]),
  "all yellow": cover([100, "#f2d43c"]),
  "all purple": cover([100, "#5a2d82"]),
  "nothing at all": [] as number[],
};

describe("the colours of a cover", () => {
  it("can be read, whatever the cover", () => {
    for (const [name, dots] of Object.entries(COVERS)) {
      const { ground, accent, onAccent, heading } = coverColours(dots);
      expect(contrast(ground, accent), `${name}: buttons on the ground`).toBeGreaterThan(7);
      expect(contrast(accent, onAccent), `${name}: words on a button`).toBeGreaterThan(7);
      expect(contrast(ground, "#f9f3e6"), `${name}: words on the ground`).toBeGreaterThan(10);
      expect(contrast(heading, "#f3ead6"), `${name}: names on the page`).toBeGreaterThan(6);
    }
  });

  it("stay what they are", () => {
    expect(Object.fromEntries(Object.entries(COVERS).map(([name, dots]) => [name, Object.values(coverColours(dots)).join(" ")]))).toMatchInlineSnapshot(`
      {
        "all purple": "#251038 #eec963 #1a0b28 #441d67",
        "all yellow": "#39320e #f3cf5e #29240a #494012",
        "black and white": "#1f2428 #eec963 #161a1d #3a444a",
        "gold on blue": "#0e2939 #eec763 #0a1d29 #184762",
        "nothing at all": "#1f2428 #eec963 #161a1d #3a444a",
        "red with a little green": "#390e10 #eec963 #290a0c #6a1b1e",
      }
    `);
  });

  it("come from the cloth of a book without one", () => {
    expect(plainColours("#5a2d82")).toEqual(coverColours(COVERS["all purple"]));
  });
});
