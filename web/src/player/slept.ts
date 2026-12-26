/**
 * Where a sleep timer stopped an audiobook. Whoever set it was asleep some
 * time before that, so next time there is a way back. The app keeps to the
 * same rules (BooksCore/Comfort.swift).
 */
export interface SleepMark {
  editionId: string;
  /** Where the book was when the timer was set, and when it ran out. */
  from: number;
  to: number;
  at: number;
}

const MINUTE = 60_000;

/** After a night's sleep or a long nap; not a pause to set the timer again, and not weeks later. */
export function worthOffering(mark: SleepMark | null, editionId: string, positionMs: number, now = Date.now()): boolean {
  if (!mark || mark.editionId !== editionId) return false;
  const rested = now - mark.at;
  return rested >= 20 * MINUTE && rested < 4 * 24 * 60 * MINUTE && mark.to - mark.from >= MINUTE && Math.abs(positionMs - mark.to) < 90_000;
}

export function waysBack(mark: SleepMark): { label: string; positionMs: number }[] {
  return [
    ...[5, 10, 20].map((minutes) => ({ label: `${minutes} min back`, positionMs: mark.to - minutes * MINUTE })).filter((way) => way.positionMs > mark.from + MINUTE),
    { label: "Where I set it", positionMs: mark.from },
  ];
}
