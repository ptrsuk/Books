// What a book's own layout does that pages cannot take. Used by the web
// reader and, by way of inpage.ts, inside the app.

/** Kinds of box that a browser never cuts between two pages, and what each can be instead. */
const CUTTABLE: Record<string, string> = {
  "inline-block": "block",
  "inline-table": "table",
  "inline-flex": "block",
  "inline-grid": "block",
};
const WHOLE = "img,svg,svg *,video,audio,iframe,canvas,object,embed,math,math *,br,hr";
const SOMETHING = "img,svg,image,video,audio,iframe,canvas,object,embed,math,table,hr,input";

/**
 * A box that may not be cut and is taller than the page loses everything past
 * the page's foot. Some books put all of their text into one such box: those
 * are turned into ones that run on from page to page.
 */
export function cutTallBoxes(frame: Window): void {
  const doc = frame.document;
  if (!doc.body) return;
  // Laid out in columns, what can be cut is never taller than one. Scrolling, everything may be.
  const columns = frame.getComputedStyle(doc.documentElement);
  const paged = parseFloat(columns.columnWidth) > 0 || parseInt(columns.columnCount) > 0;
  let changed = 0;
  for (const element of doc.body.querySelectorAll<HTMLElement>("*")) {
    if (element.getBoundingClientRect().height <= frame.innerHeight + 1 || element.matches(WHOLE)) continue;
    const style = frame.getComputedStyle(element);
    if (paged && element.localName === "table" && /table/.test(style.display)) {
      // Setting it on lines of its own is enough where tables are cut between their rows. Firefox never cuts one.
      force(element, { display: "table" });
      if (element.getBoundingClientRect().height > frame.innerHeight + 1) rowsApart(element as HTMLTableElement);
      changed += 1;
      continue;
    }
    if (paged && style.display === "table-cell") {
      // One row of several pages: its cells go one under the other.
      const row = element.parentElement as HTMLElement;
      for (const part of [row, ...row.children]) force(part as HTMLElement, { display: "block", width: "auto" });
      changed += 1;
      continue;
    }
    const instead = CUTTABLE[style.display];
    if (instead) element.style.setProperty("display", instead, "important");
    // Lines that fall outside a box of a set height are shown all the same, so nothing is lost by letting go of it.
    const clipped = paged && /auto|scroll|hidden|clip/.test(style.overflowY);
    if (clipped) element.style.setProperty("overflow", "visible", "important");
    if ((instead || clipped) && (changed += 1) > 50) return;
  }
}

/** How wide a box is. One that runs on over several pages lies in a piece on each: its whole box is as wide as all of them. */
const widthOf = (element: Element) => Math.max(0, ...[...element.getClientRects()].map((piece) => piece.width));

const force = (element: HTMLElement | MathMLElement, rules: Record<string, string>) => {
  for (const [name, value] of Object.entries(rules)) element.style.setProperty(name, value, "important");
};

/** Makes each row of a table a table of its own, with the columns as wide as they were, so that a page can end between two. */
function rowsApart(table: HTMLTableElement): void {
  if (framesText(table)) return asBlocks(table);
  const rows = [...table.rows].map((row) => {
    const wide = row.getBoundingClientRect().width || 1;
    return { row, cells: [...row.cells].map((cell) => ({ cell, part: (cell.getBoundingClientRect().width / wide) * 100 })) };
  });
  for (const part of [table, ...table.tBodies, table.tHead, table.tFoot]) if (part) force(part, { display: "block" });
  for (const { row, cells } of rows) {
    force(row, { display: "table", "table-layout": "fixed", width: "100%" });
    for (const { cell, part } of cells) force(cell, { width: `${part.toFixed(2)}%` });
  }
}

/** A table that only frames the text, with everything in one column or more tables inside, is no table. */
const framesText = (table: HTMLTableElement) => table.querySelector("table") !== null || [...table.rows].every((row) => row.cells.length < 2);

/** A table's cells one under the other, as ordinary text. */
function asBlocks(table: HTMLTableElement): void {
  const rows = [...table.rows];
  for (const part of [table, ...table.tBodies, ...rows, ...rows.flatMap((row) => [...row.cells])]) force(part, { display: "block", width: "auto" });
}

/**
 * Safari lets a table given a width in pixels stay wider than its column, whatever
 * the style sheet says, and any browser lets one whose cells are. Once a chapter is
 * laid out, a table or a formula that runs past the column is made to fit it, one
 * step at a time, so that no text is cut off.
 */
export function fitWide(frame: Window): void {
  const doc = frame.document;
  const root = doc.documentElement;
  if (!root || frame.getComputedStyle(root).writingMode.startsWith("vertical")) return;
  // The page less its margins, which are the body's.
  const edges = doc.body ? frame.getComputedStyle(doc.body) : null;
  const margins = edges ? [edges.paddingLeft, edges.paddingRight, edges.marginLeft, edges.marginRight].reduce((sum, each) => sum + (parseFloat(each) || 0), 0) : 0;
  const column = (parseFloat(frame.getComputedStyle(root).columnWidth) || frame.innerWidth) - margins;
  if (!(column > 0)) return;
  const fits = (element: Element) => widthOf(element) <= column + 1;
  for (const table of doc.querySelectorAll<HTMLTableElement>("table")) {
    if (fits(table)) continue;
    const cells = [...table.rows].flatMap((row) => [...row.cells]);
    if (framesText(table)) {
      asBlocks(table);
      continue;
    }
    force(table, { width: "100%", "min-width": "0" });
    for (const cell of cells) force(cell, { width: "auto", "min-width": "0" });
    if (fits(table) || shrink(table, column, 75)) continue;
    // Scrolled sideways, it is a box that cannot be cut between pages: only for one that fits on one.
    force(table, { display: "block", "overflow-x": "auto" });
    if (table.getBoundingClientRect().height <= frame.innerHeight) continue;
    // Last, as it squeezes a narrow cell to a letter a line.
    force(table, { display: "table", "overflow-x": "visible", "overflow-wrap": "anywhere" });
    if (!fits(table)) shrink(table, column, 55);
  }
  for (const formula of doc.querySelectorAll<MathMLElement>("math")) {
    if (!fits(formula)) shrink(formula, column, 55);
  }
}

/** Sets something in letters small enough for the column, down to `least` per cent. False when it still does not fit. */
function shrink(element: HTMLElement | MathMLElement, column: number, least: number): boolean {
  let size = 100;
  // Not all of a thing shrinks with its letters, so once may not be enough.
  for (let round = 0; round < 3 && size > least; round += 1) {
    size = Math.max(least, Math.floor((size * column) / widthOf(element)));
    force(element, { "font-size": `${size}%` });
    if (widthOf(element) <= column + 1) return true;
  }
  if (least >= 75) element.style.removeProperty("font-size");
  return false;
}

/** No words, and nothing to look at. */
const isBlank = (node: Node): boolean =>
  node.nodeType === 3
    ? !(node as Text).data.trim()
    : node.nodeType !== 1 || (!node.textContent?.trim() && !(node as Element).matches(SOMETHING) && !(node as Element).querySelector(SOMETHING));

/** Takes away the room of the empty lines that end at `node`, but not the elements: a link may lead to one. */
function closeUp(node: Node | null): void {
  for (; node && isBlank(node); node = node.previousSibling) {
    if (node.nodeType !== 1) continue;
    const element = node as HTMLElement;
    if (element.localName === "br") element.style.setProperty("display", "none", "important");
    else element.style.cssText += ";block-size:0!important;min-block-size:0!important;margin-block:0!important;padding-block:0!important;border:0!important;overflow:hidden!important";
  }
}

/**
 * Empty lines at the end of a chapter are only there to keep it apart from the
 * next one. Where the next one begins on a page of its own they are not
 * needed, and can come out as a page with nothing on it.
 */
export function closeEmptyEnds(frame: Window): void {
  const body = frame.document.body;
  if (!body || !body.textContent?.trim()) return;
  let last: Node | null = body;
  while (last?.lastChild && !isBlank(last)) {
    closeUp(last.lastChild);
    last = [...last.childNodes].reverse().find((each) => !isBlank(each)) ?? null;
  }
  for (const heading of body.querySelectorAll<HTMLElement>("h1,h2,h3,[data-new-page]")) {
    if (!/page|column|always|left|right|recto|verso/.test(frame.getComputedStyle(heading).breakBefore) && !("newPage" in heading.dataset)) continue;
    // Up to where something comes before the heading, when it is the first thing in its box.
    let start: Node = heading;
    while (start !== body && [...before(start)].every(isBlank)) {
      closeUp(start.previousSibling);
      start = start.parentNode!;
    }
    if (start !== body) closeUp(start.previousSibling);
  }
}

function* before(node: Node): Generator<Node> {
  for (let each = node.previousSibling; each; each = each.previousSibling) yield each;
}
