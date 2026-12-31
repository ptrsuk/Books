// What the server found in a book by reading it ahead, and how much of that
// may be shown: only what lies before the page the reader is on. The notes
// tell the whole book, its end too, so everything on screen comes through
// here first.

import type { NameMark } from "../reader/names";
import type { AiPlan } from "./types";

/** A section of the book and the characters into it; for an audiobook 0 and milliseconds. */
export type Spot = [number, number];

interface Noted {
  /** The part of the book it was found in. */
  part: number;
  text: string;
}

export interface BookNotes {
  /** The edition whose text was read. */
  source: string;
  audio: boolean;
  model: string;
  state: AiBook["state"];
  done: number;
  total: number;
  sections: string[];
  parts: { start: Spot; end: Spot; summary: string }[];
  names: {
    id: number;
    kind: string;
    names: Noted[];
    called: Noted[];
    notes: Noted[];
    ties: { part: number; to: number; how: string }[];
    seen: Spot[];
    /** For each of those, the part that tells whose name it is. */
    seen_from?: number[];
  }[];
}

export interface AiBook {
  edition_id: string;
  state: "queued" | "running" | "done" | "failed";
  done: number;
  total: number;
  problem: string | null;
  model: string;
  cost: number;
  /** Missing from an older server. */
  requests?: number;
  tokens_in?: number;
  tokens_out?: number;
  plan?: AiPlan | null;
  updated_at: number;
}

/** A place as the server knows it. */
export interface At {
  href?: string;
  offset?: number;
  progression?: number;
  percent?: number;
  audio_ms?: number;
}

/** Somewhere to go: a place in the text, or a moment in the audiobook. */
export interface Spotted {
  href?: string;
  offset?: number;
  audioMs?: number;
}

export interface Person {
  id: number;
  kind: "person" | "place" | "other";
  name: string;
  /** Other ways they are called. */
  also: string[];
  notes: string[];
  ties: { id: number; name: string; how: string }[];
  /** Named on the page being read. */
  onPage: boolean;
  /** How often they were named so far. */
  seen: number;
  first: Spotted | null;
  /** The last time before the page being read. */
  last: Spotted | null;
}

export interface Told {
  text: string;
  from: Spotted;
}

const before = (a: Spot, b: Spot) => a[0] - b[0] || a[1] - b[1];

const plain = (href: string) => {
  try {
    return decodeURIComponent(href.split("#")[0]!);
  } catch {
    return href.split("#")[0]!;
  }
};

/** Where a place is in the notes' own counting, or null when they do not cover it. */
export function spotOf(notes: BookNotes, at: At): Spot | null {
  if (notes.audio) return at.audio_ms === undefined ? null : [0, at.audio_ms];
  if (at.href === undefined) return null;
  const href = plain(at.href);
  const section = notes.sections.findIndex((each) => plain(each) === href);
  if (section < 0) return null;
  // The size of a section is not in the notes; all of it is all of it.
  if (at.offset !== undefined) return [section, at.offset];
  return [section, (at.progression ?? 0) >= 1 ? Number.MAX_SAFE_INTEGER : 0];
}

/** How many parts of the book lie wholly before a place. */
export function partsBefore(notes: BookNotes, spot: Spot): number {
  const at = notes.parts.findIndex((part) => before(part.end, spot) > 0);
  return at < 0 ? notes.parts.length : at;
}

const placeOf = (notes: BookNotes, spot: Spot): Spotted =>
  notes.audio ? { audioMs: spot[1] } : { href: notes.sections[spot[0]], offset: spot[1] };

/**
 * Everyone and everywhere met so far, the most named first. `page` is where
 * the page being read begins and `end` where it ends.
 */
export function peopleAt(notes: BookNotes, page: At, end: At): Person[] {
  const until = spotOf(notes, end);
  if (!until) return [];
  const from = spotOf(notes, page) ?? until;
  const known = partsBefore(notes, until);
  const told = (list: Noted[]) => list.filter((each) => each.part < known).map((each) => each.text);
  const nameOf = (id: number) => told(notes.names.find((each) => each.id === id)?.names ?? []).at(-1);
  return notes.names
    .flatMap((each): Person[] => {
      const name = told(each.names).at(-1);
      if (!name) return [];
      const seen = each.seen.filter((spot, at) => before(spot, until) < 0 && (each.seen_from?.[at] ?? 0) < known);
      const earlier = seen.filter((spot) => before(spot, from) < 0);
      const ties = new Map<number, { id: number; name: string; how: string }>();
      for (const tie of each.ties) {
        const other = tie.part < known && tie.to !== each.id ? nameOf(tie.to) : undefined;
        // What was said last stands.
        if (other) ties.set(tie.to, { id: tie.to, name: other, how: tie.how });
      }
      return [
        {
          id: each.id,
          kind: each.kind === "person" || each.kind === "place" ? each.kind : "other",
          name,
          // "Marta" goes without saying beside "Marta Quill".
          also: [...new Set(told(each.called))].filter((other) => !` ${wordsOf(name).join(" ")} `.includes(` ${wordsOf(other).join(" ")} `)),
          notes: told(each.notes),
          ties: [...ties.values()],
          onPage: seen.length > earlier.length,
          seen: seen.length,
          first: seen[0] ? placeOf(notes, seen[0]) : null,
          last: earlier.length > 0 ? placeOf(notes, earlier.at(-1)!) : null,
        },
      ];
    })
    .sort((a, b) => b.seen - a.seen);
}

/** A name stands underlined about once a page, not every time. */
const APART = 1500;

/** Those named on the page being read, in the order they come there. */
export function onPage(notes: BookNotes, people: Person[], page: At): Person[] {
  const from = spotOf(notes, page);
  if (!from) return [];
  const first = new Map(notes.names.map((each) => [each.id, each.seen.find((spot) => before(spot, from) >= 0)]));
  return people.filter((person) => person.onPage).sort((a, b) => before(first.get(a.id)!, first.get(b.id)!));
}

/** The people met so far, where they are named in the chapter being read: once a page or so for each. */
export function namesIn(notes: BookNotes, end: At): NameMark[] {
  const until = spotOf(notes, end);
  if (!until || notes.audio) return [];
  const known = partsBefore(notes, until);
  return notes.names
    .flatMap((each) => {
      if (each.kind !== "person" || !each.names.some((name) => name.part < known)) return [];
      // "The widow" is no name to anybody; "the Duke" is, but for its first word.
      const words = [...new Set([...each.called, ...each.names].filter((name) => name.part < known).map((name) => name.text.replace(/^(?:the|an?)\s+/i, "")))].filter((name) => /^\p{Lu}/u.test(name));
      if (words.length === 0) return [];
      let last = -APART;
      return each.seen.flatMap(([section, at], index) => {
        if (section !== until[0] || (each.seen_from?.[index] ?? 0) >= known || at - last < APART) return [];
        last = at;
        return [{ id: each.id, at, words }];
      });
    })
    .sort((a, b) => a.at - b.at);
}

/** What happened in each part that has been read, the latest first. */
export function storyAt(notes: BookNotes, end: At): Told[] {
  const until = spotOf(notes, end);
  if (!until) return [];
  return notes.parts
    .slice(0, partsBefore(notes, until))
    .filter((part) => part.summary)
    .map((part) => ({ text: part.summary, from: placeOf(notes, part.start) }))
    .reverse();
}

/**
 * What happened in this chapter up to this page, in order and no more than the
 * last few parts of it; in its first pages, the last thing before it.
 */
export function latelyAt(notes: BookNotes, end: At, chapter?: At): { inChapter: boolean; told: string[] } {
  const until = spotOf(notes, end);
  if (!until) return { inChapter: false, told: [] };
  const parts = notes.parts.slice(0, partsBefore(notes, until)).filter((part) => part.summary);
  const from = chapter && spotOf(notes, chapter);
  // A part that is mostly of the chapter before is not of this one.
  const inside = from ? parts.filter((part) => before(part.start, from) >= 0) : [];
  return inside.length > 0 ? { inChapter: true, told: inside.slice(-3).map((part) => part.summary) } : { inChapter: false, told: parts.slice(-1).map((part) => part.summary) };
}

const TITLES = new Set(["mr", "mrs", "miss", "ms", "dr", "sir", "lady", "lord", "the", "a", "an", "old", "young"]);

const wordsOf = (text: string) =>
  text
    .normalize("NFC")
    .toLowerCase()
    .replace(/[’']s?(?=[^\p{L}\p{N}]|$)/gu, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/** Whether some selected text could be a name to ask about: a few words, not a sentence. */
export function mayBeName(text: string): boolean {
  const words = wordsOf(text);
  return words.length > 0 && words.length <= 6 && text.trim().length <= 60;
}

/** The people a name may mean: one, or all who are called that. */
export function calledBy(people: Person[], text: string): Person[] {
  const asked = wordsOf(text).join(" ");
  if (!asked) return [];
  const names = (person: Person) => [person.name, ...person.also].map((each) => wordsOf(each).join(" "));
  const exact = people.filter((person) => names(person).includes(asked));
  if (exact.length > 0) return exact;
  const bare = (words: string) => words.split(" ").filter((word) => !TITLES.has(word)).join(" ");
  const core = bare(asked);
  if (!core) return [];
  const same = people.filter((person) => names(person).some((each) => bare(each) === core));
  if (same.length > 0) return same;
  // Only the last name was pointed at, or a word more than the name.
  return people.filter((person) => names(person).some((each) => ` ${bare(each)} `.includes(` ${core} `) || (bare(each) !== "" && ` ${core} `.includes(` ${bare(each)} `))));
}

/** An answer in pieces: text, and the numbers in it that point to a passage. */
export function answerPieces(answer: string, numbers: ReadonlySet<number>): { text: string; to?: number }[][] {
  return answer
    .replace(/\*\*|__/g, "")
    .split(/\n+/)
    .map((line) => line.replace(/^#+\s*/, "").trim())
    .filter(Boolean)
    .map((line) =>
      line.split(/(\s?\[\d+\])/).flatMap((text) => {
        const number = /^\s?\[(\d+)\]$/.exec(text)?.[1];
        if (number === undefined) return text ? [{ text }] : [];
        return numbers.has(Number(number)) ? [{ text: number, to: Number(number) }] : [];
      }),
    );
}

const DAY = 86_400_000;

/** How many whole days a book lay untouched, when that is long enough to want a reminder. */
export function daysAway(row: { updated_at: number; percent: number; finished: boolean } | undefined, now: number): number | null {
  if (!row || row.finished || row.percent < 0.02 || row.percent > 0.98) return null;
  const days = Math.floor((now - row.updated_at) / DAY);
  return days >= 3 ? days : null;
}
