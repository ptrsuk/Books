import type { Edition, Work } from "../api/types";

export const isEbook = (edition: Edition) => edition.kind !== "audio";
const isAudio = (edition: Edition) => edition.kind === "audio";

const plain = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** The titles this one could be linked with: those that lack the form it has. */
export function linkable(work: Work, works: Work[]): Work[] {
  const wantsAudio = work.editions.some(isEbook);
  return works.filter(
    (other) => other.id !== work.id && (wantsAudio ? other.editions.every(isAudio) : other.editions.every(isEbook)) && other.editions.length > 0,
  );
}

/** Those that match what was typed; with nothing typed, the most alike first. */
export function choicesFor(work: Work, others: Work[], query: string): Work[] {
  const wanted = plain(query).split(" ").filter(Boolean);
  if (wanted.length > 0) {
    return others.filter((other) => {
      const text = plain([other.title, other.series ?? "", ...other.authors].join(" "));
      return wanted.every((word) => text.includes(word));
    });
  }
  const own = new Set(plain([work.title, ...work.authors].join(" ")).split(" ").filter((word) => word.length > 2 && word !== "the" && word !== "and"));
  const alike = (other: Work) =>
    new Set(plain([other.title, ...other.authors].join(" ")).split(" ").filter((word) => own.has(word))).size;
  return others
    .map((other) => ({ other, score: alike(other) }))
    .sort((a, b) => b.score - a.score || a.other.sort_title.localeCompare(b.other.sort_title))
    .map(({ other }) => other);
}
