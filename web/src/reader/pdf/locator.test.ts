import { describe, expect, it } from "vitest";
import type { ProgressRow } from "../../api/types";
import { pageFromLocator, pdfLocator } from "./locator";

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
});
