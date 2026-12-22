// Switching between reading and listening at the same place, using a map
// made by the alignment tool (docs/alignment.md, format "books-align-1").

export const FORMAT = "books-align-1";

export interface AlignmentMap {
  version: number;
  /** The book's chapters in reading order, with the length of each one's text. */
  resources: {
    /** A chapter's file; in a PDF each page is one, called `page=12`. */
    href: string;
    chars: number;
    /** A PDF page's lines: where each starts in the text, and its box as fractions of the page from its top left. */
    lines?: [start: number, x: number, y: number, width: number, height: number][];
  }[];
  /** [chapter index, character offset, audio milliseconds], rising in both. */
  points: [resource: number, offset: number, ms: number][];
  /** The audiobook is another telling of the book (dramatised, shortened): long stretches of it are not in the text. */
  loose?: boolean;
  /** Likely places between the points of a loose map, in the same form: for a close guess, not for marking a sentence. */
  hints?: [resource: number, offset: number, ms: number][];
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

/** About a long sentence, said and written. */
const SENTENCE_MS = 15_000;
const SENTENCE_CHARS = 220;

/** The sentence being spoken, or null where the audio has no text nearby. */
export function sentenceAt(map: AlignmentMap, ms: number): Sentence | null {
  const index = lastWhere(map.points, ([, , at]) => at <= ms);
  const point = map.points[index];
  const resource = point && map.resources[point[0]];
  if (!resource || ms - point[2] > NEAR_MS) return null;
  const next = map.points[index + 1];
  const sameChapter = next?.[0] === point[0];
  if (map.loose && (!next || next[2] - point[2] > SENTENCE_MS)) {
    // What comes next in the text is not what is said next: one sentence, and then nothing until the two meet again.
    if (ms - point[2] > SENTENCE_MS) return null;
    const end = Math.min(resource.chars, point[1] + SENTENCE_CHARS, sameChapter ? next![1] : Infinity);
    return { href: resource.href, from: point[1], to: end, startMs: point[2], endMs: point[2] + SENTENCE_MS };
  }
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

/** A PDF's map: its resources are pages. */
export const isPaged = (map: AlignmentMap): boolean => map.resources[0]?.href.startsWith("page=") ?? false;

/**
 * Whether a place with nothing matched near it still gets an answer. In a
 * novel's EPUB, a chapter with no match was left out of the audiobook, and
 * saying so is right. A page of a PDF, or a stretch of a dramatised version,
 * lies between two places that did match.
 */
export const isForgiving = (map: AlignmentMap): boolean => map.loose === true || isPaged(map);

const starts = new WeakMap<AlignmentMap, number[]>();
/** How many characters of the book come before each resource. */
function startsOf(map: AlignmentMap): number[] {
  let known = starts.get(map);
  if (!known) {
    let total = 0;
    known = map.resources.map((each) => (total += each.chars) - each.chars);
    starts.set(map, known);
  }
  return known;
}

const guides = new WeakMap<AlignmentMap, AlignmentMap["points"]>();
/** The points, and the hints that agree with them, in order. */
function guidesOf(map: AlignmentMap): AlignmentMap["points"] {
  if (!map.hints?.length) return map.points;
  let known = guides.get(map);
  if (!known) {
    known = [...map.points, ...map.hints].sort((a, b) => a[2] - b[2] || a[0] - b[0] || a[1] - b[1]);
    guides.set(map, known);
  }
  return known;
}

const between = (value: number, from: number, to: number) => (to > from ? Math.min(1, Math.max(0, (value - from) / (to - from))) : 0);

/** When a place is said, judged by the matched sentences on either side of it. Null only when nothing matched at all. */
export function nearAudio(map: AlignmentMap, href: string, progression: number): number | null {
  const resource = map.resources.findIndex((each) => each.href === href);
  if (resource < 0 || map.points.length === 0) return null;
  const begin = startsOf(map);
  const at = begin[resource]! + Math.min(1, Math.max(0, progression)) * map.resources[resource]!.chars;
  const placeOf = (point: AlignmentMap["points"][number]) => begin[point[0]]! + point[1];
  const points = guidesOf(map);
  const index = lastWhere(points, (point) => placeOf(point) <= at);
  const before = points[index];
  const after = points[index + 1];
  if (!before) return after![2];
  if (!after) return before[2];
  return Math.round(before[2] + between(at, placeOf(before), placeOf(after)) * (after[2] - before[2]));
}

/** Where in the book a moment falls, judged the same way. */
export function nearBook(map: AlignmentMap, ms: number): BookPlace | null {
  if (map.points.length === 0) return null;
  const begin = startsOf(map);
  const points = guidesOf(map);
  const index = lastWhere(points, ([, , at]) => at <= ms);
  const before = points[index] ?? points[0]!;
  const after = points[index + 1] ?? before;
  const from = begin[before[0]]! + before[1];
  const to = begin[after[0]]! + after[1];
  const at = from + between(ms, before[2], after[2]) * (to - from);
  let resource = before[0];
  while (resource < after[0] && begin[resource + 1]! <= at) resource += 1;
  const { href, chars } = map.resources[resource]!;
  return { href, progression: chars > 0 ? Math.min(1, (at - begin[resource]!) / chars) : 0 };
}

export type Box = [x: number, y: number, width: number, height: number];

/** Where a stretch of a PDF page's text is on the page, a box for each line. */
export function boxesOf(map: AlignmentMap, { href, from, to }: Passage): Box[] {
  const resource = map.resources.find((each) => each.href === href);
  const lines = resource?.lines ?? [];
  return lines.flatMap(([start, x, y, width, height], index): Box[] => {
    const end = lines[index + 1]?.[0] ?? resource!.chars;
    const left = between(from, start, end);
    const right = between(to, start, end);
    return right > left ? [[x + left * width, y, (right - left) * width, height]] : [];
  });
}
