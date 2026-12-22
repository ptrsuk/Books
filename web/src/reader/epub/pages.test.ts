import { describe, expect, it } from "vitest";
import { CHARS_PER_PAGE, pageAt, pageMap, placeOfPage, screenOf } from "./pages";
import { offsetRange, textLength } from "./sentence";

describe("page numbers", () => {
  const map = pageMap([
    { href: "cover", chars: 0 },
    { href: "one", chars: CHARS_PER_PAGE * 4 },
    { href: "two", chars: CHARS_PER_PAGE * 2 + 1 },
  ]);

  it("runs on through the chapters", () => {
    expect(map.total).toBe(8);
    expect(pageAt(map, "cover", 0.7)).toBe(1);
    expect(pageAt(map, "one", 0)).toBe(2);
    expect(pageAt(map, "one", 0.5)).toBe(4);
    expect(pageAt(map, "one", 1)).toBe(5);
    expect(pageAt(map, "two", 1)).toBe(8);
    expect(pageAt(map, "gone", 0)).toBeNull();
  });

  it("goes to every page and comes back to the same number", () => {
    for (let page = 1; page <= map.total; page += 1) {
      const place = placeOfPage(map, page)!;
      expect(pageAt(map, place.href, place.fraction)).toBe(page);
    }
    expect(placeOfPage(map, 99)).toEqual(placeOfPage(map, 8));
  });

  it("counts screenfuls of a chapter", () => {
    expect(screenOf(0, 4000, 400)).toEqual({ index: 0, count: 10 });
    expect(screenOf(1, 4000, 400)).toEqual({ index: 9, count: 10 });
    expect(screenOf(4 / 9, 4000, 400)).toEqual({ index: 4, count: 10 });
    expect(screenOf(0, 400, 400)).toEqual({ index: 0, count: 1 });
  });
});

describe("finding a sentence by its offset", () => {
  it("counts characters with white space collapsed, across tags", () => {
    const doc = new DOMParser().parseFromString("<body><p>One  two.\n </p><p>Three <b>four</b>. Five.</p></body>", "text/html");
    // "One two. Three four. Five."
    expect(textLength(doc.body)).toBe(26);
    expect(offsetRange(doc, 9, 20)!.toString().replace(/\s+/g, " ").trim()).toBe("Three four.");
    expect(offsetRange(doc, 21, 26)!.toString()).toBe("Five.");
    expect(offsetRange(doc, 400, 500)).toBeNull();
  });
});
