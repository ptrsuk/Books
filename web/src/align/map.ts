// Switching between reading and listening at the same place, using a map
// made by the alignment tool (docs/alignment.md, format "books-align-1").

export const FORMAT = "books-align-1";

export interface AlignmentMap {
  version: number;
  /** The book's chapters in reading order, with the length of each one's text. */
  resources: { href: string; chars: number }[];
  /** [chapter index, character offset, audio milliseconds], rising in both. */
  points: [resource: number, offset: number, ms: number][];
}

/** True if this looks like a map this app can use. */
export function isMap(value: unknown): value is AlignmentMap {
  const map = value as AlignmentMap | null;
  return (
    typeof map === "object" &&
    map !== null &&
    Array.isArray(map.resources) &&
    Array.isArray(map.points) &&
    map.resources.every((each) => typeof each?.href === "string" && typeof each?.chars === "number") &&
    map.points.every((point) => Array.isArray(point) && point.length >= 3 && point.every((n) => typeof n === "number"))
  );
}

/** The index of the last point for which `before` holds, or -1. Points are sorted. */
function lastWhere(points: AlignmentMap["points"], before: (point: AlignmentMap["points"][number]) => boolean): number {
  let low = 0;
  let high = points.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (before(points[middle]!)) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

/** How long a stretch of audio with no matching text is still close enough to jump from: two minutes. */
const NEAR_MS = 120_000;

/**
 * Where in the audiobook the reader's place is spoken, or null when that
 * chapter was not narrated (front matter, notes). The rule is the server's
 * (GET .../position): only sentences of the same chapter count; take the
 * last one at or before the place, else the chapter's first.
 */
export function toAudio(map: AlignmentMap, href: string, progression: number): number | null {
  const resource = map.resources.findIndex((each) => each.href === href);
  if (resource < 0) return null;
  const chars = map.resources[resource]!.chars;
  const offset = Math.min(1, Math.max(0, progression)) * chars;
  // A little slack, so the sentence at the very top of the page counts.
  const index = lastWhere(map.points, ([r, o]) => r < resource || (r === resource && o <= offset + 1));
  const point = map.points[index];
  if (point && point[0] === resource) return point[2];
  // Above the chapter's first matched sentence: start there.
  const next = map.points[index + 1];
  return next && next[0] === resource ? next[2] : null;
}

/**
 * When the first sentence that begins on a page is spoken; `from` and `to` are
 * the page's ends as fractions of the chapter. A sentence run over from the
 * page before would take the listener, and their way back, to that page. Null
 * when no sentence begins on the page.
 */
export function firstOnPage(map: AlignmentMap, href: string, from: number, to: number): number | null {
  const resource = map.resources.findIndex((each) => each.href === href);
  if (resource < 0) return null;
  const chars = map.resources[resource]!.chars;
  const index = lastWhere(map.points, ([r, o]) => r < resource || (r === resource && o < from * chars - 1)) + 1;
  const point = map.points[index];
  return point && point[0] === resource && point[1] < to * chars ? point[2] : null;
}

/**
 * Whether the words said at a moment are on a page. Then listening goes on
 * from that moment rather than hearing the page again from its top.
 */
export function heardOnPage(map: AlignmentMap, ms: number, href: string, from: number, to: number): boolean {
  const said = toBook(map, ms);
  const chars = map.resources.find((each) => each.href === href)?.chars ?? 0;
  if (!said || said.href !== href) return false;
  const offset = said.progression * chars;
  return offset >= from * chars - 1 && offset < to * chars;
}

export interface BookPlace {
  href: string;
  /** How far through the chapter, 0 to 1. */
  progression: number;
}

/**
 * Where in the book the listener's place is: the last matched sentence at or
 * before that time, or null when the audio there has no text nearby (credits,
 * an introduction that is not in the book).
 */
export function toBook(map: AlignmentMap, ms: number): BookPlace | null {
  const index = lastWhere(map.points, ([, , at]) => at <= ms);
  let point = map.points[index];
  const next = map.points[index + 1];
  if (!point && next && next[2] - ms <= NEAR_MS) point = next;
  if (!point || ms - point[2] > NEAR_MS) return null;
  const resource = map.resources[point[0]];
  if (!resource) return null;
  return { href: resource.href, progression: resource.chars > 0 ? Math.min(1, point[1] / resource.chars) : 0 };
}

export interface Sentence {
  href: string;
  /** Where the sentence starts and the next one does, as offsets into the chapter's text. */
  from: number;
  to: number;
  startMs: number;
  endMs: number;
}

/** The sentence being spoken, or null where the audio has no text nearby. */
export function sentenceAt(map: AlignmentMap, ms: number): Sentence | null {
  const index = lastWhere(map.points, ([, , at]) => at <= ms);
  const point = map.points[index];
  const resource = point && map.resources[point[0]];
  if (!resource || ms - point[2] > NEAR_MS) return null;
  const next = map.points[index + 1];
  const sameChapter = next?.[0] === point[0];
  return {
    href: resource.href,
    from: point[1],
    to: sameChapter ? next![1] : resource.chars,
    startMs: point[2],
    endMs: next ? next[2] : point[2] + 10_000,
  };
}

/** A stretch of one chapter's text. */
export interface Passage {
  href: string;
  from: number;
  to: number;
}

/** The text said between two moments, whole sentences, chapter by chapter; empty when none of it is in the book. */
export function heardBetween(map: AlignmentMap, startMs: number, endMs: number): Passage[] {
  const passages: Passage[] = [];
  const add = (sentence: Sentence) => {
    const last = passages.at(-1);
    if (last?.href === sentence.href) last.to = Math.max(last.to, sentence.to);
    else passages.push({ href: sentence.href, from: sentence.from, to: sentence.to });
  };
  const first = sentenceAt(map, startMs);
  if (first) add(first);
  for (let index = lastWhere(map.points, ([, , at]) => at <= startMs) + 1; index < map.points.length; index += 1) {
    const at = map.points[index]![2];
    if (at > endMs) break;
    const sentence = sentenceAt(map, at);
    if (sentence) add(sentence);
  }
  return passages.filter((each) => each.to > each.from);
}
