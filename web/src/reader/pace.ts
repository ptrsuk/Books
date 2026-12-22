// How fast this person reads, measured from their own page turns, and what
// that makes of the text still ahead. The app keeps to the same rules
// (BooksCore/Pace.swift).

/** Characters read, and how long they took. */
export interface Pace {
  chars: number;
  ms: number;
}

/** What is assumed before anything is known: 250 words a minute, weighing as much as four pages. */
const USUAL = { chars: 6000, ms: 240_000 };
/** The latest text counts, up to about a hundred pages of it, so a change of pace shows. */
const MOST_CHARS = 150_000;
/** Slower than this and the book lay open; faster and the pages were only leafed through. Characters a second. */
const SLOWEST = 4;
const FASTEST = 80;
/** A page with less on it says more about turning pages than about reading. */
const LEAST_CHARS = 200;

export const NO_PACE: Pace = { chars: 0, ms: 0 };

const KEY = "books.pace";

/** This person's pace as measured on this device. */
export function loadPace(): Pace {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as Pace | null;
    if (saved && saved.chars > 0 && saved.ms > 0) return { chars: saved.chars, ms: saved.ms };
  } catch {
    // Nothing usable: start again.
  }
  return NO_PACE;
}

export function savePace(pace: Pace) {
  try {
    localStorage.setItem(KEY, JSON.stringify(pace));
  } catch {
    // Full or refused: it is measured again next time.
  }
}

/** The pace with one more page read, or as it was when that was not reading. */
export function readPage(pace: Pace, chars: number, ms: number): Pace {
  if (chars < LEAST_CHARS || ms <= 0) return pace;
  const speed = (chars * 1000) / ms;
  if (speed < SLOWEST || speed > FASTEST) return pace;
  const sum = { chars: pace.chars + chars, ms: pace.ms + ms };
  const keep = Math.min(1, MOST_CHARS / sum.chars);
  return { chars: sum.chars * keep, ms: sum.ms * keep };
}

/** How long it takes to read this much. */
export function timeFor(pace: Pace, chars: number): number {
  return (Math.max(0, chars) * (pace.ms + USUAL.ms)) / (pace.chars + USUAL.chars);
}

/** "4 min left in chapter": no closer than the figure deserves. */
export function timeLeft(ms: number, where: string): string {
  const minutes = ms / 60_000;
  if (minutes < 1) return `Less than a minute left in ${where}`;
  if (minutes < 60) return `${Math.round(minutes)} min left in ${where}`;
  // To five minutes: nobody reads to the minute over hours.
  const rounded = Math.round(minutes / 5) * 5;
  const rest = rounded % 60;
  return `${Math.floor(rounded / 60)} hr${rest ? ` ${rest} min` : ""} left in ${where}`;
}
