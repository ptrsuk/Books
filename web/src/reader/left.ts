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

/** "about 4 hours left", or nothing for a book almost done. */
export function aboutLeft(ms: number | null | undefined): string {
  if (!ms || ms < 60_000) return "";
  const minutes = Math.round(ms / 60_000);
  if (minutes < 90) return `about ${minutes < 10 ? minutes : Math.round(minutes / 5) * 5} ${minutes === 1 ? "minute" : "minutes"} left`;
  return `about ${Math.round(minutes / 60)} hours left`;
}
