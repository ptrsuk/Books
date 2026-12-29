// Reading fonts that ship with the app, so these choices look the same on
// every device and work with no connection. All three are under the SIL Open
// Font License 1.1 (see THIRD-PARTY-FONTS.md). The titles' font comes first.

import { sheetLink } from "./sheet";
import type { OwnFont } from "../api/types";
import { fontBlob, ownFonts } from "./ownFonts";
import earmarkTitle from "../fonts/earmark-title.woff2?url";
import literata from "@fontsource-variable/literata/files/literata-latin-wght-normal.woff2?url";
import literataItalic from "@fontsource-variable/literata/files/literata-latin-wght-italic.woff2?url";
import literataExt from "@fontsource-variable/literata/files/literata-latin-ext-wght-normal.woff2?url";
import literataExtItalic from "@fontsource-variable/literata/files/literata-latin-ext-wght-italic.woff2?url";
import figtree from "@fontsource-variable/figtree/files/figtree-latin-wght-normal.woff2?url";
import figtreeExt from "@fontsource-variable/figtree/files/figtree-latin-ext-wght-normal.woff2?url";
import atkinson from "@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-400-normal.woff2?url";
import atkinsonItalic from "@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-400-italic.woff2?url";
import atkinsonBold from "@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-700-normal.woff2?url";
import atkinsonBoldItalic from "@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-700-italic.woff2?url";
import atkinsonExt from "@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-ext-400-normal.woff2?url";
import atkinsonExtItalic from "@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-ext-400-italic.woff2?url";
import atkinsonExtBold from "@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-ext-700-normal.woff2?url";
import atkinsonExtBoldItalic from "@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-ext-700-italic.woff2?url";
import dyslexic from "@fontsource/opendyslexic/files/opendyslexic-latin-400-normal.woff2?url";
import dyslexicItalic from "@fontsource/opendyslexic/files/opendyslexic-latin-400-italic.woff2?url";
import dyslexicBold from "@fontsource/opendyslexic/files/opendyslexic-latin-700-normal.woff2?url";
import dyslexicBoldItalic from "@fontsource/opendyslexic/files/opendyslexic-latin-700-italic.woff2?url";

const LATIN =
  "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD";
const LATIN_EXT =
  "U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF";

interface Face {
  family: string;
  file: string;
  weight: string;
  italic?: boolean;
  range: string;
}

const FACES: Face[] = [
  { family: "Earmark Title", file: earmarkTitle, weight: "800", range: `${LATIN},${LATIN_EXT}` },
  { family: "Figtree", file: figtree, weight: "300 900", range: LATIN },
  { family: "Figtree", file: figtreeExt, weight: "300 900", range: LATIN_EXT },
  { family: "Literata", file: literata, weight: "200 900", range: LATIN },
  { family: "Literata", file: literataItalic, weight: "200 900", italic: true, range: LATIN },
  { family: "Literata", file: literataExt, weight: "200 900", range: LATIN_EXT },
  { family: "Literata", file: literataExtItalic, weight: "200 900", italic: true, range: LATIN_EXT },
  { family: "Atkinson Hyperlegible", file: atkinson, weight: "400", range: LATIN },
  { family: "Atkinson Hyperlegible", file: atkinsonItalic, weight: "400", italic: true, range: LATIN },
  { family: "Atkinson Hyperlegible", file: atkinsonBold, weight: "700", range: LATIN },
  { family: "Atkinson Hyperlegible", file: atkinsonBoldItalic, weight: "700", italic: true, range: LATIN },
  { family: "Atkinson Hyperlegible", file: atkinsonExt, weight: "400", range: LATIN_EXT },
  { family: "Atkinson Hyperlegible", file: atkinsonExtItalic, weight: "400", italic: true, range: LATIN_EXT },
  { family: "Atkinson Hyperlegible", file: atkinsonExtBold, weight: "700", range: LATIN_EXT },
  { family: "Atkinson Hyperlegible", file: atkinsonExtBoldItalic, weight: "700", italic: true, range: LATIN_EXT },
  { family: "OpenDyslexic", file: dyslexic, weight: "400", range: LATIN },
  { family: "OpenDyslexic", file: dyslexicItalic, weight: "400", italic: true, range: LATIN },
  { family: "OpenDyslexic", file: dyslexicBold, weight: "700", range: LATIN },
  { family: "OpenDyslexic", file: dyslexicBoldItalic, weight: "700", italic: true, range: LATIN },
];

/** The faces of a family someone brought themselves. */
function ownFaces(family: string): OwnFont[] {
  return ownFonts().filter((font) => font.family === family);
}

function ownRule(font: OwnFont, address: string): string {
  const format = { ttf: "truetype", otf: "opentype", woff: "woff", woff2: "woff2" }[font.format];
  return (
    `@font-face{font-family:"${font.family.replace(/["\\]/g, "")}";font-style:${font.italic ? "italic" : "normal"};` +
    `font-weight:${font.weights ?? font.weight};font-display:swap;src:url("${address}") format("${format}")}`
  );
}

function rule(face: Face, address: string): string {
  return (
    `@font-face{font-family:"${face.family}";font-style:${face.italic ? "italic" : "normal"};` +
    `font-weight:${face.weight};font-display:swap;` +
    `src:url("${address}") format("woff2");unicode-range:${face.range}}`
  );
}

const MARK = "data-books-fonts";

/**
 * Makes the bundled fonts available to the app's own page. A font file is
 * only fetched once something on the page uses it.
 */
export function installFonts() {
  if (document.head.querySelector(`style[${MARK}]`)) return;
  const style = document.createElement("style");
  style.setAttribute(MARK, "");
  style.textContent = FACES.map((face) => rule(face, new URL(face.file, document.baseURI).href)).join("\n");
  document.head.append(style);
}

const firstOf = (stack: string | null | undefined) => stack?.split(",")[0]?.trim().replace(/^["']|["']$/g, "");

/** The bundled family a font stack starts with, if it does. */
export function bundledFamily(stack: string | null | undefined): string | null {
  const first = firstOf(stack);
  return FACES.some((face) => face.family === first) ? first! : null;
}

const blobs = new Map<string, Promise<string>>();

/** A font file as a blob address, fetched once and kept for the visit. */
const blobFor = (file: string): Promise<string> =>
  blobOf(file, async () => {
    const response = await fetch(new URL(file, document.baseURI));
    if (!response.ok) throw new Error(`font ${response.status}`);
    return response.blob();
  });

function blobOf(file: string, get: () => Promise<Blob>): Promise<string> {
  let made = blobs.get(file);
  if (!made) {
    made = get().then((blob) => URL.createObjectURL(blob));
    // A failed fetch may work next time, as when coming back online.
    made.catch(() => blobs.delete(file));
    blobs.set(file, made);
  }
  return made;
}

/** The families, bundled or the reader's own, that some font stacks start with. */
function familiesOf(stacks: (string | null | undefined)[]): { family: string; own: OwnFont[] }[] {
  return stacks.flatMap((stack) => {
    const own = ownFaces(firstOf(stack) ?? "");
    const family = own[0]?.family ?? bundledFamily(stack);
    return family ? [{ family, own }] : [];
  });
}

/** As one word, for the mark on the styles that bring it. */
const wordFor = (family: string) => family.replace(/\s+/g, "-").replace(/["\\]/g, "");
const markFor = (families: { family: string }[]) => families.map((each) => wordFor(each.family)).join(" ");

async function rulesFor(families: { family: string; own: OwnFont[] }[]): Promise<string> {
  const faces = FACES.filter((face) => families.some((each) => each.own.length === 0 && each.family === face.family));
  const own = families.flatMap((each) => each.own);
  const addresses = await Promise.all(faces.map((face) => blobFor(face.file)));
  const rules = await Promise.all(own.map(async (font) => ownRule(font, await blobOf(font.id, () => fontBlob(font)))));
  return [...rules, ...faces.map((face, index) => rule(face, addresses[index]!))].join("\n");
}

/** The same families as an element for the head, for a chapter that has not been opened yet. Empty when there are none. */
export async function fontStyle(...stacks: (string | null | undefined)[]): Promise<string> {
  const families = familiesOf(stacks);
  if (families.length === 0) return "";
  return sheetLink(MARK, markFor(families), await rulesFor(families));
}

/**
 * Makes families, bundled or the reader's own, available inside a book's page. Those pages only
 * allow fonts from blob and data addresses, so the files are fetched here
 * and handed over as blobs. Does nothing for a stack of system fonts.
 */
export async function installFontsInFrame(doc: Document, ...stacks: (string | null | undefined)[]): Promise<void> {
  const families = familiesOf(stacks);
  if (families.length === 0 || !doc.head) return;
  const missing = () => families.filter((each) => !doc.head?.querySelector(`[${MARK}~="${wordFor(each.family)}"]`));
  fetching.set(doc, (fetching.get(doc) ?? 0) + 1);
  try {
    if (missing().length > 0) {
      const wanted = missing();
      const rules = await rulesFor(wanted);
      if (doc.head && missing().length > 0) {
        const style = doc.createElement("style");
        style.setAttribute(MARK, markFor(wanted));
        style.textContent = rules;
        doc.head.append(style);
      }
    }
    // A chapter waiting out of sight would only load them once it is shown, and
    // its lines would move under the reader then.
    const wanted = new Set(families.map((each) => each.family));
    await Promise.all([...(doc.fonts ?? [])].filter((face) => wanted.has(face.family.replace(/^["']|["']$/g, ""))).map((face) => face.load()));
  } catch (error) {
    // The stack's next font is used instead.
    console.warn("A reading font could not be loaded:", error);
  } finally {
    fetching.set(doc, (fetching.get(doc) ?? 1) - 1);
  }
}

/** How many fonts are being fetched for a page. */
const fetching = new WeakMap<Document, number>();

/** Whether a font is still on its way to a page, whose lines will move when it comes. */
export function fontsComing(doc: Document): boolean {
  return (fetching.get(doc) ?? 0) > 0 || doc.fonts?.status === "loading";
}
