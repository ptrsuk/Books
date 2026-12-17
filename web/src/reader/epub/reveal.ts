// A search result knows how far through the chapter's text its words are, and
// Readium is sent to that fraction of the chapter's length. Text and length do
// not keep step (headings, pictures, a different font), so in a long chapter
// the page shown can be one or two short of the words. Once the chapter is on
// show, the words themselves are looked for and the page put right.

const squeezed = (text: string) => text.replace(/\s+/g, "");

/** Where `match` is in the chapter, told apart from its twins by the words `before` it. Null when it is not there. */
export function rangeOf(doc: Document, before: string, match: string): Range | null {
  const root = doc.body ?? doc.documentElement;
  const wanted = squeezed(match);
  if (!root || !wanted) return null;
  const nodes: Text[] = [];
  const walker = doc.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text);
  const flat = nodes.map((node) => squeezed(node.data)).join("");
  // As much of the words before as still finds it; none at all if the book's text and the page's differ there.
  let lead = squeezed(before).slice(-40);
  let found = -1;
  for (;;) {
    found = flat.indexOf(lead + wanted);
    if (found >= 0 || !lead) break;
    lead = lead.slice(Math.ceil(lead.length / 2));
  }
  if (found < 0) return null;
  const from = found + lead.length;
  const to = from + wanted.length;
  // The place of a squeezed offset: which text node, and how far into it as written.
  const place = (offset: number, end: boolean): [Text, number] | null => {
    let passed = 0;
    for (const node of nodes) {
      const length = squeezed(node.data).length;
      if (offset < passed + length || (end && offset === passed + length && length > 0)) {
        let counted = passed;
        for (let at = 0; at < node.data.length; at += 1) {
          if (!end && counted === offset && !/\s/.test(node.data[at]!)) return [node, at];
          if (!/\s/.test(node.data[at]!)) counted += 1;
          if (end && counted === offset) return [node, at + 1];
        }
      }
      passed += length;
    }
    return null;
  };
  const start = place(from, false);
  const finish = place(to, true);
  if (!start || !finish) return null;
  const range = doc.createRange();
  range.setStart(start[0], start[1]);
  range.setEnd(finish[0], finish[1]);
  return range;
}

/**
 * How many pages on (or back, when negative) from the one on show the words are,
 * in a chapter laid out as pages side by side. Null when they cannot be found.
 */
export function pagesAway(frame: Window, before: string, match: string): number | null {
  const range = rangeOf(frame.document, before, match);
  const box = range?.getClientRects()[0] ?? range?.getBoundingClientRect();
  const view = frame.innerWidth;
  if (!box || !(view > 0) || (box.width === 0 && box.height === 0)) return null;
  const rightToLeft = frame.getComputedStyle(frame.document.documentElement).direction === "rtl";
  const across = Math.floor((box.left + 1) / view);
  return rightToLeft ? -across : across;
}
