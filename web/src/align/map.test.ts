import { describe, expect, it } from "vitest";
import { firstOnPage, heardBetween, heardOnPage, isMap, sentenceAt, toAudio, toBook, type AlignmentMap, boxesOf, isForgiving, nearAudio, nearBook } from "./map";

const map: AlignmentMap = {
  version: 1,
  resources: [
    { href: "front.xhtml", chars: 1000 },
    { href: "ch1.xhtml", chars: 10000 },
    { href: "ch2.xhtml", chars: 20000 },
    { href: "notes.xhtml", chars: 50000 },
  ],
  points: [
    [1, 0, 30_000],
    [1, 500, 60_000],
    [1, 9000, 600_000],
    [2, 200, 700_000],
    [2, 10000, 1_300_000],
  ],
};

describe("alignment map", () => {
  it("finds the audio for a place in the book", () => {
    expect(toAudio(map, "ch1.xhtml", 0)).toBe(30_000);
    expect(toAudio(map, "ch1.xhtml", 0.06)).toBe(60_000);
    expect(toAudio(map, "ch1.xhtml", 0.95)).toBe(600_000);
    expect(toAudio(map, "ch2.xhtml", 0.5)).toBe(1_300_000);
    // A stretch that was not matched still starts from the last sentence that was.
    expect(toAudio(map, "ch1.xhtml", 0.6)).toBe(60_000);
  });

  it("uses the sentence just ahead at the top of a chapter", () => {
    expect(toAudio(map, "ch2.xhtml", 0)).toBe(700_000);
  });

  it("refuses where the book has no audio nearby", () => {
    expect(toAudio(map, "front.xhtml", 0.5)).toBeNull();
    expect(toAudio(map, "notes.xhtml", 0.5)).toBeNull();
    expect(toAudio(map, "missing.xhtml", 0)).toBeNull();
  });

  it("finds the place in the book for a time", () => {
    expect(toBook(map, 61_000)).toEqual({ href: "ch1.xhtml", progression: 0.05 });
    expect(toBook(map, 700_000)).toEqual({ href: "ch2.xhtml", progression: 0.01 });
    expect(toBook(map, 10_000)).toEqual({ href: "ch1.xhtml", progression: 0 });
  });

  it("refuses where the audio has no text nearby", () => {
    expect(toBook(map, 300_000)).toBeNull();
    expect(toBook(map, 2_000_000)).toBeNull();
    expect(toBook({ ...map, points: [[1, 0, 500_000]] }, 0)).toBeNull();
  });

  it("recognises a usable map", () => {
    expect(isMap(map)).toBe(true);
    expect(isMap({ resources: [], points: [[1, 2]] })).toBe(false);
    expect(isMap(null)).toBe(false);
  });

  it("starts from the first sentence that begins on the page", () => {
    expect(firstOnPage(map, "ch1.xhtml", 0.01, 0.1)).toBe(60_000);
    expect(firstOnPage(map, "ch1.xhtml", 0, 0.1)).toBe(30_000);
    expect(firstOnPage(map, "ch1.xhtml", 0.1, 0.2)).toBeNull();
    expect(firstOnPage(map, "front.xhtml", 0, 1)).toBeNull();
    expect(firstOnPage(map, "gone.xhtml", 0, 1)).toBeNull();
  });

  it("names the sentence being spoken, and where it ends", () => {
    expect(sentenceAt(map, 61_000)).toEqual({ href: "ch1.xhtml", from: 500, to: 9000, startMs: 60_000, endMs: 600_000 });
    expect(sentenceAt(map, 601_000)).toMatchObject({ href: "ch1.xhtml", from: 9000, to: 10_000, endMs: 700_000 });
    expect(sentenceAt(map, 1_000)).toBeNull();
    // Two minutes past the last sentence there is nothing to point at.
    expect(sentenceAt(map, 1_500_000)).toBeNull();
  });
});

describe("heardOnPage", () => {
  const book: AlignmentMap = {
    version: 1,
    resources: [{ href: "ch1.xhtml", chars: 10000 }, { href: "ch2.xhtml", chars: 20000 }],
    points: [[0, 0, 30_000], [0, 500, 60_000], [0, 9000, 600_000], [1, 200, 700_000]],
  };
  it("is true only for words on that page of that chapter", () => {
    expect(heardOnPage(book, 65_000, "ch1.xhtml", 0, 0.1)).toBe(true);
    expect(heardOnPage(book, 65_000, "ch1.xhtml", 0.1, 0.2)).toBe(false);
    expect(heardOnPage(book, 610_000, "ch1.xhtml", 0, 0.1)).toBe(false);
    expect(heardOnPage(book, 65_000, "ch2.xhtml", 0, 0.1)).toBe(false);
  });

  it("gathers what was said between two moments, across chapters", () => {
    expect(heardBetween(map, 65_000, 90_000)).toEqual([{ href: "ch1.xhtml", from: 500, to: 9000 }]);
    expect(heardBetween(map, 610_000, 705_000)).toEqual([
      { href: "ch1.xhtml", from: 9000, to: 10_000 },
      { href: "ch2.xhtml", from: 200, to: 10_000 },
    ]);
    expect(heardBetween(map, 0, 10_000)).toEqual([]);
  });
});

describe("a PDF, and an audiobook that tells the book differently", () => {
  // Three pages of 1000 characters; page 2 has nothing that was matched.
  const map: AlignmentMap = {
    version: 1,
    loose: true,
    resources: [1, 2, 3].map((page) => ({
      href: `page=${page}`,
      chars: 1000,
      lines: [
        [0, 0.1, 0.1, 0.8, 0.02],
        [500, 0.1, 0.13, 0.4, 0.02],
      ],
    })),
    points: [
      [0, 100, 10_000],
      [0, 200, 14_000],
      [2, 500, 314_000],
    ],
  };

  it("gives a page with no match a place between its neighbours", () => {
    expect(toAudio(map, "page=2", 0)).toBeNull();
    // 800 of the 2300 characters from the last match to the next, over 300 s.
    expect(nearAudio(map, "page=2", 0)).toBe(14_000 + Math.round((800 / 2300) * 300_000));
    expect(nearAudio(map, "page=1", 0)).toBe(10_000);
    expect(nearAudio(map, "page=3", 1)).toBe(314_000);
    const back = nearBook(map, nearAudio(map, "page=2", 0.25)!)!;
    expect(back.href).toBe("page=2");
    expect(back.progression).toBeCloseTo(0.25, 2);
    expect(nearBook(map, 0)).toEqual({ href: "page=1", progression: 0.1 });
  });

  it("goes by a hint where there is one, but marks nothing by it", () => {
    const hinted: AlignmentMap = { ...map, hints: [[1, 500, 40_000]] };
    expect(nearAudio(hinted, "page=2", 0.5)).toBe(40_000);
    expect(nearBook(hinted, 40_000)).toEqual({ href: "page=2", progression: 0.5 });
    expect(sentenceAt(hinted, 40_000)).toBeNull();
    expect(toAudio(hinted, "page=2", 0.5)).toBeNull();
  });

  it("marks a sentence where the two agree, and nothing while they do not", () => {
    expect(sentenceAt(map, 12_000)).toMatchObject({ href: "page=1", from: 100, to: 200 });
    expect(sentenceAt(map, 16_000)).toMatchObject({ from: 200, to: 420 });
    expect(sentenceAt(map, 40_000)).toBeNull();
  });

  it("knows where on the page a passage is", () => {
    const boxes = boxesOf(map, { href: "page=1", from: 250, to: 750 });
    expect(boxes.map((box) => box.map((n) => Number(n.toFixed(3))))).toEqual([
      [0.5, 0.1, 0.4, 0.02],
      [0.1, 0.13, 0.2, 0.02],
    ]);
    expect(isForgiving(map)).toBe(true);
    expect(isForgiving({ version: 1, resources: [{ href: "a.xhtml", chars: 5 }], points: [] })).toBe(false);
  });
});
