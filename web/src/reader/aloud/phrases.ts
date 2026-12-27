// What is read out at a time: a sentence, or part of a very long one.

export interface Phrase {
  /** Where it is in the chapter's text. */
  from: number;
  to: number;
  /** What the voice is given to say, tidied up. */
  say: string;
  /** For each character of that, where it is in the chapter's text. */
  at: number[];
}

/** Longer than this and it is cut at a pause: some browsers fall silent in the middle of a long piece. */
const LONGEST = 220;

type Segmenter = { segment(text: string): Iterable<{ index: number; segment: string }> };
const segmenters = new Map<string, Segmenter | null>();
function segmenterFor(language: string): Segmenter | null {
  let found = segmenters.get(language);
  if (found === undefined) {
    const Known = (Intl as unknown as { Segmenter?: new (language: string, options: { granularity: "sentence" }) => Segmenter }).Segmenter;
    try {
      found = Known ? new Known(language, { granularity: "sentence" }) : null;
    } catch {
      found = null;
    }
    segmenters.set(language, found);
  }
  return found;
}

function sentences(line: string, language: string): [number, number][] {
  const segmenter = segmenterFor(language);
  if (segmenter) return [...segmenter.segment(line)].map(({ index, segment }) => [index, index + segment.length]);
  const found: [number, number][] = [];
  const pattern = /[^.!?…]+(?:[.!?…]+["'”’)\]]*\s*|$)/g;
  for (let match = pattern.exec(line); match; match = pattern.exec(line)) found.push([match.index, match.index + match[0].length]);
  return found;
}

/** A piece as it is said: white space made plain, words broken over two lines put together, no soft hyphens. */
function tidy(text: string, from: number, to: number): Phrase | null {
  let say = "";
  const at: number[] = [];
  for (let index = from; index < to; index += 1) {
    const letter = text[index]!;
    if (letter === "\u00ad") continue;
    if (/\s/.test(letter)) {
      if (say === "" || say.endsWith(" ")) continue;
      say += " ";
    } else if (letter === "-" && /^-[\v]\p{Ll}/u.test(text.slice(index, index + 3))) {
      index += 1;
      continue;
    } else say += letter;
    at.push(index);
  }
  const length = say.trimEnd().length;
  if (!/[\p{L}\p{N}]/u.test(say)) return null;
  return { from: at[0]!, to: at[length - 1]! + 1, say: say.slice(0, length), at: at.slice(0, length) };
}

/**
 * The pieces a chapter is read out in. A line break in `text` parts two
 * paragraphs; the end of a printed line within one is a vertical tab.
 */
export function phrasesOf(text: string, language = "en"): Phrase[] {
  const found: Phrase[] = [];
  let start = 0;
  for (const line of text.split("\n")) {
    for (const [from, to] of sentences(line.replace(/\v/g, " "), language)) {
      let begin = from;
      while (to - begin > LONGEST) {
        const piece = line.slice(begin, begin + LONGEST);
        const pause = Math.max(...[...piece.matchAll(/[,;:—–](?=\s|\p{L})/gu)].map((each) => each.index + 1), 0);
        const cut = pause > LONGEST / 3 ? pause : piece.search(/\s\S*$/) > 0 ? piece.search(/\s\S*$/) : LONGEST;
        const phrase = tidy(text, start + begin, start + begin + cut);
        if (phrase) found.push(phrase);
        begin += cut;
      }
      const phrase = tidy(text, start + begin, start + to);
      if (phrase) found.push(phrase);
    }
    start += line.length + 1;
  }
  return found;
}
