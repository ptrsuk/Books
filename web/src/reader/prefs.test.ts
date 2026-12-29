import { beforeEach, describe, expect, it } from "vitest";
import {
  applyPreset,
  contrast,
  DEFAULT_PREFS,
  FONTS,
  keepForThisBook,
  lookFor,
  matchesPreset,
  PRESETS,
  readerPrefs,
  resolveTheme,
  smallPrint,
  THEMES,
  typographyOf,
  upgraded,
  updatePrefs,
} from "./prefs";

const named = (name: string) => PRESETS.find((preset) => preset.name === name)!;

beforeEach(() => {
  lookFor(null);
  readerPrefs.set({ ...DEFAULT_PREFS });
});

describe("presets", () => {
  it("are the five the iPhone and iPad app has, with its figures", () => {
    expect(PRESETS.map((preset) => preset.name)).toEqual(["Earmark", "Book's own", "Comfortable", "Compact", "Large print"]);
    expect(named("Comfortable").typography).toMatchObject({ font: "literata", fontSize: 1.1, lineHeight: 1.6, textAlign: "start" });
    expect(named("Compact").typography).toMatchObject({ font: "georgia", fontSize: 0.9, lineHeight: 1.3, textAlign: "justify" });
    expect(named("Large print").typography).toMatchObject({ font: "seravek", fontSize: 1.5, lineHeight: 1.7 });
  });

  it("use fonts the reader has", () => {
    for (const preset of PRESETS) expect(FONTS.some((font) => font.key === preset.typography.font)).toBe(true);
  });

  it("change the text and leave the theme, scrolling and columns alone", () => {
    updatePrefs({ theme: "sepia", scroll: true, columns: 2, pdfZoom: 1.5 });
    applyPreset(named("Comfortable"));
    const now = readerPrefs.get();
    expect(now).toMatchObject({ theme: "sepia", scroll: true, columns: 2, pdfZoom: 1.5, font: "literata", margins: 28 });
    expect(matchesPreset(now, named("Comfortable"))).toBe(true);
    expect(matchesPreset(now, named("Book's own"))).toBe(false);
  });

  it("no longer match once a setting is changed by hand", () => {
    applyPreset(named("Compact"));
    updatePrefs({ lineHeight: 1.5 });
    expect(PRESETS.some((preset) => matchesPreset(readerPrefs.get(), preset))).toBe(false);
  });

  it("start from Earmark's style", () => {
    expect(matchesPreset(DEFAULT_PREFS, named("Earmark"))).toBe(true);
    expect(named("Book's own").typography).toMatchObject({ font: "original", titles: "book", fontSize: 1, lineHeight: null, textAlign: "original" });
    expect(typographyOf(DEFAULT_PREFS)).not.toHaveProperty("theme");
  });
});

describe("themes", () => {
  it("include the app's green page", () => {
    expect(resolveTheme({ ...DEFAULT_PREFS, theme: "green" }, true)).toMatchObject({ background: "#cfe8d2", dark: false });
  });

  it("can all be read, links as well", () => {
    for (const theme of THEMES) {
      expect(contrast(theme.background, theme.text), theme.label).toBeGreaterThan(6);
      expect(contrast(theme.background, theme.link), `${theme.label} links`).toBeGreaterThan(4.5);
      expect(contrast(theme.background, smallPrint(theme)), `${theme.label} small print`).toBeGreaterThan(4.5);
    }
  });

  it("go between the reader's two pages by day and by night", () => {
    const prefs = { ...DEFAULT_PREFS, autoLight: "sky" as const, autoDark: "nord" as const };
    expect(resolveTheme(prefs, false).name).toBe("sky");
    expect(resolveTheme(prefs, true).name).toBe("nord");
  });

  it("make one of the reader's own colours, with links that can be read on it", () => {
    for (const [ownPage, ownInk, dark] of [["#112233", "#eeeeee", true], ["#ffeecc", "#221100", false], ["#808080", "#000000", false]] as const) {
      const theme = resolveTheme({ ...DEFAULT_PREFS, theme: "custom", ownPage, ownInk }, false);
      expect(theme).toMatchObject({ background: ownPage, text: ownInk, dark });
      expect(contrast(theme.background, theme.link)).toBeGreaterThan(4.5);
    }
    // Something else than a colour, from a tampered store, does not reach the page.
    expect(resolveTheme({ ...DEFAULT_PREFS, theme: "custom", ownPage: "red;}", ownInk: "" }, false).background).toBe(DEFAULT_PREFS.ownPage);
  });
});

describe("settings from before Earmark had a look of its own", () => {
  const before = { theme: "auto", autoLight: "paper", font: "original", fontSize: 1, lineHeight: null, margins: 24, textAlign: "original", hyphens: null } as const;

  it("get it where nothing was chosen", () => {
    expect({ ...DEFAULT_PREFS, ...upgraded(before) }).toEqual(DEFAULT_PREFS);
  });

  it("keep what was chosen, and the names of chapters with it", () => {
    const chosen = upgraded({ ...before, fontSize: 1.4, autoLight: "sepia" });
    expect(chosen).toMatchObject({ font: "original", fontSize: 1.4, lineHeight: null, autoLight: "sepia" });
  });

  it("are not touched twice", () => {
    const saved = { titles: "book", font: "original", fontSize: 1, autoLight: "paper" } as const;
    expect(upgraded(saved)).toEqual(saved);
  });
});

describe("a look for one book", () => {
  it("stays with that book, and the others keep theirs", () => {
    lookFor("a");
    keepForThisBook(true);
    updatePrefs({ fontSize: 2 });
    lookFor("b");
    expect(readerPrefs.get().fontSize).toBe(1.1);
    updatePrefs({ theme: "sepia" });
    lookFor(null);
    expect(readerPrefs.get()).toMatchObject({ fontSize: 1.1, theme: "sepia" });
    lookFor("a");
    expect(readerPrefs.get()).toMatchObject({ fontSize: 2, theme: "auto" });
  });

  it("can be given up", () => {
    lookFor("a");
    keepForThisBook(true);
    updatePrefs({ fontSize: 2 });
    keepForThisBook(false);
    expect(readerPrefs.get().fontSize).toBe(1.1);
    updatePrefs({ fontSize: 1.2 });
    lookFor(null);
    expect(readerPrefs.get().fontSize).toBe(1.2);
  });
});
