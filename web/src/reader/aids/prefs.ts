import { persistentStore } from "../../store";

/** The reading aids: how each was left. */
export const aids = persistentStore("books.aids", {
  ruler: false,
  /** The clear band's height, in pixels. */
  rulerHeight: 96,
  /** How dark the rest is, 0 to 1. */
  rulerDim: 0.45,
  /** A dotted line under the names of people the book's notes know. */
  names: true,
  /** Hands-free: words a minute. */
  pace: 220,
  /** Speed reading: words a minute. */
  speed: 300,
});

export const PACES = { least: 60, most: 600, step: 20 };
export const SPEEDS = { least: 100, most: 1000, step: 25 };

export const clamp = (value: number, { least, most }: { least: number; most: number }) => Math.min(most, Math.max(least, value));

/** The same count of characters to a word as everywhere else. */
export const CHARS_A_WORD = 6;
/** How long this much text takes. A page with next to nothing on it still gets a moment. */
export const timeAt = (chars: number, wordsAMinute: number) => Math.max(4000, (chars / CHARS_A_WORD / wordsAMinute) * 60_000);
