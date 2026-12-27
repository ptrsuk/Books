// Speed reading: one word at a time in one place, so the eyes need not move.
// The app keeps to the same rules (BooksCore/SpeedWords.swift).

export interface Word {
  text: string;
  /** Where it begins in the chapter's text. */
  at: number;
  /** How long it stays, as a multiple of the usual word. */
  weight: number;
  /** It begins a sentence. */
  first: boolean;
}

/** Longer than this and a word is shown in parts. */
const LONGEST = 18;

/** The words on either side of a long dash: "precisely—having" is two. */
function apart(word: string): string[] {
  const out: string[] = [];
  let open = "";
  for (const piece of word.match(/[^—]+—*|—+/gu) ?? []) {
    if (/[\p{L}\p{N}]/u.test(piece)) {
      out.push(open + piece);
      open = "";
    } else if (out.length > 0) out[out.length - 1] += piece;
    else open += piece;
  }
  return out;
}

export function wordsOf(text: string): Word[] {
  const out: Word[] = [];
  let first = true;
  for (const match of text.matchAll(/\S+/g)) {
    const raw = match[0];
    const plain = raw.replace(/\u00ad/g, "");
    if (!/[\p{L}\p{N}]/u.test(plain)) {
      // A dash or a row of stars is a pause, not a word.
      const before = out.at(-1);
      if (before) before.weight = Math.max(before.weight, 2);
      continue;
    }
    const ends = /[.!?…]["'”’)\]»]*$/u.test(plain) && !/^(?:\p{Lu}|Mrs?|Ms|Dr|St|Prof|Mme|etc|vs)\.$/u.test(plain);
    const pause = /[,;:—–]["'”’)\]»]*$/u.test(plain);
    const parts: string[] = [];
    for (let rest of apart(plain)) {
      while (rest) {
        // At a dash inside it where there is one: "bush-from".
        const dash = rest.length > LONGEST ? rest.slice(0, LONGEST).search(/[-–/][^-–/]*$/u) : -1;
        const cut = rest.length <= LONGEST ? rest.length : dash > 2 ? dash + 1 : LONGEST;
        parts.push(rest.slice(0, cut));
        rest = rest.slice(cut);
      }
    }
    parts.forEach((part, index) => {
      const last = index === parts.length - 1;
      const length = part.length > 8 ? 1 + (part.length - 8) * 0.06 : 1;
      out.push({ text: part, at: match.index, weight: length * (last && ends ? 2.2 : (last && pause) || (!last && part.endsWith("—")) ? 1.5 : 1), first: first && index === 0 });
    });
    first = ends;
  }
  return out;
}

/** The letter the eye rests on: a little before the middle. */
export function pivotOf(word: string): number {
  const lead = /^[^\p{L}\p{N}]*/u.exec(word)![0].length;
  const length = word.slice(lead).replace(/[^\p{L}\p{N}]+$/u, "").length;
  return lead + (length <= 1 ? 0 : length <= 5 ? 1 : length <= 9 ? 2 : length <= 13 ? 3 : 4);
}

/** The word a place in the text falls in, or the next one. */
export function wordAt(words: Word[], offset: number): number {
  const index = words.findIndex((word, at) => word.at >= offset || (words[at + 1]?.at ?? Infinity) > offset);
  return index < 0 ? words.length : index;
}

/** The start of this sentence, or of the one before when already there. */
export function sentenceBack(words: Word[], index: number): number {
  let at = Math.min(index, words.length - 1);
  if (at <= 0) return 0;
  // Just begun: the one before is meant.
  if (words[at]!.first || (words[at - 1]?.first ?? false)) at -= words[at]!.first ? 1 : 2;
  while (at > 0 && !words[at]!.first) at -= 1;
  return Math.max(0, at);
}

export function sentenceOn(words: Word[], index: number): number {
  for (let at = index + 1; at < words.length; at += 1) if (words[at]!.first) return at;
  return words.length;
}
