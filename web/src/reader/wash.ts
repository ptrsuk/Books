type Highlights = { set(name: string, value: unknown): void; delete(name: string): void };

/** The kinds of passage that are washed with colour without touching the page. */
const COLOURS = {
  /** The sentence being read out. */
  voice: "rgba(245,184,61,.38)",
  /** The word being said, over its sentence. */
  word: "rgba(245,184,61,.6)",
  /** What was said while the listener's mind was elsewhere. */
  missed: "rgba(74,163,150,.26)",
};
export type Wash = keyof typeof COLOURS;

/** Washes a passage, or takes the wash away; in browsers that can mark text without changing the page. */
export function markPassage(frame: Window, kind: Wash, range: Range | null) {
  if (frame.closed) return;
  const inside = frame as unknown as { CSS?: { highlights?: Highlights }; Highlight?: new (...ranges: Range[]) => unknown };
  const marks = inside.CSS?.highlights;
  if (!marks || !inside.Highlight) return;
  const name = `earmark-${kind}`;
  if (!range) return marks.delete(name);
  const { head } = frame.document;
  if (head && !head.querySelector(`style[data-wash="${kind}"]`)) {
    const style = frame.document.createElement("style");
    style.setAttribute("data-wash", kind);
    style.textContent = `::highlight(${name}){background-color:${COLOURS[kind]}}`;
    head.append(style);
  }
  const mark = new inside.Highlight(range) as { priority: number };
  if (kind === "word") mark.priority = 1;
  marks.set(name, mark);
}
