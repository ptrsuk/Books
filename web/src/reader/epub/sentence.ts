// The text of a chapter as the alignment tool counts it (tools/align/align.py):
// runs of white space, and the breaks between blocks, are one character.
// Offsets counted this way mean the same place on every screen, so they are
// what bookmarks, page numbers and the audiobook's sentences are kept in.

const SKIP = new Set(["script", "style", "head", "title", "rt", "rp"]);
const BLOCK = new Set([
  "p", "div", "br", "li", "h1", "h2", "h3", "h4", "h5", "h6", "tr", "blockquote", "section", "article", "td", "th", "dt", "dd", "figcaption",
]);

interface Letters {
  nodes: Text[];
  /** For each counted character: which text node it is in, and where. A gap between words is counted with the letter before it. */
  node: number[];
  at: number[];
  /** The gaps between two blocks, such as paragraphs. */
  parted: Set<number>;
}

function lettersOf(root: Element): Letters {
  const letters: Letters = { nodes: [], node: [], at: [], parted: new Set() };
  let gap = false;
  let block = false;
  const visit = (parent: Node) => {
    for (let child = parent.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 3 || child.nodeType === 4) {
        const text = (child as Text).data;
        const index = letters.nodes.push(child as Text) - 1;
        for (let at = 0; at < text.length; at += 1) {
          const code = text.charCodeAt(at);
          if (code === 32 || (code >= 9 && code <= 13)) {
            gap = true;
            continue;
          }
          if (gap && letters.node.length > 0) {
            if (block) letters.parted.add(letters.node.length);
            letters.node.push(letters.node[letters.node.length - 1]!);
            letters.at.push(letters.at[letters.at.length - 1]!);
          }
          gap = block = false;
          letters.node.push(index);
          letters.at.push(at);
        }
      } else if (child.nodeType === 1) {
        const name = (child as Element).localName.toLowerCase();
        if (SKIP.has(name)) continue;
        if (BLOCK.has(name)) gap = block = true;
        visit(child);
        if (BLOCK.has(name)) gap = block = true;
      }
    }
  };
  visit(root);
  return letters;
}

const known = new WeakMap<Document, Letters>();
function lettersIn(doc: Document): Letters {
  let letters = known.get(doc);
  if (!letters || !letters.nodes.every((node) => node.isConnected)) {
    letters = lettersOf(doc.body ?? doc.documentElement);
    known.set(doc, letters);
  }
  return letters;
}

export function textLength(root: Element): number {
  return lettersOf(root).node.length;
}

/** The text itself, a character for each offset: a line break between blocks, and spaces for the number of a note. */
export function textOf(root: Element): string {
  const { nodes, node, at, parted } = lettersOf(root);
  const numbers = nodes.map((each) => /^[\s\d*†‡§()[\]]+$/.test(each.data) && Boolean(each.parentElement?.closest("sup, a[role='doc-noteref']")));
  let text = "";
  for (let index = 0; index < node.length; index += 1) {
    if (parted.has(index)) text += "\n";
    else if ((node[index] === node[index - 1] && at[index] === at[index - 1]) || numbers[node[index]!]) text += " ";
    else text += nodes[node[index]!]!.data[at[index]!];
  }
  return text;
}

/** How many characters come before an element. */
export function offsetOf(root: Element, element: Element): number {
  const letters = lettersOf(root);
  const first = letters.nodes.findIndex((node) => element.contains(node) && node.data.trim() !== "");
  if (first < 0) return 0;
  const at = letters.node.findIndex((node, index) => node === first && !/\s/.test(letters.nodes[node]!.data[letters.at[index]!]!));
  return Math.max(0, at);
}

/** The same for the elements with these ids, all in one go. An empty one, such as an anchor, counts from the text after it. */
export function offsetsOf(root: Element, ids: ReadonlySet<string>): Map<string, number> {
  const letters = lettersOf(root);
  const starts = new Map<number, number>();
  letters.node.forEach((node, index) => {
    if (!starts.has(node)) starts.set(node, index);
  });
  const order = new Map(letters.nodes.map((node, index) => [node as Node, index]));
  const found = new Map<string, number>();
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT | NodeFilter.SHOW_CDATA_SECTION);
  let waiting: string[] = [];
  for (let at: Node | null = root; at; at = walker.nextNode()) {
    if (at.nodeType === Node.ELEMENT_NODE) {
      const id = (at as Element).id || (at as Element).getAttribute("name");
      if (id && ids.has(id) && !found.has(id)) waiting.push(id);
      continue;
    }
    const start = waiting.length > 0 ? starts.get(order.get(at) ?? -1) : undefined;
    if (start === undefined) continue;
    for (const id of waiting) found.set(id, start);
    waiting = [];
  }
  for (const id of waiting) found.set(id, letters.node.length);
  return found;
}

/** The stretch of a chapter between two offsets, or null when it starts past the end. */
export function offsetRange(doc: Document, from: number, to: number): Range | null {
  const letters = lettersIn(doc);
  const last = Math.min(letters.node.length, Math.ceil(to)) - 1;
  const first = Math.max(0, Math.floor(from));
  if (last < first) return null;
  const range = doc.createRange();
  range.setStart(letters.nodes[letters.node[first]!]!, letters.at[first]!);
  range.setEnd(letters.nodes[letters.node[last]!]!, letters.at[last]! + 1);
  return range;
}

/**
 * Where one character stands. Beside the hyphen of a broken word Safari gives a letter
 * two boxes, one on each line and maybe on two pages: its own is the last.
 */
export function letterBox(doc: Document, offset: number): DOMRect | null {
  const range = offsetRange(doc, offset, offset + 1);
  if (!range) return null;
  const boxes = [...range.getClientRects()].filter((box) => box.width > 0 && box.height > 0);
  return boxes.length > 1 ? boxes[boxes.length - 1]! : range.getBoundingClientRect();
}

/** How many pages ahead of the one on the screen a character is, judged as `screenSpan` judges it. */
export const screensAway = (box: DOMRect, width: number) => Math.floor(middleX(box) / width);

/** The text between two offsets, with a space for every gap. */
export function textBetween(doc: Document, from: number, to: number): string {
  const { node, at, nodes } = lettersIn(doc);
  let text = "";
  for (let index = Math.max(0, from); index < Math.min(node.length, to); index += 1) {
    text += node[index] === node[index - 1] && at[index] === at[index - 1] ? " " : nodes[node[index]!]!.data[at[index]!];
  }
  return text;
}

/** The word that starts at an offset, without the punctuation after it. */
export function wordRange(doc: Document, offset: number): Range | null {
  const { node, at, nodes } = lettersIn(doc);
  if (offset < 0 || offset >= node.length) return null;
  let end = offset + 1;
  // A gap between words is counted with the letter before it.
  while (end < node.length && !(node[end] === node[end - 1] && at[end] === at[end - 1])) end += 1;
  while (end > offset + 1 && !/[\p{L}\p{N}]/u.test(nodes[node[end - 1]!]!.data[at[end - 1]!]!)) end -= 1;
  return offsetRange(doc, offset, end);
}

/** Which way the text runs off the screen: down when scrolling, else towards the next page. */
export type Flow = "right" | "left" | "down";

/** The offsets of the first character on the screen and of the first one after it. Null for a page with no text. */
export function screenSpan(frame: Window, flow: Flow): { from: number; to: number } | null {
  const from = screenStart(frame, flow);
  const to = offsetWhere(frame, (box) =>
    flow === "down" ? middleY(box) > frame.innerHeight : flow === "right" ? middleX(box) > frame.innerWidth : middleX(box) < 0,
  );
  return to > from ? { from, to } : null;
}

/** The offset of the first character on the screen or, on a page with no text, after it. */
export function screenStart(frame: Window, flow: Flow): number {
  return offsetWhere(frame, (box) => (flow === "down" ? middleY(box) >= 0 : flow === "right" ? middleX(box) >= 0 : middleX(box) <= frame.innerWidth));
}

const middleX = (box: DOMRect) => (box.left + box.right) / 2;
const middleY = (box: DOMRect) => (box.top + box.bottom) / 2;

/** Offsets rise along the way the text runs, so the first one whose place `holds` can be found by halving. */
function offsetWhere(frame: Window, holds: (box: DOMRect) => boolean): number {
  const doc = frame.document;
  const { node } = lettersIn(doc);
  const boxAt = (index: number) => letterBox(doc, index)!;
  let low = 0;
  let high = node.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (holds(boxAt(middle))) high = middle;
    else low = middle + 1;
  }
  return low;
}

/** The first words from an offset on, cut at a space. */
export function wordsAt(doc: Document, from: number, length = 90): string {
  const text = offsetRange(doc, from, from + length)?.toString() ?? "";
  const cut = text.length >= length ? text.replace(/\s+\S*$/, "") : text;
  return cut.trim();
}
