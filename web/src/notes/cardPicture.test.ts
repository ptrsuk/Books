import { describe, expect, it } from "vitest";
import { fitQuote, linesOf, tidyQuote } from "./cardPicture";

const measure = (text: string, size: number) => text.length * size * 0.5;

describe("a quote on a card", () => {
  it("loses the marks around it, but not those inside", () => {
    expect(tidyQuote("“Call me\n Ishmael.”")).toBe("Call me Ishmael.");
    expect(tidyQuote("“Yes,” he said. “No.”")).toBe("“Yes,” he said. “No.”");
  });
  it("breaks between words", () => {
    expect(linesOf("one two three four", 9, (text) => text.length)).toEqual(["one two", "three", "four"]);
  });
  it("is written as large as fits", () => {
    expect(fitQuote("Short.", 860, 760, measure).size).toBe(72);
    const long = fitQuote("some words ".repeat(60).trim(), 860, 760, measure);
    expect(long.size).toBeLessThan(72);
    expect(long.lines.join(" ")).not.toContain("…");
  });
  it("is cut short only when even the smallest letters do not fit", () => {
    const { size, lines } = fitQuote("some words ".repeat(400).trim(), 860, 760, measure);
    expect(size).toBe(32);
    expect(lines.length * size * 1.42).toBeLessThanOrEqual(760);
    expect(lines.at(-1)).toMatch(/…$/);
  });
});
