import { describe, expect, it } from "vitest";
import { quoteFromRange, quoteLocator, tint, uuid, wash } from "./annotations";

describe("annotations", () => {
  it("makes version 4 UUIDs", () => {
    const id = uuid();
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(uuid()).not.toBe(id);
  });

  it("draws named colours, hex colours, and yellow for anything else", () => {
    expect(tint("blue")).toBe("#62b0f5");
    expect(tint("#abcdef")).toBe("#abcdef");
    expect(tint("url(x)")).toBe(tint("yellow"));
    expect(tint(null)).toBe(tint("yellow"));
  });

  it("mixes the highlight colour into the page", () => {
    expect(wash("#ff0000", "#ffffff", false)).toBe("#ff8080");
    expect(wash("#fff", "#000", true)).toBe("#6b6b6b");
  });

  it("takes a quote with its surroundings from a range across elements", () => {
    document.body.innerHTML = "<p>Call me <em>Ishmael</em>. Some years ago</p><p>never mind how long precisely.</p>";
    const em = document.querySelector("em")!.firstChild!;
    const tail = document.querySelector("p")!.lastChild!;
    const range = document.createRange();
    range.setStart(em, 0);
    range.setEnd(tail, 6);
    const quote = quoteFromRange(range)!;
    expect(quote.highlight).toBe("Ishmael. Some");
    expect(quote.before).toBe("Call me ");
    expect(quote.after.startsWith(" years agonever mind")).toBe(true);
    expect(quote.after.length).toBeLessThanOrEqual(48);
    expect(quote.progression).toBeCloseTo(8 / document.body.textContent!.length);
  });

  it("returns nothing for an empty selection", () => {
    document.body.innerHTML = "<p>text</p>";
    const range = document.createRange();
    range.setStart(document.body, 0);
    range.collapse(true);
    expect(quoteFromRange(range)).toBeNull();
  });

  it("places a quote among the book's positions", () => {
    const positions = [
      { href: "a.xhtml", locations: { position: 1, progression: 0, totalProgression: 0 } },
      { href: "b.xhtml", locations: { position: 2, progression: 0, totalProgression: 0.25 } },
      { href: "b.xhtml", locations: { position: 3, progression: 0.5, totalProgression: 0.5 } },
      { href: "c.xhtml", locations: { position: 4, progression: 0, totalProgression: 0.75 } },
    ];
    const quote = { highlight: "whale", before: "the ", after: " swam", progression: 0.75 };
    const locator = quoteLocator(quote, { href: "b.xhtml", type: "application/xhtml+xml", title: "Two" }, positions);
    expect(locator).toEqual({
      href: "b.xhtml",
      type: "application/xhtml+xml",
      title: "Two",
      locations: { progression: 0.75, position: 3, totalProgression: 0.625 },
      text: { highlight: "whale", before: "the ", after: " swam" },
    });
  });
});
