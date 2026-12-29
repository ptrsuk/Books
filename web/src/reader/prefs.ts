import type { IEpubPreferences } from "@readium/navigator";
import { TextAlignment } from "@readium/navigator";
import { persistentStore, Store, useStore } from "../store";
import { ownFamily, ownStack } from "./ownFonts";
import type { Texture } from "./texture";
import type { Warmth } from "./warmth";

// How the page looks. `null` always means "as the publisher set it".

export type PageName =
  | "light" | "cream" | "paper" | "sepia" | "green" | "sky" | "cherry" | "solarized"
  | "gray" | "dark" | "gruvbox" | "nord" | "deepSea" | "midnight" | "plum" | "black";
export type ThemeName = "auto" | "custom" | PageName;

export interface Theme {
  name: "custom" | PageName;
  label: string;
  background: string;
  text: string;
  link: string;
  dark: boolean;
}

// The app has the same pages (Theme in BooksCore/ReaderSettings.swift).
export const THEMES: (Theme & { name: PageName })[] = [
  { name: "light", label: "White", background: "#ffffff", text: "#121212", link: "#0b62c4", dark: false },
  { name: "cream", label: "Cream", background: "#f3ead6", text: "#24312f", link: "#0b57a8", dark: false },
  { name: "paper", label: "Paper", background: "#f7f4ec", text: "#22201c", link: "#0b62c4", dark: false },
  { name: "sepia", label: "Sepia", background: "#faf4e8", text: "#3b2f20", link: "#8a4b12", dark: false },
  { name: "green", label: "Green", background: "#cfe8d2", text: "#22352a", link: "#0a5a8a", dark: false },
  { name: "sky", label: "Sky", background: "#dde9f4", text: "#1d2e3f", link: "#0b57a8", dark: false },
  { name: "cherry", label: "Cherry", background: "#f9e3e5", text: "#43212a", link: "#96274a", dark: false },
  { name: "solarized", label: "Solarized", background: "#fdf6e3", text: "#4a5b62", link: "#1a6da3", dark: false },
  { name: "gray", label: "Gray", background: "#4a4a4c", text: "#e2e2e2", link: "#a9d2ff", dark: true },
  { name: "dark", label: "Slate", background: "#1c1c1e", text: "#d6d6d8", link: "#8ec5ff", dark: true },
  { name: "gruvbox", label: "Gruvbox", background: "#282828", text: "#ebdbb2", link: "#8fc0a9", dark: true },
  { name: "nord", label: "Nord", background: "#2e3440", text: "#d8dee9", link: "#8fc7d8", dark: true },
  { name: "deepSea", label: "Deep sea", background: "#002b36", text: "#a9b8b8", link: "#5fb4e8", dark: true },
  { name: "midnight", label: "Midnight", background: "#10182b", text: "#c6d1e5", link: "#8ec5ff", dark: true },
  { name: "plum", label: "Plum", background: "#2b1a22", text: "#e6cdd6", link: "#f0a3c0", dark: true },
  { name: "black", label: "Black", background: "#000000", text: "#d6d6d6", link: "#8ec5ff", dark: true },
];

/** What the small print around the page can say while the bars are away. The app has the battery as well. */
export type PageLine = "none" | "title" | "chapter" | "page" | "percent" | "pagesLeft" | "chapterTime" | "bookTime" | "clock";
export const PAGE_LINES: { name: PageLine; label: string }[] = [
  { name: "none", label: "Nothing" },
  { name: "title", label: "Book title" },
  { name: "chapter", label: "Chapter" },
  { name: "page", label: "Page number" },
  { name: "percent", label: "How far through" },
  { name: "pagesLeft", label: "Pages left in chapter" },
  { name: "chapterTime", label: "Time left in chapter" },
  { name: "bookTime", label: "Time left in book" },
  { name: "clock", label: "Clock" },
];

export interface FontChoice {
  key: string;
  label: string;
  /** The CSS font stack, or null for the book's own fonts. */
  stack: string | null;
}

// The first three after "Original" ship with the app (src/reader/fonts.ts)
// and look the same everywhere. The rest are stacks of fonts that come with
// Apple, Windows and Android devices, each with a close match on the others.
export const FONTS: FontChoice[] = [
  { key: "original", label: "Original", stack: null },
  { key: "literata", label: "Literata", stack: 'Literata, "Iowan Old Style", Georgia, serif' },
  { key: "hyperlegible", label: "Hyperlegible", stack: '"Atkinson Hyperlegible", Verdana, system-ui, sans-serif' },
  { key: "dyslexic", label: "Dyslexic", stack: 'OpenDyslexic, "Comic Sans MS", Verdana, sans-serif' },
  { key: "bookerly", label: "Book", stack: '"Iowan Old Style", "Palatino Linotype", Palatino, "Book Antiqua", "Noto Serif", Georgia, serif' },
  { key: "charter", label: "Charter", stack: 'Charter, "Bitstream Charter", "Sitka Text", Cambria, "Noto Serif", serif' },
  { key: "georgia", label: "Georgia", stack: 'Georgia, "Times New Roman", "Noto Serif", serif' },
  { key: "newyork", label: "New York", stack: '"New York", ui-serif, "Constantia", "Noto Serif", Georgia, serif' },
  { key: "sans", label: "Sans", stack: 'system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", sans-serif' },
  { key: "avenir", label: "Avenir", stack: '"Avenir Next", Avenir, "Segoe UI", Candara, "Noto Sans", sans-serif' },
  { key: "seravek", label: "Seravek", stack: 'Seravek, "Gill Sans", "Gill Sans MT", "Trebuchet MS", "Noto Sans", sans-serif' },
  { key: "rounded", label: "Rounded", stack: 'ui-rounded, "SF Pro Rounded", "Arial Rounded MT Bold", "Varela Round", system-ui, sans-serif' },
  { key: "mono", label: "Mono", stack: 'ui-monospace, "SF Mono", Menlo, Consolas, "Roboto Mono", monospace' },
];

/** The stack for a setting's font: one of these, or one the reader brought. */
export function fontStack(key: string): string | null {
  const own = ownFamily(key);
  return own ? ownStack(own) : (FONTS.find((font) => font.key === key)?.stack ?? null);
}

export interface ReaderPrefs {
  theme: ThemeName;
  /** The pages "Auto" goes between, by day and by night. */
  autoLight: ThemeName;
  autoDark: ThemeName;
  /** The reader's own colours, for the "Mine" page. */
  ownPage: string;
  ownInk: string;
  /** What the page seems to be made of. */
  texture: Texture;
  topLine: PageLine;
  leftLine: PageLine;
  rightLine: PageLine;
  font: string;
  /** Chapter names in Earmark's lettering, or as the book has them. */
  titles: "earmark" | "book";
  /** Text size as a multiple of the book's own. */
  fontSize: number;
  fontWeight: number | null;
  lineHeight: number | null;
  /** Characters per line the layout aims for. */
  lineLength: number;
  /** Space at the sides of the page, in pixels. */
  margins: number;
  paragraphSpacing: number | null;
  paragraphIndent: number | null;
  letterSpacing: number | null;
  wordSpacing: number | null;
  textAlign: "original" | "start" | "justify";
  hyphens: boolean | null;
  columns: "auto" | 1 | 2;
  scroll: boolean;
  /** Pages turn with a swipe up instead of a swipe sideways. */
  turnsDown: boolean;
  /** A new page glides into place rather than just being there. */
  glide: boolean;
  /** PDF, scrolling: fit the page's width, fit the whole page, or a zoom factor. */
  pdfZoom: "fit" | "page" | number;
  /** PDF: one page at a time, or all of them in one long scroll. */
  pdfPaged: boolean;
  /** PDF: the size while turning pages, where a whole page is the natural fit. */
  pdfPageZoom: "fit" | "page" | number;
  /** PDF: pages side by side. "auto" is two on a wide screen. */
  pdfSpread: "auto" | "single" | "double";
  /** PDF: invert pages in dark themes. */
  pdfDarkPages: boolean;
  /** PDF: leave out the empty edges of the pages. */
  pdfTrim: boolean;
  /** Marks each word as it is said, in books lined up closely enough to know. */
  markWords: boolean;
  /** Warmer pages, for the eyes at night. */
  warmth: Warmth;
  warmthStrength: number;
}

export const DEFAULT_PREFS: ReaderPrefs = {
  theme: "auto",
  autoLight: "cream",
  autoDark: "dark",
  ownPage: "#efe3cc",
  ownInk: "#33291c",
  texture: "none",
  topLine: "chapter",
  leftLine: "pagesLeft",
  rightLine: "page",
  font: "literata",
  titles: "earmark",
  fontSize: 1.1,
  fontWeight: null,
  lineHeight: 1.55,
  lineLength: 65,
  margins: 28,
  paragraphSpacing: null,
  paragraphIndent: null,
  letterSpacing: null,
  wordSpacing: null,
  textAlign: "start",
  hyphens: true,
  columns: "auto",
  scroll: false,
  turnsDown: false,
  glide: true,
  pdfZoom: "fit",
  pdfPaged: true,
  pdfPageZoom: "page",
  pdfSpread: "auto",
  pdfDarkPages: false,
  pdfTrim: true,
  markWords: true,
  warmth: "off",
  warmthStrength: 0.6,
};

/** The look books had before there was one of Earmark's own: whatever the publisher set. */
const PUBLISHERS = {
  font: "original",
  titles: "book",
  fontSize: 1,
  fontWeight: null,
  lineHeight: null,
  lineLength: 65,
  margins: 24,
  paragraphSpacing: null,
  paragraphIndent: null,
  letterSpacing: null,
  wordSpacing: null,
  textAlign: "original",
  hyphens: null,
} as const satisfies Partial<ReaderPrefs>;

/** Settings saved before then: somebody who never chose a look for the text gets the new one, and any other choice stands. */
export function upgraded(saved: Partial<ReaderPrefs>): Partial<ReaderPrefs> {
  if (saved.titles) return saved;
  const next = { ...saved };
  const untouched = Object.entries(PUBLISHERS).every(([key, value]) => key === "titles" || (saved[key as keyof ReaderPrefs] ?? value) === value);
  if (untouched) for (const key of Object.keys(PUBLISHERS)) delete next[key as keyof ReaderPrefs];
  if (saved.autoLight === "paper") delete next.autoLight;
  return next;
}

/** What every book looks like, and the books that were given a look of their own. */
const usual = persistentStore<ReaderPrefs>("books.reader", DEFAULT_PREFS, (saved) => upgraded(saved as Partial<ReaderPrefs>));
const ownLooks = persistentStore<Record<string, ReaderPrefs>>("books.reader.own", {});
const openBook = new Store<string | null>(null);

/** The settings in use: those of the open book if it has its own, else the usual ones. */
export const readerPrefs = new Store<ReaderPrefs>(usual.get());
readerPrefs.subscribe(() => {
  const now = readerPrefs.get();
  const id = openBook.get();
  if (id && ownLooks.get()[id]) ownLooks.set((all) => ({ ...all, [id]: now }));
  else usual.set(now);
});

/** Said when a book opens and, with null, when it is closed. */
export function lookFor(editionId: string | null) {
  if (openBook.get() === editionId) return;
  // First the settings, then whose they are, would write one book's look over another's.
  openBook.set(editionId);
  const own = editionId ? ownLooks.get()[editionId] : undefined;
  readerPrefs.set(own ? { ...DEFAULT_PREFS, ...own, titles: own.titles ?? "book" } : usual.get());
}

/** Whether the open book has a look of its own; null with no book open. */
export function useOwnLook(): boolean | null {
  const id = useStore(openBook);
  const all = useStore(ownLooks);
  return id === null ? null : id in all;
}

/** Gives the open book a look of its own, starting from what is on the screen, or goes back to the usual one. */
export function keepForThisBook(own: boolean) {
  const id = openBook.get();
  if (!id) return;
  if (own) return ownLooks.set((all) => ({ ...all, [id]: readerPrefs.get() }));
  ownLooks.set((all) => Object.fromEntries(Object.entries(all).filter(([each]) => each !== id)));
  readerPrefs.set(usual.get());
}
export const useReaderPrefs = () => useStore(readerPrefs);
export const updatePrefs = (change: Partial<ReaderPrefs>) =>
  readerPrefs.set((prefs) => ({ ...prefs, ...change }));

/**
 * The settings that make up the look of the text. A preset sets these and
 * leaves the theme, pages or scroll, columns and the PDF settings alone.
 */
const TYPOGRAPHY = [
  "font",
  "titles",
  "fontSize",
  "fontWeight",
  "lineHeight",
  "lineLength",
  "margins",
  "paragraphSpacing",
  "paragraphIndent",
  "letterSpacing",
  "wordSpacing",
  "textAlign",
  "hyphens",
] as const satisfies readonly (keyof ReaderPrefs)[];
export type Typography = Pick<ReaderPrefs, (typeof TYPOGRAPHY)[number]>;

export interface Preset {
  name: string;
  typography: Typography;
}

export function typographyOf(prefs: ReaderPrefs): Typography {
  return Object.fromEntries(TYPOGRAPHY.map((key) => [key, prefs[key]])) as unknown as Typography;
}

const made = (change: Partial<Typography>): Typography => ({
  ...PUBLISHERS,
  titles: "earmark",
  // A preset is the reader's style, not the publisher's: left-aligned and hyphenated unless it says otherwise.
  textAlign: "start",
  hyphens: true,
  ...change,
});

// The same five the iPhone and iPad app offers, with the same figures
// (app/BooksKit/Sources/BooksCore/ReaderSettings.swift). Its margins are a
// multiple of the standard one, which is 24 pixels here.
export const PRESETS: Preset[] = [
  { name: "Earmark", typography: typographyOf(DEFAULT_PREFS) },
  { name: "Book's own", typography: { ...PUBLISHERS } },
  { name: "Comfortable", typography: made({ font: "literata", fontSize: 1.1, lineHeight: 1.6, margins: 28 }) },
  { name: "Compact", typography: made({ font: "georgia", fontSize: 0.9, lineHeight: 1.3, margins: 16, textAlign: "justify" }) },
  { name: "Large print", typography: made({ font: "seravek", fontSize: 1.5, lineHeight: 1.7, margins: 20 }) },
];

export const matchesPreset = (prefs: ReaderPrefs, preset: Preset) =>
  TYPOGRAPHY.every((key) => prefs[key] === preset.typography[key]);

export const applyPreset = (preset: Preset) => updatePrefs(preset.typography);

/** The typography the reader saved as their own, kept on this device like the rest. */
const custom = persistentStore<Typography | null>("books.reader.custom", null);
export function useCustomPreset(): Preset | null {
  const saved = useStore(custom);
  return saved ? { name: "Mine", typography: { ...typographyOf(DEFAULT_PREFS), ...saved } } : null;
}
export const saveCustomPreset = () => custom.set(() => typographyOf(readerPrefs.get()));

const HEX = /^#[0-9a-f]{6}$/i;

/** How light a colour is to the eye, from 0 to 1 (the WCAG measure). */
function light(hex: string): number {
  const [red, green, blue] = [1, 3, 5].map((at) => {
    const part = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return part <= 0.03928 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

/** From 1, the same colour, to 21, black on white. Under 4.5 is tiring to read. */
export function contrast(one: string, other: string): number {
  const [low, high] = [light(one), light(other)].sort((a, b) => a - b) as [number, number];
  return (high + 0.05) / (low + 0.05);
}

/** The small print around the page: the ink, as faint as can still be read on this page. */
export function smallPrint({ background, text }: Pick<Theme, "background" | "text">): string {
  const part = (hex: string, at: number) => Number.parseInt(hex.slice(at, at + 2), 16);
  for (let share = 0.72; share < 1; share += 0.04) {
    const mixed = [1, 3, 5].map((at) => Math.round(part(text, at) * share + part(background, at) * (1 - share)).toString(16).padStart(2, "0"));
    if (contrast(background, `#${mixed.join("")}`) >= 5.2) return `#${mixed.join("")}`;
  }
  return text;
}

/** The page in the reader's own two colours, its links in whichever blue can be read on it. */
export function ownTheme({ ownPage, ownInk }: Pick<ReaderPrefs, "ownPage" | "ownInk">): Theme {
  const background = HEX.test(ownPage) ? ownPage : DEFAULT_PREFS.ownPage;
  const text = HEX.test(ownInk) ? ownInk : DEFAULT_PREFS.ownInk;
  const links = ["#0b62c4", "#8ec5ff", "#0a3f80"].sort((a, b) => contrast(b, background) - contrast(a, background));
  return {
    name: "custom",
    label: "Mine",
    background,
    text,
    // The ordinary blue wherever it will do, and the text's own colour where no blue does.
    link: ["#0b62c4", "#8ec5ff", links[0]!].find((link) => contrast(link, background) >= 4.5) ?? text,
    dark: light(background) < 0.18,
  };
}

export function resolveTheme(prefs: Pick<ReaderPrefs, "theme" | "autoLight" | "autoDark" | "ownPage" | "ownInk">, systemDark: boolean): Theme {
  const wanted = prefs.theme === "auto" ? (systemDark ? prefs.autoDark : prefs.autoLight) : prefs.theme;
  if (wanted === "custom") return ownTheme(prefs);
  return THEMES.find((theme) => theme.name === wanted) ?? THEMES[systemDark ? THEMES.length - 1 : 0]!;
}

/** Our settings as the preferences Readium's EPUB navigator understands. */
export function toReadium(prefs: ReaderPrefs, theme: Theme): IEpubPreferences {
  return {
    backgroundColor: theme.background,
    textColor: theme.text,
    linkColor: theme.link,
    visitedColor: theme.link,
    fontFamily: fontStack(prefs.font),
    fontSize: prefs.fontSize,
    fontWeight: prefs.fontWeight,
    lineHeight: prefs.lineHeight,
    optimalLineLength: prefs.lineLength,
    minimalLineLength: Math.round(prefs.lineLength * 0.6),
    maximalLineLength: prefs.lineLength + 10,
    pageGutter: prefs.margins,
    scrollPaddingLeft: prefs.margins,
    scrollPaddingRight: prefs.margins,
    paragraphSpacing: prefs.paragraphSpacing,
    paragraphIndent: prefs.paragraphIndent,
    letterSpacing: prefs.letterSpacing,
    wordSpacing: prefs.wordSpacing,
    textAlign:
      prefs.textAlign === "justify"
        ? TextAlignment.justify
        : prefs.textAlign === "start"
          ? TextAlignment.start
          : null,
    hyphens: prefs.hyphens,
    columnCount: prefs.columns === "auto" ? null : prefs.columns,
    scroll: prefs.scroll,
  };
}
