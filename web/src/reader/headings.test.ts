import { describe, expect, it } from "vitest";
import { headingsIn, looksLikeHeading, markHeadings, saysChapter } from "./headings";
import { linesOf, outlineFrom, runningLines, type Line } from "./pdf/headings";

describe("lines that name a chapter", () => {
  it.each(["Chapter 4", "CHAPTER XII.", "Chapter Seven: The Whale", "Part Two", "Epilogue", "Book One The Gathering", "Chapter 3 – Home"])("%s", (line) =>
    expect(saysChapter(line)).toBe(true),
  );
  it.each(["Part one of the plan was simple.", "Chapter and verse", "Introduction to the art of war in the north", "He read chapter 4", "Book a table"])(
    "not: %s",
    (line) => expect(saysChapter(line)).toBe(false),
  );
});

describe("lines that look like headings", () => {
  const line = { text: "The Long Way Home", scale: 1, bold: false, centred: false };
  it("needs more than one sign unless the line says so itself", () => {
    expect(looksLikeHeading(line)).toBe(false);
    expect(looksLikeHeading({ ...line, bold: true })).toBe(false);
    expect(looksLikeHeading({ ...line, bold: true, centred: true })).toBe(true);
    expect(looksLikeHeading({ ...line, scale: 1.5 })).toBe(true);
    expect(looksLikeHeading({ ...line, name: "chapter-title", centred: true })).toBe(true);
    expect(looksLikeHeading({ ...line, text: "Chapter 2", centred: true })).toBe(true);
    expect(looksLikeHeading({ ...line, text: "Chapter 2" })).toBe(false);
  });
  it("leaves sentences and ornaments alone", () => {
    expect(looksLikeHeading({ ...line, text: "He was gone.", bold: true, centred: true })).toBe(false);
    expect(looksLikeHeading({ ...line, text: "* * *", centred: true, scale: 1.5 })).toBe(false);
  });
});

describe("headings of a chapter", () => {
  const long = `<p>${"Words and more words. ".repeat(60)}</p>`;
  it("reads tags first, and otherwise the look of the lines", () => {
    const parse = (html: string) => new DOMParser().parseFromString(`<body>${html}</body>`, "text/html").body;
    expect(headingsIn(parse(`<h1>One</h1>${long}<h2>Inside</h2>`)).map(({ title, level }) => [title, level])).toEqual([["One", 0], ["Inside", 1]]);
    const untagged = `<p align="center"><b>Chapter 1</b></p>${long}<p class="chapter-head"><b>The Sea</b></p><p>Yes</p>`;
    expect(headingsIn(parse(untagged)).map(({ title }) => title)).toEqual(["Chapter 1", "The Sea"]);
  });
  it("gives a chapter a page of its own only when text comes before it", () => {
    document.body.innerHTML = `<h1>Chapter 1</h1><h2>Setting Out</h2>${long}<h1>Chapter 2</h1>${long}<p style="text-align:center;font-weight:700">Chapter 3</p>${long}`;
    delete document.body.dataset.headings;
    markHeadings(window);
    expect([...document.querySelectorAll("[data-new-page]")].map((each) => each.textContent)).toEqual(["Chapter 2", "Chapter 3"]);
    expect([...document.querySelectorAll("[data-heading]")].map((each) => each.textContent)).toEqual(["Chapter 3"]);
  });
});

describe("contents found in a PDF", () => {
  const line = (page: number, text: string, change: Partial<Line> = {}): Line => ({ page, text, size: 10, bold: false, down: 0.5, centred: false, ...change });
  const pages = Array.from({ length: 12 }, (_, index) => index + 1);
  const lines = pages.flatMap((page) => [
    line(page, "A HISTORY OF RIVERS", { down: 0.04, size: 14, bold: true, centred: true }),
    ...(page % 4 === 1 ? [line(page, `Chapter ${(page + 3) / 4}`, { down: 0.15, size: 18 }), line(page, "The Source", { down: 0.2, size: 16 })] : []),
    ...(page === 3 ? [line(page, "1.2 Mills and Weirs", { bold: true })] : []),
    line(page, "The river ran on past the mill and nobody in the valley hurried to follow it down."),
    line(page, String(page), { down: 0.96, centred: true }),
  ]);
  it("knows the header printed on every page from a heading", () => {
    expect(runningLines(lines, 12)).toEqual(new Set(["a history of rivers", "#"]));
  });
  it("lists chapters with their names, and sections under them", () => {
    expect(outlineFrom(lines, 12)).toEqual([
      { title: "Chapter 1: The Source", level: 0, page: 1 },
      { title: "1.2 Mills and Weirs", level: 1, page: 3 },
      { title: "Chapter 2: The Source", level: 0, page: 5 },
      { title: "Chapter 3: The Source", level: 0, page: 9 },
    ]);
  });
  it("offers nothing when every line is a heading, or none is", () => {
    expect(outlineFrom(pages.flatMap((page) => [1, 2, 3, 4, 5].map((n) => line(page, `Big ${n}`, { size: 30, down: n / 6 })).concat(line(page, "x".repeat(900)))), 12)).toEqual([]);
    expect(outlineFrom([line(1, "Only text here")], 1)).toEqual([]);
  });
  it("puts the pieces of a line together", () => {
    const item = (str: string, x: number, y: number, size = 12, width = 40) => ({ str, transform: [size, 0, 0, size, x, y], width, fontName: "f" });
    const [first, second] = linesOf([item("Chap", 280, 700), item("ter", 320, 700, 12, 20), item("One", 345, 700, 12, 20), item("Text", 50, 600)], 1, 612, 800, () => false);
    expect(first).toMatchObject({ text: "Chapter One", down: 0.125, size: 12 });
    expect(second).toMatchObject({ text: "Text", centred: false });
  });
});
