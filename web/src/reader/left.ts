import { persistentStore, useStore } from "../store";

// How much reading was left in a book when it was last open on this device,
// for the first screen to say.

const left = persistentStore<Record<string, number>>("books.left", {});
const MOST = 60;

export function keepLeft(editionId: string, ms: number) {
  if (left.get()[editionId] === ms) return;
  left.set((all) => {
    const { [editionId]: _, ...rest } = all;
    return Object.fromEntries([...Object.entries(rest), [editionId, ms] as const].slice(-MOST));
  });
}
export const useLeft = () => useStore(left);

/** A chapter's name for saying in passing, or null when it is too long for that: "CHAPTER II." is Chapter II. */
export function chapterInPassing(name: unknown): string | null {
  if (typeof name !== "string") return null;
  let said = name.replace(/\s+/g, " ").trim().replace(/[.:]$/, "");
  if (said === said.toUpperCase()) {
    said = said.replace(/\p{L}[\p{L}'’]*/gu, (word) => (/^[IVXLC]+$/.test(word) ? word : word[0] + word.slice(1).toLowerCase()));
  }
  return said && said.length <= 34 ? said : null;
}

/** "about 4 hours left", or nothing for a book almost done. */
export function aboutLeft(ms: number | null | undefined): string {
  if (!ms || ms < 60_000) return "";
  const minutes = Math.round(ms / 60_000);
  if (minutes < 90) return `about ${minutes < 10 ? minutes : Math.round(minutes / 5) * 5} ${minutes === 1 ? "minute" : "minutes"} left`;
  return `about ${Math.round(minutes / 60)} hours left`;
}
