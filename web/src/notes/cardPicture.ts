// A highlight as a picture to share. Drawn here, on the reader's own device:
// nothing is sent anywhere until they share it themselves.

export interface Quote {
  text: string;
  title: string;
  author: string;
}

export const CARD_STYLES = [
  { name: "cream", label: "Cream", paper: ["#fbf4e4", "#f1e3c6"], ink: "#3a2f1f", quiet: "#8a7753" },
  { name: "night", label: "Night", paper: ["#1c2333", "#0e1320"], ink: "#f1eee6", quiet: "#9aa3b8" },
  { name: "sage", label: "Sage", paper: ["#dfe9df", "#bcd0be"], ink: "#22352a", quiet: "#5f7a68" },
  { name: "ember", label: "Ember", paper: ["#f6a05c", "#d9583f"], ink: "#fff8ef", quiet: "#ffe0c4" },
] as const;
export type CardStyle = (typeof CARD_STYLES)[number]["name"];

export const CARD_WIDTH = 1080;
export const CARD_HEIGHT = 1350;
const EDGE = 110;
const SERIF = 'Literata, "Iowan Old Style", Georgia, serif';

/** Tidied for a card: one paragraph, without the quotation marks it may have come with. */
export function tidyQuote(text: string): string {
  const plain = text.replace(/\s+/g, " ").trim();
  const inner = /^[“"'‘](.*)[”"'’]$/.exec(plain)?.[1];
  return inner && !/[“”"]/.test(inner) ? inner : plain;
}

/** The text in lines no wider than `width`. */
export function linesOf(text: string, width: number, measure: (text: string) => number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    const longer = line ? `${line} ${word}` : word;
    if (line && measure(longer) > width) {
      lines.push(line);
      line = word;
    } else line = longer;
  }
  if (line) lines.push(line);
  return lines;
}

/** The biggest letters the whole quote fits in; a very long one is cut short at the smallest. */
export function fitQuote(
  text: string,
  width: number,
  height: number,
  measure: (text: string, size: number) => number,
): { size: number; lines: string[] } {
  for (let size = 72; ; size -= 4) {
    const lines = linesOf(text, width, (part) => measure(part, size));
    const room = Math.floor(height / (size * 1.42));
    if (lines.length <= room && lines.every((line) => measure(line, size) <= width)) return { size, lines };
    if (size <= 32) {
      const kept = lines.slice(0, room);
      if (lines.length > room) kept[room - 1] = `${kept[room - 1]!.replace(/[\s.,;:!?]*\S*$/, "")} …`;
      return { size, lines: kept };
    }
  }
}

export function drawQuoteCard(canvas: HTMLCanvasElement, quote: Quote, style: CardStyle) {
  const look = CARD_STYLES.find((each) => each.name === style) ?? CARD_STYLES[0];
  canvas.width = CARD_WIDTH;
  canvas.height = CARD_HEIGHT;
  const pen = canvas.getContext("2d")!;
  const paper = pen.createLinearGradient(0, 0, CARD_WIDTH * 0.3, CARD_HEIGHT);
  paper.addColorStop(0, look.paper[0]);
  paper.addColorStop(1, look.paper[1]);
  pen.fillStyle = paper;
  pen.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);
  pen.textBaseline = "alphabetic";

  pen.fillStyle = look.quiet;
  pen.font = `700 220px ${SERIF}`;
  pen.fillText("“", EDGE - 14, 290);

  const width = CARD_WIDTH - 2 * EDGE;
  const [top, bottom] = [300, CARD_HEIGHT - 290];
  const measure = (text: string, size: number) => {
    pen.font = `500 ${size}px ${SERIF}`;
    return pen.measureText(text).width;
  };
  const { size, lines } = fitQuote(tidyQuote(quote.text), width, bottom - top, measure);
  pen.fillStyle = look.ink;
  pen.font = `500 ${size}px ${SERIF}`;
  const step = size * 1.42;
  const start = top + (bottom - top - lines.length * step) / 2 + size;
  lines.forEach((line, index) => pen.fillText(line, EDGE, start + index * step));

  pen.fillStyle = look.quiet;
  pen.fillRect(EDGE, CARD_HEIGHT - 232, 72, 4);
  const fitted = (text: string, font: string) => {
    pen.font = font;
    let cut = text;
    while (cut.length > 1 && pen.measureText(cut).width > width) cut = `${cut.replace(/\s?…$/, "").slice(0, -1).trimEnd()}…`;
    return cut;
  };
  pen.fillStyle = look.ink;
  pen.fillText(fitted(quote.title, `600 38px ${SERIF}`), EDGE, CARD_HEIGHT - 164);
  pen.fillStyle = look.quiet;
  if (quote.author) pen.fillText(fitted(quote.author, `400 32px ${SERIF}`), EDGE, CARD_HEIGHT - 114);
}
