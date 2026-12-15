import { describe, expect, it } from "vitest";
import type { Annotation, Edition, Work } from "../api/types";
import { byBook, colorOf, gather, markedBooks, matches, NO_FILTER, openAt, placeLabel, takeTarget } from "./index";

const edition = (id: string, work_id: string, kind: Edition["kind"]) => ({ id, work_id, kind }) as Edition;
const work = (id: string, title: string, editions: Edition[], authors = ["A. Writer"]) =>
  ({ id, title, sort_title: title, authors, editions }) as Work;
const mark = (id: string, edition_id: string, extra: Partial<Annotation> = {}): Annotation => ({
  id,
  edition_id,
  kind: "highlight",
  locator: { href: "c1.xhtml", locations: { totalProgression: 0.5 }, text: { highlight: "The quick brown fox" } } as Annotation["locator"],
  text: null,
  color: "yellow",
  created_at: 1,
  updated_at: 1,
  deleted: false,
  ...extra,
});

const river = work("w1", "The River Book", [edition("e1", "w1", "epub"), edition("a1", "w1", "audio")]);
const field = work("w2", "Field Notes", [edition("p1", "w2", "pdf")], ["Émile Zola"]);
const works = [river, field];

describe("gather", () => {
  it("leaves deleted marks out and finds each mark's book", () => {
    const found = gather([mark("1", "e1"), mark("2", "p1"), mark("3", "e1", { deleted: true }), mark("4", "gone")], works);
    expect(found.map((each) => each.annotation.id)).toEqual(["1", "2", "4"]);
    expect(found[0]!.work).toBe(river);
    expect(found[1]!.edition?.kind).toBe("pdf");
    expect(found[2]!.work).toBeNull();
  });
});

describe("matches", () => {
  const [quote, note, bookmark, odd] = gather(
    [
      mark("1", "e1"),
      mark("2", "p1", { kind: "note", text: "Ask about the café", color: "pink" }),
      mark("3", "e1", { kind: "bookmark", color: null, locator: { title: "Chapter 3" } as Annotation["locator"] }),
      mark("4", "e1", { color: "chartreuse" }),
    ],
    works,
  );

  it("searches the quote, the note, the chapter, the title and the author, whatever the case or accents", () => {
    expect(matches(quote!, { ...NO_FILTER, query: "BROWN quick" })).toBe(true);
    expect(matches(quote!, { ...NO_FILTER, query: "quick slow" })).toBe(false);
    expect(matches(note!, { ...NO_FILTER, query: "cafe" })).toBe(true);
    expect(matches(note!, { ...NO_FILTER, query: "zola field" })).toBe(true);
    expect(matches(bookmark!, { ...NO_FILTER, query: "chapter 3" })).toBe(true);
  });

  it("filters by kind, colour and book", () => {
    expect(matches(note!, { ...NO_FILTER, kind: "note" })).toBe(true);
    expect(matches(quote!, { ...NO_FILTER, kind: "note" })).toBe(false);
    expect(matches(note!, { ...NO_FILTER, color: "pink" })).toBe(true);
    expect(matches(quote!, { ...NO_FILTER, color: "pink" })).toBe(false);
    expect(matches(bookmark!, { ...NO_FILTER, color: "yellow" })).toBe(false);
    expect(matches(quote!, { ...NO_FILTER, workId: "w2" })).toBe(false);
    expect(matches(note!, { ...NO_FILTER, workId: "w2" })).toBe(true);
  });

  it("treats a colour it does not know as yellow", () => {
    expect(colorOf(odd!.annotation)).toBe("yellow");
    expect(matches(odd!, { ...NO_FILTER, color: "yellow" })).toBe(true);
  });
});

describe("byBook", () => {
  it("puts the most recently marked book first and each book in reading order", () => {
    const at = (total: number) => ({ locations: { totalProgression: total } }) as Annotation["locator"];
    const groups = byBook(
      gather(
        [
          mark("late", "e1", { locator: at(0.9), updated_at: 5 }),
          mark("early", "e1", { locator: at(0.1), updated_at: 2 }),
          mark("pdf", "p1", { updated_at: 9 }),
          mark("lost", "gone", { updated_at: 1 }),
        ],
        works,
      ),
    );
    expect(groups.map((group) => group.work?.title ?? null)).toEqual(["Field Notes", "The River Book", null]);
    expect(groups[1]!.marks.map((each) => each.annotation.id)).toEqual(["early", "late"]);
  });

  it("lists the books with marks by title", () => {
    expect(markedBooks(gather([mark("1", "e1"), mark("2", "p1"), mark("3", "e1")], works)).map((each) => each.title)).toEqual([
      "Field Notes",
      "The River Book",
    ]);
  });
});

describe("placeLabel", () => {
  it("names the chapter and how far in, a PDF page, or a time", () => {
    const [epub, pdf, audio] = gather(
      [
        mark("1", "e1", { locator: { title: "Marsh", locations: { totalProgression: 0.426 } } as Annotation["locator"] }),
        mark("2", "p1", { locator: { locations: { fragments: ["page=12"], position: 12 } } as Annotation["locator"] }),
        mark("3", "a1", { locator: { type: "audio", position_ms: 3_725_000 } as unknown as Annotation["locator"] }),
      ],
      works,
    );
    expect(placeLabel(epub!)).toBe("Marsh · 43%");
    expect(placeLabel(pdf!)).toBe("Page 12");
    expect(placeLabel(audio!)).toBe("1:02:05");
  });
});

describe("the mark to open at", () => {
  it("is given only to the book it is in", () => {
    const wanted = mark("1", "e1");
    openAt(wanted);
    expect(takeTarget("p1")).toBeNull();
    expect(takeTarget("e1")).toBe(wanted);
  });
});
