import type { IEpubPreferences } from "@readium/navigator";
import { TextAlignment } from "@readium/navigator";
import { persistentStore, useStore } from "../store";
import type { Warmth } from "./warmth";

// How the page looks. `null` always means "as the publisher set it".

export type ThemeName = "auto" | "light" | "paper" | "sepia" | "green" | "gray" | "dark" | "black";

export interface Theme {
  name: Exclude<ThemeName, "auto">;
  label: string;
  background: string;
  text: string;
  link: string;
  dark: boolean;
}

export const THEMES: Theme[] = [
  { name: "light", label: "White", background: "#ffffff", text: "#1a1a1a", link: "#0b62c4", dark: false },
  { name: "paper", label: "Paper", background: "#f7f4ec", text: "#22201c", link: "#0b62c4", dark: false },
  { name: "sepia", label: "Sepia", background: "#f1e6cf", text: "#3d2f1e", link: "#8a4b12", dark: false },
  { name: "green", label: "Green", background: "#cfe8d2", text: "#22352a", link: "#0a5a8a", dark: false },
  { name: "gray", label: "Gray", background: "#3a3a3c", text: "#e6e6e8", link: "#8ec5ff", dark: true },
  { name: "dark", label: "Dark", background: "#1c1c1e", text: "#d6d6d8", link: "#8ec5ff", dark: true },
  { name: "black", label: "Black", background: "#000000", text: "#b9b9bb", link: "#8ec5ff", dark: true },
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

export interface ReaderPrefs {
  theme: ThemeName;
  font: string;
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
  font: "original",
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

export const readerPrefs = persistentStore<ReaderPrefs>("books.reader", DEFAULT_PREFS);
export const useReaderPrefs = () => useStore(readerPrefs);
export const updatePrefs = (change: Partial<ReaderPrefs>) =>
  readerPrefs.set((prefs) => ({ ...prefs, ...change }));

/**
 * The settings that make up the look of the text. A preset sets these and
 * leaves the theme, pages or scroll, columns and the PDF settings alone.
 */
const TYPOGRAPHY = [
  "font",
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
  ...typographyOf(DEFAULT_PREFS),
  // A preset is the reader's style, not the publisher's: left-aligned and hyphenated unless it says otherwise.
  textAlign: "start",
  hyphens: true,
  ...change,
});

// The same four the iPhone and iPad app offers, with the same figures
// (app/BooksKit/Sources/BooksCore/ReaderSettings.swift). Its margins are a
// multiple of the standard one, which is 24 pixels here.
export const PRESETS: Preset[] = [
  { name: "Book's own", typography: typographyOf(DEFAULT_PREFS) },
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

export function resolveTheme(name: ThemeName, systemDark: boolean): Theme {
  const wanted = name === "auto" ? (systemDark ? "dark" : "paper") : name;
  return THEMES.find((theme) => theme.name === wanted) ?? THEMES[0]!;
}

/** Our settings as the preferences Readium's EPUB navigator understands. */
export function toReadium(prefs: ReaderPrefs, theme: Theme): IEpubPreferences {
  const font = FONTS.find((choice) => choice.key === prefs.font);
  return {
    backgroundColor: theme.background,
    textColor: theme.text,
    linkColor: theme.link,
    visitedColor: theme.link,
    fontFamily: font?.stack ?? null,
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
