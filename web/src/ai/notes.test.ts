import { describe, expect, it } from "vitest";
import { answerPieces, calledBy, daysAway, mayBeName, latelyAt, namesIn, onPage, partsBefore, peopleAt, spotOf, storyAt, type BookNotes } from "./notes";

const notes: BookNotes = {
  source: "e",
  audio: false,
  model: "m",
  state: "done",
  done: 3,
  total: 3,
  sections: ["text/one%201.xhtml", "text/two.xhtml"],
  parts: [
    { start: [0, 0], end: [0, 500], summary: "Marta lights the lamp." },
    { start: [0, 500], end: [1, 100], summary: "Tobin arrives." },
    { start: [1, 100], end: [1, 900], summary: "Tobin is the thief." },
  ],
  names: [
    {
      id: 0,
      kind: "person",
      names: [{ part: 0, text: "Marta" }, { part: 1, text: "Marta Quill" }],
      called: [{ part: 0, text: "Marta" }, { part: 1, text: "Mrs. Quill" }, { part: 2, text: "the widow" }],
      notes: [{ part: 0, text: "Keeps the light." }, { part: 2, text: "Was robbed by Tobin." }],
      ties: [{ part: 1, to: 1, how: "grandmother" }, { part: 2, to: 1, how: "victim" }],
      seen: [[0, 10], [0, 400], [1, 50], [1, 300]],
    },
    {
      id: 1,
      kind: "person",
      names: [{ part: 1, text: "Tobin" }],
      called: [{ part: 1, text: "Tobin" }],
      notes: [{ part: 1, text: "Carries the oil." }, { part: 2, text: "The thief." }],
      ties: [],
      seen: [[0, 600], [1, 20], [1, 60], [1, 200], [1, 210], [1, 220]],
    },
  ],
};
const page = (from: number, to: number, href = "text/two.xhtml") => [{ href, offset: from }, { href, offset: to }] as const;

describe("what may be shown", () => {
  it("knows nothing on the first page", () => {
    expect(peopleAt(notes, ...page(0, 300, "text/one 1.xhtml"))).toEqual([]);
    expect(storyAt(notes, page(0, 300, "text/one 1.xhtml")[1])).toEqual([]);
  });

  it("shows a part once its last word has been on the page, and nothing of the next", () => {
    const people = peopleAt(notes, ...page(60, 200));
    expect(people.map((each) => each.name)).toEqual(["Marta Quill", "Tobin"]);
    const [marta, tobin] = people;
    expect(marta!.notes).toEqual(["Keeps the light."]);
    expect(marta!.also).toEqual(["Mrs. Quill"]);
    expect(marta!.ties).toEqual([{ id: 1, name: "Tobin", how: "grandmother" }]);
    expect(marta!.last).toEqual({ href: "text/two.xhtml", offset: 50 });
    expect(tobin!.notes).toEqual(["Carries the oil."]);
    expect(tobin!.seen).toBe(3);
    expect(JSON.stringify([people, storyAt(notes, page(60, 899)[1])])).not.toMatch(/thief|robbed|victim|widow/);
  });

  it("tells who is named on the page itself, in the order they come", () => {
    const at = (from: number, to: number) => onPage(notes, peopleAt(notes, ...page(from, to)), page(from, to)[0]).map((each) => each.name);
    expect(at(10, 100)).toEqual(["Tobin", "Marta Quill"]);
    expect(at(40, 55)).toEqual(["Marta"]);
    expect(at(60, 200)).toEqual(["Tobin"]);
    expect(at(110, 200)).toEqual([]);
  });

  it("tells of this chapter up to the page, and at its beginning of what came before", () => {
    const at = (offset: number, chapter: number) => latelyAt(notes, { href: "text/two.xhtml", offset }, { href: "text/two.xhtml", offset: chapter });
    expect(at(90, 0)).toEqual({ inChapter: false, told: ["Marta lights the lamp."] });
    expect(at(899, 100)).toEqual({ inChapter: false, told: ["Tobin arrives."] });
    expect(at(900, 100)).toEqual({ inChapter: true, told: ["Tobin is the thief."] });
    expect(latelyAt(notes, { href: "text/two.xhtml", offset: 900 }, { href: "text/one 1.xhtml", offset: 0 }).told).toHaveLength(3);
  });

  it("underlines only people already met, once a page or so, and not 'the widow'", () => {
    expect(namesIn(notes, page(0, 300, "text/one 1.xhtml")[1])).toEqual([]);
    const end = page(60, 200)[1];
    expect(namesIn(notes, end)).toEqual([
      { id: 1, at: 20, words: ["Tobin"] },
      { id: 0, at: 50, words: ["Marta", "Mrs. Quill", "Marta Quill"] },
    ]);
    const tobin = { ...notes.names[1]!, seen: [[1, 20], [1, 1400], [1, 1600], [1, 3200]] as [number, number][], seen_from: [1, 1, 1, 2] };
    expect(namesIn({ ...notes, names: [tobin] }, end).map((each) => each.at)).toEqual([20, 1600]);
    expect(namesIn({ ...notes, names: [{ ...tobin, kind: "place" }] }, end)).toEqual([]);
  });

  it("does not name somebody a tie leads to before they are met", () => {
    const early: BookNotes = { ...notes, names: [{ ...notes.names[0]!, ties: [{ part: 0, to: 1, how: "grandmother" }] }, notes.names[1]!] };
    expect(peopleAt(early, ...page(400, 520, "text/one 1.xhtml"))[0]!.ties).toEqual([]);
  });

  it("keeps a name to itself until it is told whose it is", () => {
    // Somebody named on the first pages turns out, two parts on, to be Tobin.
    const later: BookNotes = { ...notes, names: [notes.names[0]!, { ...notes.names[1]!, seen_from: [2, 1, 1, 1, 1, 1] }] };
    expect(peopleAt(later, ...page(60, 200))[1]!.first).toEqual({ href: "text/two.xhtml", offset: 20 });
    expect(peopleAt(later, ...page(800, 900))[0]!.first).toEqual({ href: "text/one%201.xhtml", offset: 600 });
  });

  it("tells it all at the end, the latest first", () => {
    expect(storyAt(notes, { href: "text/two.xhtml", progression: 1 }).map((each) => each.text)[0]).toBe("Tobin is the thief.");
  });

  it("shows nothing for a place it cannot find", () => {
    expect(peopleAt(notes, { href: "x" }, { href: "x" })).toEqual([]);
  });

  it("goes by the clock in an audiobook", () => {
    const heard = { ...notes, audio: true, sections: [], parts: notes.parts.map((part, at) => ({ ...part, start: [0, at * 1000] as [number, number], end: [0, at * 1000 + 1000] as [number, number] })) };
    expect(spotOf(heard, { audio_ms: 1500 })).toEqual([0, 1500]);
    expect(partsBefore(heard, [0, 1999])).toBe(1);
    expect(storyAt(heard, { audio_ms: 2000 })[0]).toEqual({ text: "Tobin arrives.", from: { audioMs: 1000 } });
  });
});

describe("names", () => {
  const people = peopleAt(notes, ...page(60, 200));
  it("finds who is meant, however they are called", () => {
    for (const text of ["Marta", "Marta’s", "Mrs. Quill,", "Quill", "Miss Quill", "Old Marta Quill"]) expect(calledBy(people, text).map((each) => each.id), text).toEqual([0]);
    expect(calledBy(people, "lamp")).toEqual([]);
    expect(calledBy(people, "the")).toEqual([]);
  });
  it("takes a few words for a name and a sentence for none", () => {
    expect(mayBeName("Sir Henry Baskerville")).toBe(true);
    expect(mayBeName("Every evening she told him that he was late again.")).toBe(false);
    expect(mayBeName(" … ")).toBe(false);
  });
});

it("turns the numbers in an answer into links, and drops ones that lead nowhere", () => {
  expect(answerPieces("**She** keeps it [1].\n\nHe left [7].", new Set([1]))).toEqual([
    [{ text: "She keeps it" }, { text: "1", to: 1 }, { text: "." }],
    [{ text: "He left" }, { text: "." }],
  ]);
});

it("offers a reminder after three days, in the middle of a book", () => {
  const row = { updated_at: 0, percent: 0.4, finished: false };
  const day = 86_400_000;
  expect(daysAway(row, 2.9 * day)).toBeNull();
  expect(daysAway(row, 5.5 * day)).toBe(5);
  expect(daysAway({ ...row, percent: 0.01 }, 9 * day)).toBeNull();
  expect(daysAway({ ...row, finished: true }, 9 * day)).toBeNull();
});
