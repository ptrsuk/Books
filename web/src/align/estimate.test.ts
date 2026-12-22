import { describe, expect, it } from "vitest";
import type { Chapter } from "../api/types";
import { anchorsOf, chapterKey, roughAudio, roughBook } from "./estimate";

const written = (...titles: string[]): Chapter[] =>
  titles.map((title, index) => ({ index, title, level: 0, start_ms: null, href: `c${index}.xhtml#top` }));
const spoken = (...titles: string[]): Chapter[] =>
  titles.map((title, index) => ({ index, title, level: 0, start_ms: index * 1000, href: null }));

describe("pairing chapters by name", () => {
  it("reads numbers however they are written", () => {
    expect(chapterKey("Chapter 12: The Whale")).toEqual({ name: "the whale", number: 12 });
    expect(chapterKey("CHAPTER XIV.")).toEqual({ name: "", number: 14 });
    expect(chapterKey("Chapter Seven")).toEqual({ name: "", number: 7 });
    expect(chapterKey("Epilogue")).toEqual({ name: "epilogue", number: null });
    expect(chapterKey("Chapter Mix")).toEqual({ name: "chapter mix", number: null });
  });

  it("pairs by title, then by number, and skips credits", () => {
    const anchors = anchorsOf(
      { chapters: written("Title Page", "I", "Chapter 1. Loomings", "Chapter II", "Epilogue") },
      { chapters: spoken("Opening Credits", "Loomings", "Chapter 2", "Epilogue"), duration_ms: 5000 },
    );
    expect(anchors).toEqual([
      { href: "c2.xhtml", startMs: 1000, endMs: 2000 },
      { href: "c3.xhtml", startMs: 2000, endMs: 3000 },
      { href: "c4.xhtml", startMs: 3000, endMs: 5000 },
    ]);
  });

  it("does not guess when numbers repeat or chapters share a file", () => {
    expect(anchorsOf({ chapters: written("Chapter 1", "Chapter 1") }, { chapters: spoken("Chapter 1"), duration_ms: 9 })).toEqual([]);
    const shared = written("One Thing", "Another").map((each) => ({ ...each, href: `all.xhtml#${each.index}` }));
    expect(anchorsOf({ chapters: shared }, { chapters: spoken("One Thing", "Another"), duration_ms: 9 })).toEqual([]);
  });
});

describe("rough places", () => {
  const anchors = [{ href: "c1.xhtml", startMs: 1000, endMs: 3000 }];
  it("goes there and back within a paired chapter", () => {
    expect(roughAudio(anchors, "c1.xhtml", 0.25, 0.9, 10_000)).toBe(1500);
    expect(roughBook(anchors, 1500, 10_000)).toEqual({ href: "c1.xhtml", progression: 0.25 });
  });
  it("falls back to the share of the whole book", () => {
    expect(roughAudio(anchors, "c9.xhtml", 0.25, 0.9, 10_000)).toBe(9000);
    expect(roughBook(anchors, 9000, 10_000)).toEqual({ percent: 0.9 });
    expect(roughBook([], 5, 0)).toEqual({ percent: 0 });
  });
});
