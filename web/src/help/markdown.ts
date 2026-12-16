// Just enough Markdown to show the project's own guides inside the reader:
// headings, paragraphs, lists (with paragraphs and code inside an item),
// fenced code, and bold, code and links within a line. Nothing else is
// needed, so nothing else is here; a guide that uses more shows it as text.

export type Inline =
  | { kind: "text"; text: string }
  | { kind: "strong"; children: Inline[] }
  | { kind: "code"; text: string }
  | { kind: "link"; href: string; children: Inline[] };

export type Block =
  | { kind: "heading"; level: number; children: Inline[] }
  | { kind: "paragraph"; children: Inline[] }
  | { kind: "code"; text: string }
  | { kind: "list"; ordered: boolean; items: Block[][] };

const INLINE = /(\*\*([^*]+)\*\*)|(`([^`]+)`)|(\[([^\]]+)\]\(([^)\s]+)\))/g;

export function inline(text: string): Inline[] {
  const found: Inline[] = [];
  let from = 0;
  for (const match of text.matchAll(INLINE)) {
    if (match.index > from) found.push({ kind: "text", text: text.slice(from, match.index) });
    if (match[1]) found.push({ kind: "strong", children: inline(match[2]!) });
    else if (match[3]) found.push({ kind: "code", text: match[4]! });
    else found.push({ kind: "link", href: match[7]!, children: inline(match[6]!) });
    from = match.index + match[0].length;
  }
  if (from < text.length) found.push({ kind: "text", text: text.slice(from) });
  return found;
}

const ITEM = /^(\s*)(?:([-*])|(\d+)\.)\s+(.*)$/;
const indentOf = (line: string) => line.length - line.trimStart().length;

export function parse(markdown: string): Block[] {
  const lines = markdown.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").split("\n");
  const blocks: Block[] = [];
  let at = 0;
  while (at < lines.length) {
    const line = lines[at]!;
    if (!line.trim()) {
      at += 1;
      continue;
    }
    const fence = /^(\s*)```/.exec(line);
    if (fence) {
      const body: string[] = [];
      at += 1;
      while (at < lines.length && !/^\s*```/.test(lines[at]!)) body.push(lines[at++]!.slice(Math.min(fence[1]!.length, indentOf(lines[at - 1]!))));
      at += 1;
      blocks.push({ kind: "code", text: body.join("\n") });
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      blocks.push({ kind: "heading", level: heading[1]!.length, children: inline(heading[2]!.trim()) });
      at += 1;
      continue;
    }
    const first = ITEM.exec(line);
    if (first) {
      const ordered = first[3] !== undefined;
      const base = first[1]!.length;
      const items: Block[][] = [];
      while (at < lines.length) {
        const start = ITEM.exec(lines[at]!);
        if (!start || start[1]!.length !== base || (start[3] !== undefined) !== ordered) break;
        // Everything up to the next item at this depth, or the first line back at the margin, is this item's.
        const inner = [start[4]!];
        at += 1;
        while (at < lines.length) {
          const next = lines[at]!;
          if (next.trim() && indentOf(next) <= base) break;
          inner.push(next);
          at += 1;
        }
        const depth = Math.min(...inner.slice(1).filter((each) => each.trim()).map(indentOf), Infinity);
        items.push(parse([inner[0]!, ...inner.slice(1).map((each) => each.slice(Number.isFinite(depth) ? depth : 0))].join("\n")));
        // Blank lines between items do not end the list.
        while (at < lines.length && !lines[at]!.trim()) at += 1;
      }
      blocks.push({ kind: "list", ordered, items });
      continue;
    }
    const words = [line.trim()];
    at += 1;
    while (at < lines.length && lines[at]!.trim() && !ITEM.test(lines[at]!) && !/^\s*(```|#{1,6}\s)/.test(lines[at]!)) {
      words.push(lines[at]!.trim());
      at += 1;
    }
    blocks.push({ kind: "paragraph", children: inline(words.join(" ")) });
  }
  return blocks;
}

/** The words of a heading, for the page's title and for anchors. */
export const plain = (children: Inline[]): string =>
  children.map((each) => (each.kind === "text" || each.kind === "code" ? each.text : plain(each.children))).join("");
