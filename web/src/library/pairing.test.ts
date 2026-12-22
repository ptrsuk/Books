import { describe, expect, it } from "vitest";
import type { EditionKind, Work } from "../api/types";
import { choicesFor, linkable } from "./pairing";

const work = (id: string, title: string, author: string, ...kinds: EditionKind[]): Work =>
  ({ id, title, sort_title: title.toLowerCase(), authors: author ? [author] : [], series: null, editions: kinds.map((kind) => ({ kind })) }) as unknown as Work;

const dune = work("1", "Dune", "Frank Herbert", "epub");
const shelf = [
  dune,
  work("2", "Emma", "Jane Austen", "audio"),
  work("3", "Dune (Unabridged)", "", "audio"),
  work("4", "Les Misérables", "Victor Hugo", "audio"),
  work("5", "Dune Messiah", "Frank Herbert", "epub", "audio"),
  work("6", "Persuasion", "Jane Austen", "pdf"),
];

describe("linking a book and an audiobook by hand", () => {
  it("offers only titles that lack this one's form", () => {
    expect(linkable(dune, shelf).map((other) => other.id)).toEqual(["2", "3", "4"]);
    expect(linkable(shelf[1]!, shelf).map((other) => other.id)).toEqual(["1", "6"]);
  });

  it("puts the most alike first, and finds what is typed without its accents", () => {
    const others = linkable(dune, shelf);
    expect(choicesFor(dune, others, "")[0]!.id).toBe("3");
    expect(choicesFor(dune, others, "miserables hugo").map((other) => other.id)).toEqual(["4"]);
    expect(choicesFor(dune, others, "nothing like it")).toEqual([]);
  });
});
