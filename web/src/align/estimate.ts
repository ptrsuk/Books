import type { Chapter, Edition } from "../api/types";

// Switching between a book and its audiobook when nobody has lined the two up
// yet. Chapters are paired by name or number and the place is taken in
// proportion within the chapter; where no chapters pair, in proportion over
// the whole book. That lands near the right page rather than on the sentence,
// so the screens say "about here".

export interface Anchor {
  /** The chapter's file in the book. */
  href: string;
  startMs: number;
  endMs: number;
}

export type RoughPlace = { href: string; progression: number } | { percent: number };

const WORDS = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty"];

function roman(text: string): number | null {
  if (!/^(?=[ivxlc])(c{0,3})(xc|xl|l?x{0,3})(ix|iv|v?i{0,3})$/.test(text)) return null;
  const values: Record<string, number> = { i: 1, v: 5, x: 10, l: 50, c: 100 };
  let total = 0;
  for (let at = 0; at < text.length; at += 1) {
    const value = values[text[at]!]!;
    total += value < (values[text[at + 1] ?? ""] ?? 0) ? -value : value;
  }
  return total;
}

/** A chapter's name without case, accents and punctuation, and its number if it says one. */
export function chapterKey(title: string | null): { name: string; number: number | null } {
  const plain = (title ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ'’]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  const match = /^(?:chapter |ch )(\S+)\s*(.*)$/.exec(plain) ?? /^(\d+)\s*(.*)$/.exec(plain);
  if (!match) return { name: plain, number: null };
  const said = match[1]!;
  const word = WORDS.indexOf(said);
  const number = /^\d+$/.test(said) ? Number(said) : word >= 0 ? word + 1 : roman(said);
  return number === null ? { name: plain, number: null } : { name: match[2]!, number };
}

const unique = <T>(values: T[], value: T) => values.indexOf(value) === values.lastIndexOf(value);

/** The chapters found in both, in the order both have them. */
export function anchorsOf(book: Pick<Edition, "chapters">, audio: Pick<Edition, "chapters" | "duration_ms">): Anchor[] {
  const pages = (book.chapters ?? []).filter((each): each is Chapter & { href: string } => Boolean(each.href));
  const spoken = (audio.chapters ?? [])
    .filter((each): each is Chapter & { start_ms: number } => each.start_ms != null)
    .sort((a, b) => a.start_ms - b.start_ms);
  const files = pages.map((each) => each.href.split("#")[0]!);
  const written = pages.map((each) => chapterKey(each.title));
  const heard = spoken.map((each) => chapterKey(each.title));
  const names = [written.map((each) => each.name), heard.map((each) => each.name)] as const;
  const numbers = [written.map((each) => each.number), heard.map((each) => each.number)] as const;

  const found: Anchor[] = [];
  let after = -1;
  heard.forEach((key, index) => {
    let at = -1;
    if (key.name && unique(names[0], key.name) && unique(names[1], key.name)) at = names[0].indexOf(key.name);
    // Numbers start again in each part of some books, so only a number used once counts.
    if (at < 0 && key.number !== null && unique(numbers[0], key.number) && unique(numbers[1], key.number)) {
      at = numbers[0].indexOf(key.number);
    }
    // Several chapters in one file cannot be told apart by how far through the file one is.
    if (at <= after || !unique(files, files[at]!)) return;
    after = at;
    found.push({
      href: files[at]!,
      startMs: spoken[index]!.start_ms,
      endMs: spoken[index + 1]?.start_ms ?? audio.duration_ms ?? spoken[index]!.start_ms,
    });
  });
  return found;
}

const within = (value: number) => Math.min(1, Math.max(0, value));

export function roughAudio(anchors: Anchor[], href: string, progression: number, percent: number, durationMs: number): number {
  const anchor = anchors.find((each) => each.href === href);
  if (anchor) return Math.round(anchor.startMs + within(progression) * (anchor.endMs - anchor.startMs));
  return Math.round(within(percent) * durationMs);
}

export function roughBook(anchors: Anchor[], ms: number, durationMs: number): RoughPlace {
  const anchor = anchors.find((each) => ms >= each.startMs && ms < each.endMs);
  if (anchor) return { href: anchor.href, progression: within((ms - anchor.startMs) / (anchor.endMs - anchor.startMs)) };
  return { percent: durationMs > 0 ? within(ms / durationMs) : 0 };
}
