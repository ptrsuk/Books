import { offsetRange, textBetween } from "./epub/sentence";

// Names in the text of a chapter with a dotted line under them, to be tapped
// to see who that is. The page itself is not changed.

/** Somebody named in a chapter: where, and what they may be called there. */
export interface NameMark {
  id: number;
  at: number;
  words: string[];
}

interface Shown {
  key: string;
  names: { id: number; text: string; range: Range }[];
}

const NAME = "earmark-names";
/** A place carried over from another edition of the book may be this far off. */
const NEAR = 80;
/** How far beside a name a finger may come down. */
const SLACK = 6;
const shown = new WeakMap<Document, Shown>();

type Inside = { CSS?: { highlights?: { set(name: string, value: unknown): void; delete(name: string): void } }; Highlight?: new (...ranges: Range[]) => unknown };
const letter = (text: string | undefined) => text !== undefined && /[\p{L}\p{N}]/u.test(text);

/** Where one of these words stands nearest to a place, and which; the longest of those that begin there. */
export function findName(text: string, near: number, words: string[]): { at: number; word: string } | null {
  let best: { at: number; word: string } | null = null;
  for (const word of words) {
    if (!word) continue;
    for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + 1)) {
      if (letter(text[at - 1]) || letter(text[at + word.length])) continue;
      const nearer = best ? Math.abs(at - near) - Math.abs(best.at - near) : -1;
      if (nearer < 0 || (nearer === 0 && word.length > best!.word.length)) best = { at, word };
    }
  }
  return best;
}

/** Underlines these names in a chapter, in place of those from before; in browsers that can mark text without changing the page. */
export function markNames(frame: Window, marks: NameMark[]): void {
  const { document: doc } = frame;
  const inside = frame as unknown as Inside;
  const highlights = inside.CSS?.highlights;
  if (!highlights || !inside.Highlight || !doc.body) return;
  const key = JSON.stringify(marks);
  const before = shown.get(doc);
  if (before ? before.key === key && before.names.every((each) => each.range.startContainer.isConnected) : marks.length === 0) return;
  const names: Shown["names"] = [];
  for (const mark of marks) {
    const from = Math.max(0, mark.at - NEAR);
    const found = findName(textBetween(doc, from, mark.at + NEAR * 2), mark.at - from, mark.words);
    const range = found && offsetRange(doc, from + found.at, from + found.at + found.word.length);
    if (range) names.push({ id: mark.id, text: found.word, range });
  }
  shown.set(doc, { key, names });
  if (names.length === 0) return highlights.delete(NAME);
  if (doc.head && !doc.head.querySelector("style[data-names]")) {
    const style = doc.createElement("style");
    style.setAttribute("data-names", "");
    style.textContent = `::highlight(${NAME}){text-decoration:underline dotted rgb(74,163,150);text-decoration-thickness:2px;text-underline-offset:.2em}`;
    doc.head.append(style);
  }
  highlights.set(NAME, new inside.Highlight(...names.map((each) => each.range)));
}

/** The underlined name at a point of the chapter's window, if there is one. */
export function nameAt(doc: Document, x: number, y: number): { id: number; text: string } | null {
  for (const { id, text, range } of shown.get(doc)?.names ?? []) {
    for (const box of range.getClientRects()) {
      if (x >= box.left - SLACK && x <= box.right + SLACK && y >= box.top - SLACK && y <= box.bottom + SLACK) return { id, text };
    }
  }
  return null;
}
